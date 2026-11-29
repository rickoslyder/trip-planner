#!/usr/bin/env node
/**
 * AST & Lexical Architecture Ratchets for trip-planner.
 *
 * Uses the TypeScript Compiler API for exact AST checks (never regexes on TS/TSX)
 * and a proper nested-comment/string-aware lexer for Lean 4 source files.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");

const EXCLUDED_DIRS = new Set([
  "node_modules",
  ".next",
  ".git",
  ".lake",
  "dist",
  "out",
  "build",
  "__pycache__",
  "states",
  "coverage",
]);

const EXPECTED_TLA_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";

const APPROVED_HREF_IDENTIFIERS = new Set([
  "getUberLink",
  "getLyftLink",
  "getGoogleMapsLink",
  "getGoogleMapsSearchLink",
  "getAppleMapsLink",
  "getWazeLink",
  "getSmartMapsLink",
  "getGoogleCalendarLink",
  "sanitizeExternalUrl",
  "sanitizeTelHref",
  "universalHref",
  "policeHref",
  "ambulanceHref",
  "fireHref",
]);

const APPROVED_IMG_SRC_IDENTIFIERS = new Set([
  "sanitizeImageUrl",
  "safeImageSrc",
  "DEFAULT_FALLBACK_IMAGE_URL",
]);

const violations = [];

function recordViolation(category, relPath, line, message) {
  violations.push(`[${category}] ${relPath}:${line}: ${message}`);
}

function walkFiles(dir, extensions, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (EXCLUDED_DIRS.has(entry)) continue;
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walkFiles(full, extensions, out);
    } else if (extensions.some((ext) => entry.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function getLineNumber(sourceFile, pos) {
  return sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
}

function inspectTsFile(filePath, isProduction) {
  const relPath = path.relative(repoRoot, filePath).replace(/\\/g, "/");
  const text = readFileSync(filePath, "utf8");
  const scriptKind = filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, scriptKind);

  const allowRawFetch = relPath === "lib/primitives/http.ts";
  const allowRawLocalStorage = relPath === "lib/storage.ts";

  function visit(node) {
    // 1. Zero explicit `any` across production AND tests
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      recordViolation("no-explicit-any", relPath, getLineNumber(sourceFile, node.getStart()), "Explicit `any` type is forbidden");
    }

    if (isProduction) {
      // 2. Zero non-null assertions `!` in production code
      if (node.kind === ts.SyntaxKind.NonNullExpression) {
        recordViolation("no-non-null-assertion", relPath, getLineNumber(sourceFile, node.getStart()), "Non-null assertion (`!`) is forbidden in production code");
      }

      // 3. Zero dangerouslySetInnerHTML
      if (ts.isJsxAttribute(node) && node.name.getText(sourceFile) === "dangerouslySetInnerHTML") {
        recordViolation("no-unsafe-dom", relPath, getLineNumber(sourceFile, node.getStart()), "`dangerouslySetInnerHTML` is forbidden");
      }

      // 4. Zero eval() / document.write() / raw fetch() outside Layer-0
      if (ts.isCallExpression(node)) {
        const expr = node.expression;
        if (ts.isIdentifier(expr)) {
          if (expr.text === "eval") {
            recordViolation("no-unsafe-eval", relPath, getLineNumber(sourceFile, node.getStart()), "`eval()` is forbidden");
          }
          if (expr.text === "fetch" && !allowRawFetch) {
            recordViolation("layer0-fetch", relPath, getLineNumber(sourceFile, node.getStart()), "Direct `fetch()` outside lib/primitives/http.ts is forbidden");
          }
        } else if (ts.isPropertyAccessExpression(expr)) {
          const propName = expr.name.text;
          const objText = expr.expression.getText(sourceFile);
          if (propName === "fetch" && (objText === "globalThis" || objText === "window") && !allowRawFetch) {
            recordViolation("layer0-fetch", relPath, getLineNumber(sourceFile, node.getStart()), "Direct `fetch()` outside lib/primitives/http.ts is forbidden");
          }
          if (propName === "write" || propName === "writeln") {
            if (objText === "document" || objText.endsWith(".document")) {
              recordViolation("no-unsafe-dom", relPath, getLineNumber(sourceFile, node.getStart()), "`document.write()` is forbidden");
            }
          }
        }
      }

      // 5. Zero `new Function(...)`
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Function") {
        recordViolation("no-unsafe-eval", relPath, getLineNumber(sourceFile, node.getStart()), "`new Function()` is forbidden");
      }

      // 6. Single-owner localStorage outside lib/storage.ts
      if (!allowRawLocalStorage) {
        if (ts.isIdentifier(node) && node.text === "localStorage") {
          const parent = node.parent;
          const isPropDecl = ts.isPropertyAssignment(parent) && parent.name === node;
          const isTypeMember = ts.isPropertySignature(parent) && parent.name === node;
          if (!isPropDecl && !isTypeMember) {
            recordViolation("layer0-storage", relPath, getLineNumber(sourceFile, node.getStart()), "Direct `localStorage` access outside lib/storage.ts is forbidden");
          }
        }
      }

      // 7. Safe JSX <a href=...> and <img src=...> sinks
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tagName = node.tagName.getText(sourceFile);
        if (tagName === "a") {
          for (const prop of node.attributes.properties) {
            if (ts.isJsxAttribute(prop) && prop.name.getText(sourceFile) === "href" && prop.initializer) {
              if (ts.isStringLiteral(prop.initializer)) {
                const val = prop.initializer.text.trim();
                if (!val.startsWith("https://") && !val.startsWith("/")) {
                  recordViolation("safe-href", relPath, getLineNumber(sourceFile, prop.getStart()), `Unsafe literal href: ${val}`);
                }
              } else if (ts.isJsxExpression(prop.initializer) && prop.initializer.expression) {
                const expr = prop.initializer.expression;
                const isApprovedCall =
                  ts.isCallExpression(expr) &&
                  ts.isIdentifier(expr.expression) &&
                  APPROVED_HREF_IDENTIFIERS.has(expr.expression.text);
                const isApprovedIdent =
                  ts.isIdentifier(expr) && APPROVED_HREF_IDENTIFIERS.has(expr.text);
                if (!isApprovedCall && !isApprovedIdent) {
                  recordViolation(
                    "safe-href",
                    relPath,
                    getLineNumber(sourceFile, prop.getStart()),
                    `Unsanitized <a href={${expr.getText(sourceFile)}}> must route through lib/deeplinks.ts or lib/primitives/safe-url.ts`
                  );
                }
              }
            }
          }
        }

        if (tagName === "img") {
          for (const prop of node.attributes.properties) {
            if (ts.isJsxAttribute(prop) && prop.name.getText(sourceFile) === "src" && prop.initializer) {
              if (ts.isJsxExpression(prop.initializer) && prop.initializer.expression) {
                const expr = prop.initializer.expression;
                const isApprovedCall =
                  ts.isCallExpression(expr) &&
                  ts.isIdentifier(expr.expression) &&
                  APPROVED_IMG_SRC_IDENTIFIERS.has(expr.expression.text);
                const isApprovedIdent =
                  ts.isIdentifier(expr) && APPROVED_IMG_SRC_IDENTIFIERS.has(expr.text);
                if (!isApprovedCall && !isApprovedIdent) {
                  recordViolation(
                    "safe-img-src",
                    relPath,
                    getLineNumber(sourceFile, prop.getStart()),
                    `Unsanitized <img src={${expr.getText(sourceFile)}}> must use sanitizeImageUrl`
                  );
                }
              }
            }
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
}

/**
 * Lexer for Lean 4 source files: strips nested `/- ... -/` block comments,
 * `-- ...` line comments, `"..."` strings, and `'...'` char literals cleanly,
 * emitting code identifier tokens with exact 1-based line numbers.
 */
