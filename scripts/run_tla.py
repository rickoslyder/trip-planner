#!/usr/bin/env python3
"""
Portable TLA+ TLC model checker runner pinned to immutable tla2tools v1.7.4.

- Resolves JAR via: $TLA2TOOLS_JAR -> ~/.local/share/tla/tla2tools-v1.7.4.jar -> /usr/local/share/tla/tla2tools-v1.7.4.jar
- Verifies exact SHA256 digest before execution.
- Runs every *_Fixed.cfg (asserting exit 0) and every *_Buggy*.cfg (asserting
  TLC exit 12 or 13 AND exact expected invariant violation, never TypeOK).
- Uses an isolated temporary metadir so no `states/` artifacts pollute the repo.
"""

from __future__ import annotations

import hashlib
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

EXPECTED_JAR_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
REPO_ROOT = Path(__file__).resolve().parent.parent
TLA_DIR = REPO_ROOT / "formal" / "tla"


def resolve_tla_jar() -> Path:
    candidates: list[Path] = []
    env_jar = os.environ.get("TLA2TOOLS_JAR")
    if env_jar:
        candidates.append(Path(env_jar))
    candidates.append(Path.home() / ".local" / "share" / "tla" / "tla2tools-v1.7.4.jar")
    candidates.append(Path("/usr/local/share/tla/tla2tools-v1.7.4.jar"))

    for candidate in candidates:
        if candidate.is_file():
            return candidate

    searched = ", ".join(str(p) for p in candidates)
    raise FileNotFoundError(f"Could not find tla2tools-v1.7.4.jar. Searched: {searched}")


def verify_sha256(jar_path: Path) -> None:
    digest = hashlib.sha256()
    with jar_path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            digest.update(chunk)
    actual = digest.hexdigest()
    if actual != EXPECTED_JAR_SHA256:
        raise ValueError(
            f"SHA256 mismatch for {jar_path}:\n  expected: {EXPECTED_JAR_SHA256}\n  actual:   {actual}"
        )


def parse_expected_violation(cfg_path: Path) -> str:
    first_lines = cfg_path.read_text(encoding="utf-8").splitlines()[:5]
    for line in first_lines:
        match = re.search(r"Expected violation:\s*([A-Za-z0-9_]+)", line)
        if match:
            return match.group(1)
    raise ValueError(f"Buggy config {cfg_path.name} missing '\\* Expected violation: <Invariant>' header")


def extract_distinct_states(output: str) -> str:
    match = re.search(r"(\d+)\s+distinct states found", output)
    return match.group(1) if match else "?"


def parse_action_coverage(output: str) -> list[tuple[str, int, int]]:
    """Parse TLC `-coverage 1` action headers `<Action ...>: <distinct>:<total>`."""
    in_cov = False
    actions: list[tuple[str, int, int]] = []
    action_re = re.compile(
        r"^<([A-Za-z0-9_]+)\s+line\s+\d+,\s+col\s+\d+\s+to\s+line\s+\d+,\s+col\s+\d+\s+of\s+module\s+[A-Za-z0-9_]+>:\s*(\d+):(\d+)\s*$"
    )
    for line in output.splitlines():
        if line.startswith("The coverage statistics"):
            in_cov = True
            continue
        if in_cov and line.startswith("End of statistics."):
            break
        if in_cov:
            match = action_re.match(line.strip())
            if match:
                actions.append((match.group(1), int(match.group(2)), int(match.group(3))))
    return actions


def run_tlc(
    jar_path: Path, spec_path: Path, cfg_path: Path, check_coverage: bool = False
) -> tuple[int, str, float]:
    start = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="tlc-meta-") as metadir:
        cmd = [
            "java",
            "-XX:+UseParallelGC",
            "-cp",
            str(jar_path),
            "tlc2.TLC",
            "-deadlock",
            "-workers",
            "auto",
            "-metadir",
            metadir,
        ]
        if check_coverage:
            cmd.extend(["-coverage", "1"])
        cmd.extend([
            "-config",
            cfg_path.name,
            spec_path.name,
        ])
        proc = subprocess.run(
            cmd,
            cwd=str(TLA_DIR),
            capture_output=True,
            text=True,
            check=False,
        )
    elapsed = time.monotonic() - start
    combined = (proc.stdout or "") + "\n" + (proc.stderr or "")
    return proc.returncode, combined, elapsed


