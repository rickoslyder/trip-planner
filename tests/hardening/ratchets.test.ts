import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  inspectLeanSource,
  inspectTsSource,
  tokenizeLeanIdentifiers,
} from "@/scripts/check_architecture_ratchets.mjs";

describe("Architecture AST & Lean 4 lexical ratchets", () => {
  it("catches all TypeScript AST security-gate bypass vectors", () => {
    const mustFailCases: ReadonlyArray<{ readonly label: string; readonly code: string; readonly category: string }> = [
      {
        label: "bare Function(...) without new",
        code: `export const x = Function("return 1")();`,
        category: "[no-unsafe-eval]",
      },
      {
        label: "new Function(...)",
        code: `export const x = new Function("return 1")();`,
        category: "[no-unsafe-eval]",
      },
      {
        label: "globalThis.eval(...)",
        code: `export const x = globalThis.eval("1");`,
        category: "[no-unsafe-eval]",
      },
      {
        label: "window.eval(...)",
        code: `export const x = window.eval("1");`,
        category: "[no-unsafe-eval]",
      },
      {
        label: 'window["eval"](...)',
        code: `export const x = window["eval"]("1");`,
        category: "[no-unsafe-eval]",
      },
      {
        label: "self.fetch(...)",
        code: `export const run = () => self.fetch("https://example.com");`,
        category: "[layer0-fetch]",
      },
      {
        label: "aliased const fn = fetch",
        code: `const fn = fetch; export const run = () => fn("https://example.com");`,
        category: "[layer0-fetch]",
      },
      {
        label: 'globalThis["fetch"]',
        code: `export const run = () => globalThis["fetch"]("https://example.com");`,
        category: "[layer0-fetch]",
      },
      {
        label: 'window["localStorage"]',
        code: `export const read = () => window["localStorage"].getItem("k");`,
        category: "[layer0-storage]",
      },
      {
        label: 'document["write"]',
        code: `export const w = () => document["write"]("<script>1</script>");`,
        category: "[no-unsafe-dom]",
      },
      {
        label: 'literal <img src="javascript:alert(1)" />',
        code: `export function C() { return <img src="javascript:alert(1)" alt="x" />; }`,
        category: "[safe-img-src]",
      },
      {
        label: 'literal <img src="https://evil.example/x.png" />',
        code: `export function C() { return <img src="https://evil.example/x.png" alt="x" />; }`,
        category: "[safe-img-src]",
      },
      {
        label: 'protocol-relative <a href="//evil.com">',
        code: `export function C() { return <a href="//evil.com">x</a>; }`,
        category: "[safe-href]",
      },
      {
        label: "spoofed safeImageSrc variable name without sanitizer initializer",
        code: `export function C({ untrusted }: { untrusted: string }) { const safeImageSrc = untrusted; return <img src={safeImageSrc} alt="x" />; }`,
        category: "[safe-img-src]",
      },
      {
        label: "spoofed universalHref variable name without sanitizer initializer",
        code: `export function C({ untrusted }: { untrusted: string }) { const universalHref = untrusted; return <a href={universalHref}>call</a>; }`,
        category: "[safe-href]",
      },
      {
        label: "mutable let binding on img src",
        code: `import { sanitizeImageUrl } from "@/lib/primitives/safe-url"; export function C({ u }: { u: string }) { let src = sanitizeImageUrl(u); return <img src={src} alt="x" />; }`,
        category: "[safe-img-src]",
      },
      {
        label: "JSX spread on intrinsic <div>",
        code: `export function C(props: Record<string, unknown>) { return <div {...props} />; }`,
        category: "[no-unsafe-dom]",
      },
      {
        label: "JSX spread on intrinsic <a>",
        code: `export function C(props: Record<string, unknown>) { return <a {...props}>x</a>; }`,
        category: "[no-unsafe-dom]",
      },
      {
        label: "dangerouslySetInnerHTML in object literal",
        code: `export const bad = { dangerouslySetInnerHTML: { __html: "<b>x</b>" } };`,
        category: "[no-unsafe-dom]",
      },
    ];

    for (const tc of mustFailCases) {
      const found = inspectTsSource(tc.code, "components/TestProbe.tsx", true);
      assert.ok(
        found.some((msg) => msg.startsWith(tc.category)),
        `Expected ${tc.category} violation for "${tc.label}", got: ${JSON.stringify(found)}`
      );
    }
  });

  it("allows properly sanitized TypeScript/JSX sinks derived from canonical Layer-0 helpers", () => {
    const cleanComponent = `
      import { getUberLink } from "@/lib/deeplinks";
      import { DEFAULT_FALLBACK_IMAGE_URL, sanitizeImageUrl, sanitizeTelHref } from "@/lib/primitives/safe-url";

      export function SafeCard({ url, phone }: { url: string; phone: string }) {
        const safeImageSrc = sanitizeImageUrl(url) ?? DEFAULT_FALLBACK_IMAGE_URL;
        const universalHref = sanitizeTelHref(phone) ?? "tel:112";
        const policeHref = sanitizeTelHref("911") ?? universalHref;
        return (
          <div>
            <img src={safeImageSrc} alt="ok" />
            <img src="https://images.pexels.com/photos/1/ok.jpeg" alt="ok" />
            <a href={universalHref}>Call</a>
            <a href={policeHref}>Police</a>
            <a href={getUberLink({ address: "Tokyo" })}>Uber</a>
            <a href="https://example.com">Docs</a>
            <a href="/privacy">Privacy</a>
          </div>
        );
      }
    `;

    const violations = inspectTsSource(cleanComponent, "components/SafeCard.tsx", true);
    assert.deepEqual(violations, []);
  });

  it("catches Lean 4 raw-string, string-interpolation, char-literal, guillemet, and axiom-token bypasses", () => {
    // 1. Raw string r#"..."# with embedded quote must NOT swallow the rest of the file
    const rawStrBypass = `def x : String := r#"a " b"#\ntheorem cheat : False := by sorry\n`;
    const rawViolations = inspectLeanSource(rawStrBypass, "formal/lean/Probe.lean");
    assert.equal(rawViolations.length, 1);
    assert.match(rawViolations[0], /:2:.*`sorry`/);

    // 2. Multi-hash raw string r##"a "# b"##
    const multiHashBypass = `def x : String := r##"a "# b"##\naxiom bad : False\n`;
    const multiHashViolations = inspectLeanSource(multiHashBypass, "formal/lean/Probe.lean");
    assert.equal(multiHashViolations.length, 1);
    assert.match(multiHashViolations[0], /:2:.*`axiom`/);

    // 3. Interpolated string s!"{(sorry : Nat)}" and spaced s! "{(sorry : Nat)}"
    const interpBypass = `def y : String := s!"{(sorry : Nat)}"\ndef z : String := s! "nested {if true then s!"{(admit : Nat)}" else "ok"}"\n`;
    const interpViolations = inspectLeanSource(interpBypass, "formal/lean/Probe.lean");
    assert.equal(interpViolations.length, 2);
    assert.match(interpViolations[0], /`sorry`/);
    assert.match(interpViolations[1], /`admit`/);

    // 4. Direct sorryAx, ofReduceBool, trustCompiler, lcProof, guillemet «sorry»
    const bannedDirect = [
      `theorem t1 : False := sorryAx False false`,
      `def t2 := Lean.ofReduceBool`,
      `def t3 := Lean.trustCompiler`,
      `def t4 := lcProof`,
      `theorem t5 : False := by «sorry»`,
    ].join("\n");
    const directViolations = inspectLeanSource(bannedDirect, "formal/lean/Probe.lean");
    assert.equal(directViolations.length, 5);

    // 5. Hex/Unicode/quote char literals do NOT desync subsequent tokens
    const charLiterals = `def c1 := '\\x22'\ndef c2 := '\\u0022'\ndef c3 := '\\u{22}'\ndef c4 := '"'\ntheorem t6 : False := by sorry\n`;
    const charViolations = inspectLeanSource(charLiterals, "formal/lean/Probe.lean");
    assert.equal(charViolations.length, 1);
    assert.match(charViolations[0], /:5:.*`sorry`/);

    // 6. Nested comments and plain string text containing banned words are safely ignored
    const cleanLean = `
      /- outer /- nested sorry axiom native_decide -/ still comment -/
      -- line comment with sorryAx ofReduceBool trustCompiler
      def msg1 : String := "this mentions sorry and axiom safely"
      def msg2 (x : Nat) : String := s!"uses axiom text outside interp {x}"
      def raw : String := r#"raw sorry " axiom"#
    `;
    assert.deepEqual(inspectLeanSource(cleanLean, "formal/lean/Clean.lean"), []);
    const cleanToks = tokenizeLeanIdentifiers(cleanLean).map((t) => t.text);
    assert.ok(cleanToks.includes("msg1"));
    assert.ok(cleanToks.includes("x"));
    assert.equal(cleanToks.includes("sorry"), false);
  });
});
