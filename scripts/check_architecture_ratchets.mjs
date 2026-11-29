#!/usr/bin/env node
/**
 * AST & Lexical Architecture Ratchets for trip-planner.
 *
 * Uses the TypeScript Compiler API for exact AST checks (never regexes on TS/TSX)
 * and a full Lean 4 lexer handling nested block comments, line comments, raw strings
 * (`r#"..."#`), interpolated strings (`s!"{...}"`), char literals (including `\xNN` /
 * `\uNNNN` escapes), and guillemet identifiers (`«...»`).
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

/** Approved href sanitizer/deeplink call targets keyed by their canonical source module. */
const APPROVED_HREF_IMPORTS = new Map([
  ["getUberLink", "@/lib/deeplinks"],
  ["getLyftLink", "@/lib/deeplinks"],
  ["getGoogleMapsLink", "@/lib/deeplinks"],
  ["getGoogleMapsSearchLink", "@/lib/deeplinks"],
  ["getAppleMapsLink", "@/lib/deeplinks"],
  ["getWazeLink", "@/lib/deeplinks"],
  ["getSmartMapsLink", "@/lib/deeplinks"],
  ["getGoogleCalendarLink", "@/lib/share"],
  ["sanitizeExternalUrl", "@/lib/primitives/safe-url"],
  ["sanitizeTelHref", "@/lib/primitives/safe-url"],
]);

/** Approved image src sanitizer call / constant keyed by their canonical source module. */
const APPROVED_IMG_SRC_CALL_IMPORTS = new Map([
  ["sanitizeImageUrl", "@/lib/primitives/safe-url"],
]);

const APPROVED_IMG_SRC_CONST_IMPORTS = new Map([
  ["DEFAULT_FALLBACK_IMAGE_URL", "@/lib/primitives/safe-url"],
]);

const SAFE_TEL_LITERAL_PATTERN = /^tel:[0-9+*#-]{2,20}$/;

export const BANNED_LEAN_TOKENS = new Set([
  "sorry",
  "sorryAx",
  "admit",
  "native_decide",
  "axiom",
  "implemented_by",
  "extern",
  "ofReduceBool",
  "trustCompiler",
  "lcProof",
]);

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

function getStaticStringValue(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

function getPropertyNameText(nameNode) {
  if (ts.isIdentifier(nameNode) || ts.isStringLiteral(nameNode) || ts.isNoSubstitutionTemplateLiteral(nameNode)) {
    return nameNode.text;
  }
  if (ts.isComputedPropertyName(nameNode)) {
    return getStaticStringValue(nameNode.expression);
  }
  return null;
}

/**
 * Determine whether an Identifier node is evaluated as a runtime value reference
 * (as opposed to a declaration name, type reference, property key, or import specifier).
 */
function isValueIdentifierReference(node) {
  const parent = node.parent;
  if (!parent) return true;

  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  if (ts.isPropertySignature(parent) && parent.name === node) return false;
  if (ts.isPropertyDeclaration(parent) && parent.name === node) return false;
  if (ts.isMethodDeclaration(parent) && parent.name === node) return false;
  if (ts.isMethodSignature(parent) && parent.name === node) return false;
  if (ts.isGetAccessorDeclaration(parent) && parent.name === node) return false;
  if (ts.isSetAccessorDeclaration(parent) && parent.name === node) return false;
  if (ts.isParameter(parent) && parent.name === node) return false;
  if (ts.isVariableDeclaration(parent) && parent.name === node) return false;
  if (ts.isFunctionDeclaration(parent) && parent.name === node) return false;
  if (ts.isClassDeclaration(parent) && parent.name === node) return false;
  if (ts.isInterfaceDeclaration(parent) && parent.name === node) return false;
  if (ts.isTypeAliasDeclaration(parent) && parent.name === node) return false;
  if (ts.isTypeReferenceNode(parent) && parent.typeName === node) return false;
  if (ts.isQualifiedName(parent)) return false;
  if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)) return false;
  if (ts.isExportSpecifier(parent)) return false;
  if (ts.isLabeledStatement(parent) && parent.label === node) return false;
  if (ts.isJsxAttribute(parent) && parent.name === node) return false;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return false;

  return true;
}