def main() -> int:
    try:
        jar_path = resolve_tla_jar()
        verify_sha256(jar_path)
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    print(f"Using verified TLA+ JAR: {jar_path} (SHA256 OK)")

    fixed_cfgs = sorted(TLA_DIR.glob("*_Fixed.cfg"))
    buggy_cfgs = sorted(TLA_DIR.glob("*_Buggy*.cfg"))

    if not fixed_cfgs or not buggy_cfgs:
        print("ERROR: Expected at least one *_Fixed.cfg and *_Buggy*.cfg in formal/tla/", file=sys.stderr)
        return 1

    failures: list[str] = []

    for cfg_path in fixed_cfgs:
        module_name = cfg_path.name.split("_Fixed.cfg")[0]
        spec_path = TLA_DIR / f"{module_name}.tla"
        rc, output, elapsed = run_tlc(jar_path, spec_path, cfg_path, check_coverage=True)
        distinct = extract_distinct_states(output)
        coverage = parse_action_coverage(output)
        dead_actions = [
            f"{name} ({d}:{t})" for (name, d, t) in coverage if t == 0
        ]
        spec_text = spec_path.read_text(encoding="utf-8")
        has_stuttering_noop = bool(re.search(r"\bUNCHANGED\s+vars\b", spec_text))
        if rc != 0 or "No error has been found." not in output:
            failures.append(f"[FAIL] {cfg_path.name}: expected exit 0, got {rc}\n{output[-1200:]}")
            print(f"  FAIL  {cfg_path.name:<54} rc={rc} distinct={distinct} ({elapsed:.2f}s)")
        elif len(coverage) < 2:
            failures.append(f"[FAIL] {cfg_path.name}: failed to parse TLC -coverage 1 action statistics")
            print(f"  FAIL  {cfg_path.name:<54} coverage-parse-error ({elapsed:.2f}s)")
        elif dead_actions:
            failures.append(
                f"[FAIL] {cfg_path.name}: dead actions detected under -coverage 1: {', '.join(dead_actions)}"
            )
            print(
                f"  FAIL  {cfg_path.name:<54} rc=0 distinct={distinct} dead={len(dead_actions)} ({elapsed:.2f}s)"
            )
        elif has_stuttering_noop:
            failures.append(
                f"[FAIL] {cfg_path.name}: stuttering `UNCHANGED vars` action detected in {spec_path.name}"
            )
            print(
                f"  FAIL  {cfg_path.name:<54} stuttering-noop ({elapsed:.2f}s)"
            )
        else:
            print(
                f"  PASS  {cfg_path.name:<54} rc=0 distinct={distinct} actions={len(coverage)} dead=0 ({elapsed:.2f}s)"
            )

    for cfg_path in buggy_cfgs:
        module_name = cfg_path.name.split("_Buggy")[0]
        spec_path = TLA_DIR / f"{module_name}.tla"
        expected_inv = parse_expected_violation(cfg_path)
        if expected_inv == "TypeOK":
            failures.append(f"[FAIL] {cfg_path.name}: buggy config must not target TypeOK")
            continue

        rc, output, elapsed = run_tlc(jar_path, spec_path, cfg_path, check_coverage=False)
        distinct = extract_distinct_states(output)
        expected_marker = f"Invariant {expected_inv} is violated."
        typeok_violated = "Invariant TypeOK is violated." in output

        if rc != 12 or expected_marker not in output or typeok_violated:
            failures.append(
                f"[FAIL] {cfg_path.name}: expected rc=12 + '{expected_marker}' (not TypeOK), "
                f"got rc={rc}\n{output[-1200:]}"
            )
            print(f"  FAIL  {cfg_path.name:<54} rc={rc} distinct={distinct} ({elapsed:.2f}s)")
        else:
            print(
                f"  PASS  {cfg_path.name:<54} rc={rc} violated={expected_inv} distinct={distinct} ({elapsed:.2f}s)"
            )

    if failures:
        print("\nTLA+ VERIFICATION FAILED:", file=sys.stderr)
        for msg in failures:
            print(msg, file=sys.stderr)
        return 1

    print(
        f"\nTLA+ VERIFICATION PASSED: {len(fixed_cfgs)} fixed specs passed, "
        f"{len(buggy_cfgs)} buggy specs caught on exact expected invariants."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
