/**
 * Canonical Two-Stage Trip Generation Pipeline state machine, error taxonomy,
 * and stage timeout budgets.
 * Single Source of Truth for runtime orchestration AND Lean 4 formal proofs.
 */

export const PIPELINE_STATES = [
  "idle",
  "validating",
  "researching_stage1",
  "structuring_stage2",
  "enriching",
  "completed",
  "failed",
  "cancelled",
] as const;

export type PipelineState = (typeof PIPELINE_STATES)[number];

export const PIPELINE_TERMINAL_STATES: readonly PipelineState[] = [
  "completed",
  "failed",
  "cancelled",
] as const;

export const PIPELINE_EVENTS = [
  "start",
  "validation_ok",
  "validation_failed",
  "stage1_ok",
  "stage1_empty",
  "stage1_failed",
  "stage2_ok",
  "stage2_failed",
  "enrichment_ok",
  "enrichment_degraded",
  "abort",
] as const;

export type PipelineEvent = (typeof PIPELINE_EVENTS)[number];

export interface PipelineTransition {
  readonly from: PipelineState;
  readonly event: PipelineEvent;
  readonly to: PipelineState;
}

export const PIPELINE_TRANSITIONS: readonly PipelineTransition[] = [
  { from: "idle", event: "start", to: "validating" },

  { from: "validating", event: "validation_ok", to: "researching_stage1" },
  { from: "validating", event: "validation_failed", to: "failed" },
  { from: "validating", event: "abort", to: "cancelled" },

  { from: "researching_stage1", event: "stage1_ok", to: "structuring_stage2" },
  { from: "researching_stage1", event: "stage1_empty", to: "failed" },
  { from: "researching_stage1", event: "stage1_failed", to: "failed" },
  { from: "researching_stage1", event: "abort", to: "cancelled" },

  { from: "structuring_stage2", event: "stage2_ok", to: "enriching" },
  { from: "structuring_stage2", event: "stage2_failed", to: "failed" },
  { from: "structuring_stage2", event: "abort", to: "cancelled" },

  { from: "enriching", event: "enrichment_ok", to: "completed" },
  { from: "enriching", event: "enrichment_degraded", to: "completed" },
  { from: "enriching", event: "abort", to: "cancelled" },
] as const;

export const STAGE_BUDGET_MS = {
  validating: 1000,
  researching_stage1: 30000,
  structuring_stage2: 20000,
  enriching: 8000,
  total: 60000,
} as const;

export const PIPELINE_ERROR_CODES = [
  "invalid_json",
  "validation_error",
  "payload_too_large",
  "missing_api_key",
  "rate_limited",
  "upstream_timeout",
  "upstream_empty",
  "upstream_error",
  "parse_error",
  "aborted",
  "internal_error",
] as const;

export type PipelineErrorCode = (typeof PIPELINE_ERROR_CODES)[number];

export interface ErrorClassificationRule {
  readonly code: PipelineErrorCode;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly clientMessage: string;
}

export const ERROR_CLASSIFICATION: readonly ErrorClassificationRule[] = [
  {
    code: "invalid_json",
    httpStatus: 400,
    retryable: false,
    clientMessage: "Request body must be valid JSON",
  },
  {
    code: "validation_error",
    httpStatus: 400,
    retryable: false,
    clientMessage: "Invalid request parameters",
  },
  {
    code: "payload_too_large",
    httpStatus: 413,
    retryable: false,
    clientMessage: "Request payload exceeds maximum allowed size",
  },
  {
    code: "missing_api_key",
    httpStatus: 500,
    retryable: false,
    clientMessage: "API key not configured",
  },
  {
    code: "rate_limited",
    httpStatus: 429,
    retryable: true,
    clientMessage: "AI service is currently rate limited. Please try again shortly.",
  },
  {
    code: "upstream_timeout",
    httpStatus: 504,
    retryable: true,
    clientMessage: "AI service timed out. Please try again.",
  },
  {
    code: "upstream_empty",
    httpStatus: 502,
    retryable: true,
    clientMessage: "AI service returned an empty itinerary response.",
  },
  {
    code: "upstream_error",
    httpStatus: 502,
    retryable: true,
    clientMessage: "Upstream AI service failed. Please try again.",
  },
  {
    code: "parse_error",
    httpStatus: 502,
    retryable: true,
    clientMessage: "Failed to parse itinerary response.",
  },
  {
    code: "aborted",
    httpStatus: 499,
    retryable: false,
    clientMessage: "Request was cancelled.",
  },
  {
    code: "internal_error",
    httpStatus: 500,
    retryable: false,
    clientMessage: "Internal server error.",
  },
] as const;

export function isTerminalPipelineState(state: PipelineState): boolean {
  return (PIPELINE_TERMINAL_STATES as readonly string[]).includes(state);
}

export function transitionPipeline(
  current: PipelineState,
  event: PipelineEvent
): PipelineState | null {
  for (const rule of PIPELINE_TRANSITIONS) {
    if (rule.from === current && rule.event === event) {
      return rule.to;
    }
  }
  return null;
}

export function assertPipelineTransition(
  current: PipelineState,
  event: PipelineEvent
): PipelineState {
  const next = transitionPipeline(current, event);
  if (next === null) {
    throw new Error(`Illegal pipeline transition: ${current} --(${event})--> ?`);
  }
  return next;
}

export function classifyPipelineError(code: PipelineErrorCode): ErrorClassificationRule {
  const rule = ERROR_CLASSIFICATION.find((entry) => entry.code === code);
  if (rule) return rule;
  return ERROR_CLASSIFICATION[ERROR_CLASSIFICATION.length - 1];
}