/**
 * Collect top-level named imports mapping localIdentifier -> { moduleSpecifier, importedName }.
 */
function collectNamedImports(sourceFile) {
  const map = new Map();
  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause?.namedBindings) continue;
    const modSpec = getStaticStringValue(stmt.moduleSpecifier);
    if (!modSpec) continue;
    if (ts.isNamedImports(stmt.importClause.namedBindings)) {
      for (const el of stmt.importClause.namedBindings.elements) {
        const importedName = el.propertyName ? el.propertyName.text : el.name.text;
        map.set(el.name.text, { moduleSpecifier: modSpec, importedName });
      }
    }
  }
  return map;
}

/**
 * Resolve the nearest enclosing `const` VariableDeclaration initializer for `identName`
 * declared prior to `usageNode`. Rejects `let`/`var`, parameters, or uninitialized bindings.
 */
function resolveLocalBinding(identName, usageNode) {
  let cursor = usageNode;
  while (cursor) {
    const parent = cursor.parent;
    if (!parent) break;

    // Check function / arrow parameters — parameters are untrusted inputs
    if (
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isArrowFunction(parent) ||
      ts.isMethodDeclaration(parent)
    ) {
      for (const param of parent.parameters) {
        if (ts.isIdentifier(param.name) && param.name.text === identName) {
          return { kind: "untrusted_binding" };
        }
      }
    }

    if (ts.isBlock(parent) || ts.isSourceFile(parent) || ts.isCaseClause(parent) || ts.isDefaultClause(parent)) {
      const statements = parent.statements;
      for (let idx = statements.length - 1; idx >= 0; idx--) {
        const stmt = statements[idx];
        if (stmt.getStart() >= usageNode.getStart()) continue;
        if (ts.isVariableStatement(stmt)) {
          const isConst = (stmt.declarationList.flags & ts.NodeFlags.Const) !== 0;
          for (const decl of stmt.declarationList.declarations) {
            if (ts.isIdentifier(decl.name) && decl.name.text === identName) {
              if (!isConst || !decl.initializer) {
                return { kind: "untrusted_binding" };
              }
              return { kind: "const", initializer: decl.initializer };
            }
          }
        }
        if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === identName) {
          return { kind: "untrusted_binding" };
        }
      }
    }

    cursor = parent;
  }

  return { kind: "not_found" };
}

function isApprovedImportedCall(calleeExpr, approvedMap, namedImports, usageNode) {
  if (!ts.isIdentifier(calleeExpr)) return false;
  // Ensure callee was NOT shadowed by a local variable/param
  const local = resolveLocalBinding(calleeExpr.text, usageNode);
  if (local.kind !== "not_found") return false;

  const imp = namedImports.get(calleeExpr.text);
  if (!imp) return false;
  return approvedMap.get(imp.importedName) === imp.moduleSpecifier;
}

function isApprovedImportedConst(identExpr, approvedMap, namedImports, usageNode) {
  const local = resolveLocalBinding(identExpr.text, usageNode);
  if (local.kind !== "not_found") return false;

  const imp = namedImports.get(identExpr.text);
  if (!imp) return false;
  return approvedMap.get(imp.importedName) === imp.moduleSpecifier;
}

function isSafeHrefLiteral(raw) {
  const val = raw.trim();
  if (!val) return false;
  if (val.startsWith("https://")) return true;
  if (val.startsWith("/") && !val.startsWith("//")) return true;
  if (SAFE_TEL_LITERAL_PATTERN.test(val)) return true;
  return false;
}

function isSafeImgSrcLiteral(raw) {
  const val = raw.trim();
  return val.startsWith("https://images.pexels.com/");
}

