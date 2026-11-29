/**
 * Shared server-side API boundary primitives:
 * - Bounded JSON body decoding (413 / 400)
 * - Stage timeout + AbortSignal racing
 * - Deterministic error classification -> HTTP status & sanitized error envelope
 */

import { NextRequest, NextResponse } from "next/server";
import { safeJsonParse, utf8ByteLength } from "@/lib/primitives/safe-json";
import {
  classifyPipelineError,
  type PipelineErrorCode,
} from "@/lib/state/generation-pipeline";
import { DOMAIN_BOUNDS } from "@/lib/state/security-policy";

export class StageTimeoutError extends Error {
  constructor(stage: string, budgetMs: number) {
    super(`Stage ${stage} exceeded timeout of ${budgetMs}ms`);
    this.name = "StageTimeoutError";
  }
}

export class StageAbortError extends Error {
  constructor() {
    super("Request aborted by client");
    this.name = "StageAbortError";
  }
}

export type BoundedBodyResult =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly errorCode: "payload_too_large" | "invalid_json" };

/**
 * Read and parse an incoming NextRequest JSON body with strict byte cap
 * and prototype-pollution protection.
 */
export async function readBoundedJsonBody(
  request: NextRequest,
  maxBytes = DOMAIN_BOUNDS.maxApiBodyBytes
): Promise<BoundedBodyResult> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, errorCode: "payload_too_large" };
    }
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return { ok: false, errorCode: "invalid_json" };
  }

  if (utf8ByteLength(rawText) > maxBytes) {
    return { ok: false, errorCode: "payload_too_large" };
  }

  const parsed = safeJsonParse(rawText, maxBytes);
  if (!parsed.ok) {
    return { ok: false, errorCode: "invalid_json" };
  }

  return { ok: true, data: parsed.value };
}

/**
 * Execute an async stage operation with an explicit timeout budget and caller AbortSignal.
 */
export async function runWithStageBudget<T>(
  stageName: string,
  budgetMs: number,
  signal: AbortSignal | undefined,
  task: (stageSignal: AbortSignal) => Promise<T>
): Promise<T> {
  if (signal?.aborted) {
    throw new StageAbortError();
  }

  const stageController = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  return new Promise<T>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
    };

    const finishResolve = (val: T) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };

    const finishReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onAbort = () => {
      stageController.abort();
      finishReject(new StageAbortError());
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    timer = setTimeout(() => {
      stageController.abort();
      finishReject(new StageTimeoutError(stageName, budgetMs));
    }, budgetMs);

    task(stageController.signal).then(finishResolve, finishReject);
  });
}

/**
 * Classify an unknown upstream error into a canonical PipelineErrorCode
 * without leaking upstream credentials or stack internals.
 */
export function classifyUpstreamException(error: unknown): PipelineErrorCode {
  if (error instanceof StageAbortError) {
    return "aborted";
  }
  if (error instanceof StageTimeoutError) {
    return "upstream_timeout";
  }

  if (error && typeof error === "object") {
    const name = Reflect.get(error, "name");
    if (name === "AbortError") {
      return "aborted";
    }
    if (name === "TimeoutError") {
      return "upstream_timeout";
    }

    const status = Reflect.get(error, "status");
    const statusCode = Reflect.get(error, "statusCode");
    const numericStatus =
      typeof status === "number"
        ? status
        : typeof statusCode === "number"
          ? statusCode
          : undefined;

    if (numericStatus === 429) {
      return "rate_limited";
    }
    if (numericStatus === 504 || numericStatus === 408) {
      return "upstream_timeout";
    }
  }

  const message = error instanceof Error ? error.message.toLowerCase() : "";
  if (message.includes("429") || message.includes("rate limit") || message.includes("resource_exhausted") || message.includes("quota")) {
    return "rate_limited";
  }
  if (message.includes("timeout") || message.includes("timed out")) {
    return "upstream_timeout";
  }
  if (message.includes("abort")) {
    return "aborted";
  }

  return "upstream_error";
}

/**
 * Build a sanitized JSON error NextResponse from a canonical PipelineErrorCode.
 */
export function buildErrorResponse(
  errorCode: PipelineErrorCode,
  overrideSafeMessage?: string
): NextResponse {
  const rule = classifyPipelineError(errorCode);
  return NextResponse.json(
    {
      success: false,
      error: overrideSafeMessage ?? rule.clientMessage,
      code: rule.code,
    },
    { status: rule.httpStatus }
  );
}