function tokenizeLeanIdentifiers(source) {
  const tokens = [];
  const len = source.length;
  let i = 0;
  let line = 1;

  const isIdentStart = (ch) => /[A-Za-z_]/.test(ch);
  const isIdentCont = (ch) => /[A-Za-z0-9_']/.test(ch);

  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : "";

    if (ch === "\n") {
      line += 1;
      i += 1;
      continue;
    }

    // Line comment: `-- ...`
    if (ch === "-" && next === "-") {
      i += 2;
      while (i < len && source[i] !== "\n") i += 1;
      continue;
    }

    // Nested block comment: `/- ... -/`
    if (ch === "/" && next === "-") {
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (source[i] === "\n") {
          line += 1;
          i += 1;
        } else if (source[i] === "/" && i + 1 < len && source[i + 1] === "-") {
          depth += 1;
          i += 2;
        } else if (source[i] === "-" && i + 1 < len && source[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      continue;
    }

    // String literal: `"..."`
    if (ch === '"') {
      i += 1;
      while (i < len) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === "\n") line += 1;
        if (source[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Character literal: `'x'` or `'\n'`
    if (ch === "'") {
      if (i + 2 < len && source[i + 1] === "\\" && i + 3 < len && source[i + 3] === "'") {
        i += 4;
        continue;
      }
      if (i + 2 < len && source[i + 2] === "'") {
        i += 3;
        continue;
      }
      i += 1;
      continue;
    }

    // Identifier token
    if (isIdentStart(ch)) {
      const start = i;
      const startLine = line;
      i += 1;
      while (i < len && isIdentCont(source[i])) i += 1;
      tokens.push({ text: source.slice(start, i), line: startLine });
      continue;
    }

    i += 1;
  }

  return tokens;
}

function checkLeanFiles() {
  const leanDir = path.join(repoRoot, "formal", "lean");
  const leanFiles = walkFiles(leanDir, [".lean"]);
  if (leanFiles.length === 0) {
    recordViolation("lean-missing", "formal/lean", 1, "No .lean files found");
    return;
  }

  const bannedLeanTokens = new Set([
    "sorry",
    "admit",
    "native_decide",
    "axiom",
    "implemented_by",
    "extern",
  ]);

  for (const filePath of leanFiles) {
    const relPath = path.relative(repoRoot, filePath).replace(/\\/g, "/");
    const content = readFileSync(filePath, "utf8");
    const tokens = tokenizeLeanIdentifiers(content);
    for (const tok of tokens) {
      if (bannedLeanTokens.has(tok.text)) {
        recordViolation(
          "lean-soundness",
          relPath,
          tok.line,
          `Forbidden Lean token \`${tok.text}\` found in formal proof code`
        );
      }
    }
  }
}

function checkLeanExportDrift() {
  try {
    execFileSync(
      process.execPath,
      [
        "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
        path.join(repoRoot, "scripts", "export_state_tables.mjs"),
        "--check",
      ],
      { cwd: repoRoot, stdio: "pipe" }
    );
  } catch (err) {
    const stderr = err?.stderr ? String(err.stderr).trim() : String(err);
    recordViolation("lean-export-drift", "formal/lean/TripPlannerTables/Generated.lean", 1, stderr);
  }
}

function checkTlaAndPortability() {
  const tlaDir = path.join(repoRoot, "formal", "tla");
  const runTlaPath = path.join(repoRoot, "scripts", "run_tla.py");
  const ciPath = path.join(repoRoot, ".github", "workflows", "ci.yml");

  for (const pinnedFile of [runTlaPath, ciPath]) {
    if (!existsSync(pinnedFile)) {
      recordViolation("tla-pin", path.relative(repoRoot, pinnedFile), 1, "Required file missing");
      continue;
    }
    const content = readFileSync(pinnedFile, "utf8");
    if (!content.includes(EXPECTED_TLA_SHA256)) {
      recordViolation(
        "tla-pin",
        path.relative(repoRoot, pinnedFile),
        1,
        `Missing pinned TLA+ v1.7.4 SHA256 (${EXPECTED_TLA_SHA256})`
      );
    }
  }

  // Verify every _Buggy*.cfg targets a real safety invariant (never TypeOK)
  const buggyCfgs = walkFiles(tlaDir, [".cfg"]).filter((f) => path.basename(f).includes("_Buggy"));
  if (buggyCfgs.length < 4) {
    recordViolation("tla-buggy-models", "formal/tla", 1, `Expected at least 4 _Buggy*.cfg models, found ${buggyCfgs.length}`);
  }
  for (const cfg of buggyCfgs) {
    const rel = path.relative(repoRoot, cfg).replace(/\\/g, "/");
    const content = readFileSync(cfg, "utf8");
    const match = content.match(/Expected violation:\s*([A-Za-z0-9_]+)/);
    if (!match) {
      recordViolation("tla-buggy-models", rel, 1, "Missing `Expected violation: <Invariant>` header");
    } else if (match[1] === "TypeOK") {
      recordViolation("tla-buggy-models", rel, 1, "Buggy TLA+ model must never fail on TypeOK");
    }
  }

  // Portability ratchet: ban hardcoded user home paths across all repo files
  const hardcodedHomePattern = new RegExp(`(?:/${"home"}/[A-Za-z0-9._-]+/|/Users/[A-Za-z0-9._-]+/)`);
  const scanRoots = ["app", "components", "lib", "types", "scripts", "formal", ".github"];
  for (const root of scanRoots) {
    const files = walkFiles(path.join(repoRoot, root), [
      ".ts",
      ".tsx",
      ".js",
      ".mjs",
      ".py",
      ".yml",
      ".yaml",
      ".lean",
      ".tla",
      ".cfg",
    ]);
    for (const filePath of files) {
      const rel = path.relative(repoRoot, filePath).replace(/\\/g, "/");
      const lines = readFileSync(filePath, "utf8").split("\n");
      lines.forEach((line, idx) => {
        if (hardcodedHomePattern.test(line)) {
          recordViolation("portability", rel, idx + 1, "Hardcoded user home directory path is forbidden");
        }
      });
    }
  }
}

// Run all ratchets
const prodDirs = ["app", "components", "lib", "types"];
let tsFilesChecked = 0;
for (const dir of prodDirs) {
  for (const file of walkFiles(path.join(repoRoot, dir), [".ts", ".tsx"])) {
    inspectTsFile(file, true);
    tsFilesChecked += 1;
  }
}
for (const file of walkFiles(path.join(repoRoot, "tests"), [".ts", ".tsx"])) {
  inspectTsFile(file, false);
  tsFilesChecked += 1;
}

checkLeanFiles();
checkLeanExportDrift();
checkTlaAndPortability();

if (violations.length > 0) {
  console.error(`ARCHITECTURE RATCHETS FAILED (${violations.length} violation(s)):`);
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  process.exit(1);
}

console.log(
  `ARCHITECTURE RATCHETS PASSED: audited ${tsFilesChecked} TS/TSX files via TypeScript AST, ` +
    `Lean 4 lexical soundness + live export drift, and TLA+ v1.7.4 pin/portability.`
);