function isSafeHrefExpression(expr, namedImports, visited = new Set()) {
  if (ts.isParenthesizedExpression(expr)) {
    return isSafeHrefExpression(expr.expression, namedImports, visited);
  }

  const staticStr = getStaticStringValue(expr);
  if (staticStr !== null) {
    return isSafeHrefLiteral(staticStr);
  }

  if (ts.isCallExpression(expr)) {
    return isApprovedImportedCall(expr.expression, APPROVED_HREF_IMPORTS, namedImports, expr);
  }

  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
      return (
        isSafeHrefExpression(expr.left, namedImports, visited) &&
        isSafeHrefExpression(expr.right, namedImports, visited)
      );
    }
    return false;
  }

  if (ts.isConditionalExpression(expr)) {
    return (
      isSafeHrefExpression(expr.whenTrue, namedImports, visited) &&
      isSafeHrefExpression(expr.whenFalse, namedImports, visited)
    );
  }

  if (ts.isIdentifier(expr)) {
    if (visited.has(expr.text)) return false;
    const binding = resolveLocalBinding(expr.text, expr);
    if (binding.kind !== "const") return false;
    const nextVisited = new Set(visited);
    nextVisited.add(expr.text);
    return isSafeHrefExpression(binding.initializer, namedImports, nextVisited);
  }

  return false;
}

function isSafeImgSrcExpression(expr, namedImports, visited = new Set()) {
  if (ts.isParenthesizedExpression(expr)) {
    return isSafeImgSrcExpression(expr.expression, namedImports, visited);
  }

  const staticStr = getStaticStringValue(expr);
  if (staticStr !== null) {
    return isSafeImgSrcLiteral(staticStr);
  }

  if (ts.isCallExpression(expr)) {
    return isApprovedImportedCall(
      expr.expression,
      APPROVED_IMG_SRC_CALL_IMPORTS,
      namedImports,
      expr
    );
  }

  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
      return (
        isSafeImgSrcExpression(expr.left, namedImports, visited) &&
        isSafeImgSrcExpression(expr.right, namedImports, visited)
      );
    }
    return false;
  }

  if (ts.isConditionalExpression(expr)) {
    return (
      isSafeImgSrcExpression(expr.whenTrue, namedImports, visited) &&
      isSafeImgSrcExpression(expr.whenFalse, namedImports, visited)
    );
  }

  if (ts.isIdentifier(expr)) {
    if (isApprovedImportedConst(expr, APPROVED_IMG_SRC_CONST_IMPORTS, namedImports, expr)) {
      return true;
    }
    if (visited.has(expr.text)) return false;
    const binding = resolveLocalBinding(expr.text, expr);
    if (binding.kind !== "const") return false;
    const nextVisited = new Set(visited);
    nextVisited.add(expr.text);
    return isSafeImgSrcExpression(binding.initializer, namedImports, nextVisited);
  }

  return false;
}

/**
 * Inspect a single TypeScript / TSX source string with the TypeScript Compiler API.
 * Returns an array of human-readable violation strings (empty when clean).
 */
