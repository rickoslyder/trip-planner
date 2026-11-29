#!/usr/bin/env node
/**
 * Bare-runtime Lean 4 table exporter.
 * Directly imports the LIVE canonical TypeScript policy & state-machine tables
 * under `lib/state/*.ts` using Node 22 native TypeScript execution (zero npm deps)
 * and emits `formal/lean/TripPlannerTables/Generated.lean`.
 *
 * Usage:
 *   node scripts/export_state_tables.mjs          # write Generated.lean
 *   node scripts/export_state_tables.mjs --check  # fail non-zero if drifted
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const outFile = path.join(repoRoot, "formal", "lean", "TripPlannerTables", "Generated.lean");

// Bare-runtime `@/` + extensionless `.ts` resolver (no npm dependencies)
registerHooks({
  resolve(specifier, context, nextResolve) {
    let basePath = null;
    if (specifier.startsWith("@/")) {
      basePath = path.join(repoRoot, specifier.slice(2));
    } else if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:")
    ) {
      basePath = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
    }

    if (basePath) {
      for (const candidate of [basePath, `${basePath}.ts`, `${basePath}.mjs`, path.join(basePath, "index.ts")]) {
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const pipelineMod = await import("@/lib/state/generation-pipeline");
const sessionMod = await import("@/lib/state/client-session");
const policyMod = await import("@/lib/state/security-policy");

function toLeanIdent(raw) {
  const cleaned = String(raw).replace(/:$/, "");
  const parts = cleaned.split(/[^A-Za-z0-9]+/).filter(Boolean);
  return parts
    .map((part, idx) =>
      idx === 0 ? part.toLowerCase() : part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()
    )
    .join("");
}

function leanBool(b) {
  return b ? "true" : "false";
}

function emitInductive(typeName, rawValues) {
  const ctors = rawValues.map((v) => `  | ${toLeanIdent(v)}`).join("\n");
  const allList = rawValues.map((v) => `.${toLeanIdent(v)}`).join(", ");
  return [
    `inductive ${typeName} where`,
    ctors,
    `  deriving Repr, DecidableEq, BEq`,
    ``,
    `def all${typeName}s : List ${typeName} := [${allList}]`,
  ].join("\n");
}

function generateLeanSource() {
  const lines = [
    `/-`,
    `  AUTO-GENERATED FILE — DO NOT EDIT MANUALLY.`,
    `  Source of truth: lib/state/generation-pipeline.ts, lib/state/client-session.ts, lib/state/security-policy.ts`,
    `  Regenerate with: node scripts/export_state_tables.mjs`,
    `-/`,
    ``,
    `namespace TripPlannerTables`,
    ``,
    `-- ============================================================`,
    `-- 1. Two-Stage Generation Pipeline`,
    `-- ============================================================`,
    ``,
    emitInductive("PipelineState", pipelineMod.PIPELINE_STATES),
    ``,
    emitInductive("PipelineEvent", pipelineMod.PIPELINE_EVENTS),
    ``,
    emitInductive("PipelineErrorCode", pipelineMod.PIPELINE_ERROR_CODES),
    ``,
    `def pipelineTerminalStates : List PipelineState := [${pipelineMod.PIPELINE_TERMINAL_STATES.map(
      (s) => `.${toLeanIdent(s)}`
    ).join(", ")}]`,
    ``,
    `def isTerminalPipelineState (s : PipelineState) : Bool :=`,
    `  pipelineTerminalStates.contains s`,
    ``,
    `def pipelineTransitions : List (PipelineState × PipelineEvent × PipelineState) := [`,
    ...pipelineMod.PIPELINE_TRANSITIONS.map(
      (t, idx) =>
        `  (.${toLeanIdent(t.from)}, .${toLeanIdent(t.event)}, .${toLeanIdent(t.to)})${
          idx + 1 < pipelineMod.PIPELINE_TRANSITIONS.length ? "," : ""
        }`
    ),
    `]`,
    ``,
    `def transitionPipeline (s : PipelineState) (e : PipelineEvent) : Option PipelineState :=`,
    `  match pipelineTransitions.find? (fun entry => entry.1 == s && entry.2.1 == e) with`,
    `  | some entry => some entry.2.2`,
    `  | none => none`,
    ``,
    `def stageBudgetValidating : Nat := ${pipelineMod.STAGE_BUDGET_MS.validating}`,
    `def stageBudgetStage1 : Nat := ${pipelineMod.STAGE_BUDGET_MS.researching_stage1}`,
    `def stageBudgetStage2 : Nat := ${pipelineMod.STAGE_BUDGET_MS.structuring_stage2}`,
    `def stageBudgetEnriching : Nat := ${pipelineMod.STAGE_BUDGET_MS.enriching}`,
    `def stageBudgetTotal : Nat := ${pipelineMod.STAGE_BUDGET_MS.total}`,
    ``,
    `def errorClassificationTable : List (PipelineErrorCode × Nat × Bool) := [`,
    ...pipelineMod.ERROR_CLASSIFICATION.map(
      (r, idx) =>
        `  (.${toLeanIdent(r.code)}, ${r.httpStatus}, ${leanBool(r.retryable)})${
          idx + 1 < pipelineMod.ERROR_CLASSIFICATION.length ? "," : ""
        }`
    ),
    `]`,
    ``,
    `def classifyError (c : PipelineErrorCode) : Option (Nat × Bool) :=`,
    `  match errorClassificationTable.find? (fun entry => entry.1 == c) with`,
    `  | some entry => some entry.2`,
    `  | none => none`,
    ``,
    `-- ============================================================`,
    `-- 2. Client Trip Session & Chat Turn State Machines`,
    `-- ============================================================`,
    ``,
    emitInductive("ClientViewState", sessionMod.CLIENT_VIEW_STATES),
    ``,
    emitInductive("ClientSessionEvent", sessionMod.CLIENT_SESSION_EVENTS),
    ``,
    `structure ClientTransitionRule where`,
    `  fromState : ClientViewState`,
    `  event : ClientSessionEvent`,
    `  toState : ClientViewState`,
    `  supersedesInflight : Bool`,
    `  requiresCurrentRequest : Bool`,
    `  deriving Repr, DecidableEq, BEq`,
    ``,
    `def clientSessionTransitions : List ClientTransitionRule := [`,
    ...sessionMod.CLIENT_SESSION_TRANSITIONS.map(
      (t, idx) =>
        `  { fromState := .${toLeanIdent(t.from)}, event := .${toLeanIdent(t.event)}, toState := .${toLeanIdent(
          t.to
        )}, supersedesInflight := ${leanBool(t.supersedesInflight)}, requiresCurrentRequest := ${leanBool(
          t.requiresCurrentRequest
        )} }${idx + 1 < sessionMod.CLIENT_SESSION_TRANSITIONS.length ? "," : ""}`
    ),
    `]`,
    ``,
    `def lookupClientTransition (s : ClientViewState) (e : ClientSessionEvent) : Option ClientTransitionRule :=`,
    `  clientSessionTransitions.find? (fun r => r.fromState == s && r.event == e)`,
    ``,
    emitInductive("ChatTurnState", sessionMod.CHAT_TURN_STATES),
    ``,
    emitInductive("ChatTurnEvent", sessionMod.CHAT_TURN_EVENTS),
    ``,
    `def chatTurnTransitions : List (ChatTurnState × ChatTurnEvent × ChatTurnState) := [`,
    ...sessionMod.CHAT_TURN_TRANSITIONS.map(
      (t, idx) =>
        `  (.${toLeanIdent(t.from)}, .${toLeanIdent(t.event)}, .${toLeanIdent(t.to)})${
          idx + 1 < sessionMod.CHAT_TURN_TRANSITIONS.length ? "," : ""
        }`
    ),
    `]`,
    ``,
    `def transitionChatTurn (s : ChatTurnState) (e : ChatTurnEvent) : Option ChatTurnState :=`,
    `  match chatTurnTransitions.find? (fun entry => entry.1 == s && entry.2.1 == e) with`,
    `  | some entry => some entry.2.2`,
    `  | none => none`,
    ``,
    `-- ============================================================`,
    `-- 3. Security Policy, URL Schemes, Share Codec & Domain Bounds`,
    `-- ============================================================`,
    ``,
    emitInductive(
      "UrlScheme",
      policyMod.URL_SCHEME_POLICY.map((r) => r.scheme)
    ),
    ``,
    `structure UrlSchemePolicyRule where`,
    `  scheme : UrlScheme`,
    `  allowExternalLink : Bool`,
    `  allowImageSrc : Bool`,
    `  allowExternalFetch : Bool`,
    `  deriving Repr, DecidableEq, BEq`,
    ``,
    `def urlSchemePolicyTable : List UrlSchemePolicyRule := [`,
    ...policyMod.URL_SCHEME_POLICY.map(
      (r, idx) =>
        `  { scheme := .${toLeanIdent(r.scheme)}, allowExternalLink := ${leanBool(
          r.allowExternalLink
        )}, allowImageSrc := ${leanBool(r.allowImageSrc)}, allowExternalFetch := ${leanBool(
          r.allowExternalFetch
        )} }${idx + 1 < policyMod.URL_SCHEME_POLICY.length ? "," : ""}`
    ),
    `]`,
    ``,
    `def lookupUrlSchemeRule (u : UrlScheme) : Option UrlSchemePolicyRule :=`,
    `  urlSchemePolicyTable.find? (fun r => r.scheme == u)`,
    ``,
    emitInductive(
      "ShareCodecTag",
      policyMod.SHARE_CODEC_VERSIONS.map((s) => s.tag)
    ),
    ``,
    `structure ShareCodecRule where`,
    `  tag : ShareCodecTag`,
    `  supported : Bool`,
    `  maxEncodedChars : Nat`,
    `  maxDecodedBytes : Nat`,
    `  maxStops : Nat`,
    `  maxChecklistItems : Nat`,
    `  deriving Repr, DecidableEq, BEq`,
    ``,
    `def shareCodecTable : List ShareCodecRule := [`,
    ...policyMod.SHARE_CODEC_VERSIONS.map(
      (s, idx) =>
        `  { tag := .${toLeanIdent(s.tag)}, supported := ${leanBool(s.supported)}, maxEncodedChars := ${
          s.maxEncodedChars
        }, maxDecodedBytes := ${s.maxDecodedBytes}, maxStops := ${s.maxStops}, maxChecklistItems := ${
          s.maxChecklistItems
        } }${idx + 1 < policyMod.SHARE_CODEC_VERSIONS.length ? "," : ""}`
    ),
    `]`,
    ``,
    `def lookupShareCodecRule (t : ShareCodecTag) : Option ShareCodecRule :=`,
    `  shareCodecTable.find? (fun r => r.tag == t)`,
    ``,
    emitInductive("TripStyle", policyMod.TRIP_STYLES),
    ``,
    `def boundMinStops : Nat := ${policyMod.DOMAIN_BOUNDS.minStops}`,
    `def boundMaxStops : Nat := ${policyMod.DOMAIN_BOUNDS.maxStops}`,
    `def boundTargetStops : Nat := ${policyMod.DOMAIN_BOUNDS.targetStops}`,
    `def boundMaxSavedTrips : Nat := ${policyMod.DOMAIN_BOUNDS.maxSavedTrips}`,
    `def boundMaxCityLength : Nat := ${policyMod.DOMAIN_BOUNDS.maxCityLength}`,
    `def boundMaxBasecampLength : Nat := ${policyMod.DOMAIN_BOUNDS.maxBasecampLength}`,
    `def boundMaxCustomStyleLength : Nat := ${policyMod.DOMAIN_BOUNDS.maxCustomStyleLength}`,
    `def boundMaxChatMessageLength : Nat := ${policyMod.DOMAIN_BOUNDS.maxChatMessageLength}`,
    `def boundMaxChatHistoryTurns : Nat := ${policyMod.DOMAIN_BOUNDS.maxChatHistoryTurns}`,
    `def boundMaxChecklistItems : Nat := ${policyMod.DOMAIN_BOUNDS.maxChecklistItems}`,
    `def boundMaxApiBodyBytes : Nat := ${policyMod.DOMAIN_BOUNDS.maxApiBodyBytes}`,
    `def boundMaxShareDecodedBytes : Nat := ${policyMod.DOMAIN_BOUNDS.maxShareDecodedBytes}`,
    `def boundMaxShareEncodedChars : Nat := ${policyMod.DOMAIN_BOUNDS.maxShareEncodedChars}`,
    `def boundMaxUrlLength : Nat := ${policyMod.DOMAIN_BOUNDS.maxUrlLength}`,
    `def allowedExternalHostCount : Nat := ${policyMod.ALLOWED_EXTERNAL_FETCH_HOSTS.length}`,
    `def allowedImageHostCount : Nat := ${policyMod.ALLOWED_IMAGE_HOSTS.length}`,
    `def allowedDeeplinkHostCount : Nat := ${policyMod.ALLOWED_DEEPLINK_HOSTS.length}`,
    ``,
    `end TripPlannerTables`,
    ``,
  ];

  return lines.join("\n");
}

const checkMode = process.argv.includes("--check");
const generated = generateLeanSource();

if (checkMode) {
  if (!existsSync(outFile)) {
    console.error(`DRIFT: ${path.relative(repoRoot, outFile)} does not exist. Run: node scripts/export_state_tables.mjs`);
    process.exit(1);
  }
  const existing = readFileSync(outFile, "utf8");
  if (existing !== generated) {
    console.error(`DRIFT: ${path.relative(repoRoot, outFile)} is out of sync with live lib/state/*.ts tables.`);
    process.exit(1);
  }
  console.log(`OK: ${path.relative(repoRoot, outFile)} matches live production tables.`);
  process.exit(0);
}

mkdirSync(path.dirname(outFile), { recursive: true });
writeFileSync(outFile, generated, "utf8");
console.log(`Exported live tables -> ${path.relative(repoRoot, outFile)} (${generated.length} bytes)`);