export function inspectTsSource(text, relPath, isProduction) {
  const localViolations = [];
  const addViolation = (category, line, message) => {
    localViolations.push(`[${category}] ${relPath}:${line}: ${message}`);
  };

  const scriptKind = relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(relPath, text, ts.ScriptTarget.Latest, true, scriptKind);
  const namedImports = collectNamedImports(sourceFile);

  const allowRawFetch = relPath === "lib/primitives/http.ts";
  const allowRawLocalStorage = relPath === "lib/storage.ts";

  function visit(node) {
    // 1. Zero explicit `any` across production AND tests
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      addViolation("no-explicit-any", getLineNumber(sourceFile, node.getStart()), "Explicit `any` type is forbidden");
    }

    if (isProduction) {
      // 2. Zero non-null assertions `!` in production code
      if (node.kind === ts.SyntaxKind.NonNullExpression) {
        addViolation(
          "no-non-null-assertion",
          getLineNumber(sourceFile, node.getStart()),
          "Non-null assertion (`!`) is forbidden in production code"
        );
      }

      // 3. Zero dangerouslySetInnerHTML in JSX attributes OR object literals
      if (ts.isJsxAttribute(node) && node.name.getText(sourceFile) === "dangerouslySetInnerHTML") {
        addViolation("no-unsafe-dom", getLineNumber(sourceFile, node.getStart()), "`dangerouslySetInnerHTML` is forbidden");
      }
      if (
        (ts.isPropertyAssignment(node) && getPropertyNameText(node.name) === "dangerouslySetInnerHTML") ||
        (ts.isShorthandPropertyAssignment(node) && node.name.text === "dangerouslySetInnerHTML")
      ) {
        addViolation(
          "no-unsafe-dom",
          getLineNumber(sourceFile, node.getStart()),
          "`dangerouslySetInnerHTML` property in object literal is forbidden"
        );
      }

      // 4. Value identifier checks: eval, Function, bare/aliased fetch, localStorage
      if (ts.isIdentifier(node) && isValueIdentifierReference(node)) {
        if (node.text === "eval" || node.text === "Function") {
          addViolation(
            "no-unsafe-eval",
            getLineNumber(sourceFile, node.getStart()),
            `\`${node.text}\` dynamic code evaluation is forbidden`
          );
        }
        if (node.text === "fetch" && !allowRawFetch) {
          addViolation(
            "layer0-fetch",
            getLineNumber(sourceFile, node.getStart()),
            "Direct or aliased `fetch` outside lib/primitives/http.ts is forbidden"
          );
        }
        if (node.text === "localStorage" && !allowRawLocalStorage) {
          addViolation(
            "layer0-storage",
            getLineNumber(sourceFile, node.getStart()),
            "Direct `localStorage` access outside lib/storage.ts is forbidden"
          );
        }
      }

      // 5. Property access checks: *.eval, *.Function, *.fetch, *.localStorage, document.write/writeln
      if (ts.isPropertyAccessExpression(node)) {
        const propName = node.name.text;
        const objText = node.expression.getText(sourceFile);

        if (propName === "eval" || propName === "Function") {
          addViolation(
            "no-unsafe-eval",
            getLineNumber(sourceFile, node.getStart()),
            `Member access \`${objText}.${propName}\` is forbidden`
          );
        }
        if (propName === "fetch" && !allowRawFetch) {
          addViolation(
            "layer0-fetch",
            getLineNumber(sourceFile, node.getStart()),
            `Member access \`${objText}.fetch\` outside lib/primitives/http.ts is forbidden`
          );
        }
        if (propName === "localStorage" && !allowRawLocalStorage) {
          addViolation(
            "layer0-storage",
            getLineNumber(sourceFile, node.getStart()),
            `Member access \`${objText}.localStorage\` outside lib/storage.ts is forbidden`
          );
        }
        if (
          (propName === "write" || propName === "writeln") &&
          (objText === "document" || objText.endsWith(".document"))
        ) {
          addViolation(
            "no-unsafe-dom",
            getLineNumber(sourceFile, node.getStart()),
            "`document.write()` / `document.writeln()` is forbidden"
          );
        }
      }

      // 6. Bracket element access checks: window["localStorage"], globalThis["eval"], self["fetch"], document["write"]
      if (ts.isElementAccessExpression(node) && node.argumentExpression) {
        const key = getStaticStringValue(node.argumentExpression);
        if (key !== null) {
          const objText = node.expression.getText(sourceFile);
          if (key === "eval" || key === "Function") {
            addViolation(
              "no-unsafe-eval",
              getLineNumber(sourceFile, node.getStart()),
              `Computed access \`${objText}["${key}"]\` is forbidden`
            );
          }
          if (key === "fetch" && !allowRawFetch) {
            addViolation(
              "layer0-fetch",
              getLineNumber(sourceFile, node.getStart()),
              `Computed access \`${objText}["fetch"]\` outside lib/primitives/http.ts is forbidden`
            );
          }
          if (key === "localStorage" && !allowRawLocalStorage) {
            addViolation(
              "layer0-storage",
              getLineNumber(sourceFile, node.getStart()),
              `Computed access \`${objText}["localStorage"]\` outside lib/storage.ts is forbidden`
            );
          }
          if (
            (key === "write" || key === "writeln") &&
            (objText === "document" || objText.endsWith(".document"))
          ) {
            addViolation(
              "no-unsafe-dom",
              getLineNumber(sourceFile, node.getStart()),
              `Computed access \`${objText}["${key}"]\` is forbidden`
            );
          }
        }
      }

      // 7. Safe JSX <a href=...>, <img src=...>, and forbidden spreads on intrinsic HTML elements
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tagName = node.tagName.getText(sourceFile);
        const isIntrinsicHtmlTag = /^[a-z]/.test(tagName);

        for (const prop of node.attributes.properties) {
          if (ts.isJsxSpreadAttribute(prop) && isIntrinsicHtmlTag) {
            addViolation(
              "no-unsafe-dom",
              getLineNumber(sourceFile, prop.getStart()),
              `JSX spread attribute on intrinsic <${tagName}> element is forbidden (may smuggle dangerouslySetInnerHTML/href/src)`
            );
          }

          if (tagName === "a" && ts.isJsxAttribute(prop) && prop.name.getText(sourceFile) === "href") {
            if (!prop.initializer) {
              addViolation("safe-href", getLineNumber(sourceFile, prop.getStart()), "Empty <a href> attribute is forbidden");
            } else if (ts.isStringLiteral(prop.initializer)) {
              const val = prop.initializer.text.trim();
              if (!isSafeHrefLiteral(val)) {
                addViolation("safe-href", getLineNumber(sourceFile, prop.getStart()), `Unsafe literal href: ${val}`);
              }
            } else if (ts.isJsxExpression(prop.initializer) && prop.initializer.expression) {
              const expr = prop.initializer.expression;
              if (!isSafeHrefExpression(expr, namedImports)) {
                addViolation(
                  "safe-href",
                  getLineNumber(sourceFile, prop.getStart()),
                  `Unsanitized <a href={${expr.getText(sourceFile)}}> must route through lib/deeplinks.ts or lib/primitives/safe-url.ts`
                );
              }
            } else {
              addViolation("safe-href", getLineNumber(sourceFile, prop.getStart()), "Unsupported <a href> initializer");
            }
          }

          if (tagName === "img" && ts.isJsxAttribute(prop) && prop.name.getText(sourceFile) === "src") {
            if (!prop.initializer) {
              addViolation("safe-img-src", getLineNumber(sourceFile, prop.getStart()), "Empty <img src> attribute is forbidden");
            } else if (ts.isStringLiteral(prop.initializer)) {
              const val = prop.initializer.text.trim();
              if (!isSafeImgSrcLiteral(val)) {
                addViolation(
                  "safe-img-src",
                  getLineNumber(sourceFile, prop.getStart()),
                  `Unsafe literal <img src="${val}"> must target https://images.pexels.com/`
                );
              }
            } else if (ts.isJsxExpression(prop.initializer) && prop.initializer.expression) {
              const expr = prop.initializer.expression;
              if (!isSafeImgSrcExpression(expr, namedImports)) {
                addViolation(
                  "safe-img-src",
                  getLineNumber(sourceFile, prop.getStart()),
                  `Unsanitized <img src={${expr.getText(sourceFile)}}> must use sanitizeImageUrl or DEFAULT_FALLBACK_IMAGE_URL`
                );
              }
            } else {
              addViolation("safe-img-src", getLineNumber(sourceFile, prop.getStart()), "Unsupported <img src> initializer");
            }
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return localViolations;
}

/**
 * Sound Lean 4 lexer:
 * - Strips `-- ...` line comments and arbitrarily nested `/- ... -/` block comments
 * - Handles raw strings (`r"..."`, `r#"..."#`, `r##"..."##`) without quote desync
 * - Handles interpolated strings (`s!"..."`, `s! "..."`, `m!"..."`, `f!"..."`),
 *   recursively lexing EVERY `{ ... }` interpolation expression as live Lean code!
 * - Handles regular `"..."` strings with backslash escapes (`\"`, `\\`, `\x22`, `\u0022`)
 * - Handles char literals (`'a'`, `'"'`, `'\''`, `'\n'`, `'\x22'`, `'\u0022'`, `'\u{22}'`)
 * - Handles guillemet-escaped identifiers (`«sorry»`, `«sorryAx»`)
 * Emits identifier tokens with exact 1-based line numbers.
 */
export function tokenizeLeanIdentifiers(source) {
  const tokens = [];
  const len = source.length;
  const state = { i: 0, line: 1 };

  const isIdentStart = (ch) => /[A-Za-z_]/.test(ch);
  const isIdentCont = (ch) => /[A-Za-z0-9_']/.test(ch);
  const isHex = (ch) => /[0-9A-Fa-f]/.test(ch);

  function scanRawString(hashCount) {
    // Cursor is positioned right after opening `"` of `r#*"`
    while (state.i < len) {
      const c = source[state.i];
      if (c === "\n") {
        state.line += 1;
        state.i += 1;
        continue;
      }
      if (c === '"') {
        let hashes = 0;
        while (hashes < hashCount && state.i + 1 + hashes < len && source[state.i + 1 + hashes] === "#") {
          hashes += 1;
        }
        if (hashes === hashCount) {
          state.i += 1 + hashCount;
          return;
        }
      }
      state.i += 1;
    }
  }

  function scanRegularString() {
    // Cursor is positioned right after opening `"`
    while (state.i < len) {
      const c = source[state.i];
      if (c === "\\") {
        if (state.i + 1 < len && source[state.i + 1] === "\n") {
          state.line += 1;
        }
        state.i += 2;
        continue;
      }
      if (c === "\n") {
        state.line += 1;
        state.i += 1;
        continue;
      }
      if (c === '"') {
        state.i += 1;
        return;
      }
      state.i += 1;
    }
  }

  function scanInterpolatedString() {
    // Cursor is positioned right after opening `"` of `<prefix>!"`
    while (state.i < len) {
      const c = source[state.i];
      if (c === "\\") {
        if (state.i + 1 < len && source[state.i + 1] === "\n") {
          state.line += 1;
        }
        state.i += 2;
        continue;
      }
      if (c === "\n") {
        state.line += 1;
        state.i += 1;
        continue;
      }
      if (c === '"') {
        state.i += 1;
        return;
      }
      if (c === "{") {
        state.i += 1;
        scanCode(true);
        continue;
      }
      state.i += 1;
    }
  }

  function tryConsumeCharLiteral() {
    const start = state.i;
    if (source[start] !== "'") return false;

    // `\xHH`
    if (
      start + 5 < len &&
      source[start + 1] === "\\" &&
      source[start + 2] === "x" &&
      isHex(source[start + 3]) &&
      isHex(source[start + 4]) &&
      source[start + 5] === "'"
    ) {
      state.i = start + 6;
      return true;
    }

    // `\uHHHH`
    if (
      start + 7 < len &&
      source[start + 1] === "\\" &&
      source[start + 2] === "u" &&
      isHex(source[start + 3]) &&
      isHex(source[start + 4]) &&
      isHex(source[start + 5]) &&
      isHex(source[start + 6]) &&
      source[start + 7] === "'"
    ) {
      state.i = start + 8;
      return true;
    }

    // `\u{H...}`
    if (start + 5 < len && source[start + 1] === "\\" && source[start + 2] === "u" && source[start + 3] === "{") {
      let k = start + 4;
      while (k < len && isHex(source[k]) && k - (start + 4) < 6) {
        k += 1;
      }
      if (k > start + 4 && k + 1 < len && source[k] === "}" && source[k + 1] === "'") {
        state.i = k + 2;
        return true;
      }
    }

    // Standard single-char escape `'\n'`, `'\''`, `'\"'`, `'\\'`
    if (start + 3 < len && source[start + 1] === "\\" && source[start + 2] !== "\n" && source[start + 3] === "'") {
      state.i = start + 4;
      return true;
    }

    // Single literal character `'a'`, `'"'`
    if (
      start + 2 < len &&
      source[start + 1] !== "'" &&
      source[start + 1] !== "\\" &&
      source[start + 1] !== "\n" &&
      source[start + 2] === "'"
    ) {
      state.i = start + 3;
      return true;
    }

    return false;
  }

  function scanCode(stopOnCloseBrace) {
    let braceDepth = 0;

    while (state.i < len) {
      const ch = source[state.i];
      const next = state.i + 1 < len ? source[state.i + 1] : "";

      if (ch === "\n") {
        state.line += 1;
        state.i += 1;
        continue;
      }

      if (stopOnCloseBrace) {
        if (ch === "{") {
          braceDepth += 1;
          state.i += 1;
          continue;
        }
        if (ch === "}") {
          if (braceDepth === 0) {
            state.i += 1;
            return;
          }
          braceDepth -= 1;
          state.i += 1;
          continue;
        }
      }

      // Line comment: `-- ...`
      if (ch === "-" && next === "-") {
        state.i += 2;
        while (state.i < len && source[state.i] !== "\n") {
          state.i += 1;
        }
        continue;
      }

      // Nested block comment: `/- ... -/`
      if (ch === "/" && next === "-") {
        let depth = 1;
        state.i += 2;
        while (state.i < len && depth > 0) {
          if (source[state.i] === "\n") {
            state.line += 1;
            state.i += 1;
          } else if (source[state.i] === "/" && state.i + 1 < len && source[state.i + 1] === "-") {
            depth += 1;
            state.i += 2;
          } else if (source[state.i] === "-" && state.i + 1 < len && source[state.i + 1] === "/") {
            depth -= 1;
            state.i += 2;
          } else {
            state.i += 1;
          }
        }
        continue;
      }

      // Raw string literal: `r"..."`, `r#"..."#`, `r##"..."##`, ...
      if (ch === "r") {
        let j = state.i + 1;
        while (j < len && source[j] === "#") {
          j += 1;
        }
        if (j < len && source[j] === '"') {
          const hashCount = j - (state.i + 1);
          state.i = j + 1;
          scanRawString(hashCount);
          continue;
        }
      }

      // Guillemet-escaped identifier: `«...»`
      if (ch === "«") {
        const startLine = state.line;
        state.i += 1;
        const innerStart = state.i;
        while (state.i < len && source[state.i] !== "»") {
          if (source[state.i] === "\n") state.line += 1;
          state.i += 1;
        }
        const innerText = source.slice(innerStart, state.i).trim();
        if (state.i < len && source[state.i] === "»") {
          state.i += 1;
        }
        if (innerText.length > 0) {
          tokens.push({ text: innerText, line: startLine });
        }
        continue;
      }

      // Regular string literal: `"..."`
      if (ch === '"') {
        state.i += 1;
        scanRegularString();
        continue;
      }

      // Character literal: `'a'`, `'"'`, `'\n'`, `'\x22'`, `'\u0022'`
      if (ch === "'") {
        if (tryConsumeCharLiteral()) {
          continue;
        }
        state.i += 1;
        continue;
      }

      // Identifier token (plus interpolated string detection `<ident>!<ws>"..."`)
      if (isIdentStart(ch)) {
        const start = state.i;
        const startLine = state.line;
        state.i += 1;
        while (state.i < len && isIdentCont(source[state.i])) {
          state.i += 1;
        }
        const identText = source.slice(start, state.i);
        tokens.push({ text: identText, line: startLine });

        // Check for interpolated string: `s!"..."`, `s! "..."`, `m!"..."`, `f!"..."`
        if (state.i < len && source[state.i] === "!") {
          let look = state.i + 1;
          let addedLines = 0;
          while (look < len && (source[look] === " " || source[look] === "\t" || source[look] === "\r" || source[look] === "\n")) {
            if (source[look] === "\n") addedLines += 1;
            look += 1;
          }
          if (look < len && source[look] === '"') {
            state.line += addedLines;
            state.i = look + 1;
            scanInterpolatedString();
            continue;
          }
        }
        continue;
      }

      state.i += 1;
    }
  }

  scanCode(false);
  return tokens;
}

/**
 * Inspect a single Lean 4 source string for forbidden soundness-breaking tokens.
 */
export function inspectLeanSource(source, relPath) {
  const localViolations = [];
  const tokens = tokenizeLeanIdentifiers(source);
  for (const tok of tokens) {
    if (BANNED_LEAN_TOKENS.has(tok.text)) {
      localViolations.push(
        `[lean-soundness] ${relPath}:${tok.line}: Forbidden Lean token \`${tok.text}\` found in formal proof code`
      );
    }
  }
  return localViolations;
}

function runCli() {
  const violations = [];
  const recordViolation = (category, relPath, line, message) => {
    violations.push(`[${category}] ${relPath}:${line}: ${message}`);
  };

  // 1. TypeScript AST checks
  const prodDirs = ["app", "components", "lib", "types"];
  let tsFilesChecked = 0;
  for (const dir of prodDirs) {
    for (const file of walkFiles(path.join(repoRoot, dir), [".ts", ".tsx"])) {
      const relPath = path.relative(repoRoot, file).replace(/\\/g, "/");
      const text = readFileSync(file, "utf8");
      violations.push(...inspectTsSource(text, relPath, true));
      tsFilesChecked += 1;
    }
  }
  for (const file of walkFiles(path.join(repoRoot, "tests"), [".ts", ".tsx"])) {
    const relPath = path.relative(repoRoot, file).replace(/\\/g, "/");
    const text = readFileSync(file, "utf8");
    violations.push(...inspectTsSource(text, relPath, false));
    tsFilesChecked += 1;
  }

  // 2. Lean 4 lexical soundness checks
  const leanDir = path.join(repoRoot, "formal", "lean");
  const leanFiles = walkFiles(leanDir, [".lean"]);
  if (leanFiles.length === 0) {
    recordViolation("lean-missing", "formal/lean", 1, "No .lean files found");
  } else {
    for (const filePath of leanFiles) {
      const relPath = path.relative(repoRoot, filePath).replace(/\\/g, "/");
      const content = readFileSync(filePath, "utf8");
      violations.push(...inspectLeanSource(content, relPath));
    }
  }

  // 3. Lean live export drift check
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

  // 4. TLA+ pin, coverage, buggy invariant & portability checks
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

  if (existsSync(runTlaPath)) {
    const runTlaContent = readFileSync(runTlaPath, "utf8");
    if (!runTlaContent.includes('"-coverage"')) {
      recordViolation(
        "tla-coverage",
        "scripts/run_tla.py",
        1,
        "TLA+ runner must enforce `-coverage 1` with 0 dead actions on fixed specs"
      );
    }
  }

  for (const specFile of walkFiles(tlaDir, [".tla"])) {
    const rel = path.relative(repoRoot, specFile).replace(/\\/g, "/");
    const content = readFileSync(specFile, "utf8");
    if (/\bUNCHANGED\s+vars\b/.test(content)) {
      recordViolation("tla-fidelity", rel, 1, "Stuttering `UNCHANGED vars` no-op branch is forbidden in TLA+ specs");
    }
  }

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
      ".mts",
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

  if (violations.length > 0) {
    console.error(`ARCHITECTURE RATCHETS FAILED (${violations.length} violation(s)):`);
    for (const v of violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }

  console.log(
    `ARCHITECTURE RATCHETS PASSED: audited ${tsFilesChecked} TS/TSX files via TypeScript AST, ` +
      `Lean 4 lexical soundness + live export drift, and TLA+ v1.7.4 pin/coverage/portability.`
  );
}

const isMainEntry =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainEntry) {
  runCli();
}
