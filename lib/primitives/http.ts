/**
 * Layer-0 HTTP fetch primitive — SINGLE OWNER of all external and internal `fetch` calls.
 * Enforces URL/scheme/host allowlists, timeouts, AbortSignal composition,
 * bounded response byte ceilings, and prototype-safe JSON parsing.
 */

import { safeJsonParse, utf8ByteLength } from "@/lib/primitives/safe-json";
import { sanitizeExternalUrl } from "@/lib/primitives/safe-url";
import {
  ALLOWED_EXTERNAL_FETCH_HOSTS,
  isAllowedExternalFetchHost,
} from "@/lib/state/security-policy";

export type HttpErrorKind =
  | "invalid_url"
  | "disallowed_host"
  | "redirect_blocked"
  | "timeout"
  | "aborted"
  | "network"
  | "http_error"
  | "response_too_large"
  | "invalid_json";

export type HttpResult<T> =
  | { readonly ok: true; readonly status: number; readonly data: T }
  | {
      readonly ok: false;
      readonly kind: HttpErrorKind;
      readonly status?: number;
      readonly message: string;
    };

export interface FetchExternalJsonOptions {
  readonly allowedHosts: readonly string[];
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly headers?: Record<string, string>;
  readonly signal?: AbortSignal;
}

export interface FetchInternalJsonOptions {
  readonly method?: "GET" | "POST";
  readonly body?: unknown;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly headers?: Record<string, string>;
  readonly signal?: AbortSignal;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 256 * 1024;

function createTimeoutController(
  timeoutMs: number,
  externalSignal?: AbortSignal
): {
  readonly signal: AbortSignal;
  readonly didTimeout: () => boolean;
  readonly cleanup: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException("Request timed out", "TimeoutError"));
  }, timeoutMs);

  const cleanup = () => {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  };

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup,
  };
}

async function readBoundedResponseText(
  response: Response,
  maxBytes: number
): Promise<{ readonly ok: true; readonly text: string } | { readonly ok: false; readonly message: string }> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredBytes = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, message: "Response exceeds maximum byte limit" };
    }
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const chunks: string[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return { ok: false, message: "Response exceeds maximum byte limit" };
          }
          chunks.push(decoder.decode(value, { stream: true }));
        }
      }
      chunks.push(decoder.decode());
      return { ok: true, text: chunks.join("") };
    } finally {
      reader.releaseLock();
    }
  }

  const text = await response.text();
  if (utf8ByteLength(text) > maxBytes) {
    return { ok: false, message: "Response exceeds maximum byte limit" };
  }
  return { ok: true, text };
}

function extractErrorString(value: unknown): string | null {
  if (typeof value !== "object" || value === null || !("error" in value)) {
    return null;
  }
  const maybeError = Reflect.get(value, "error");
  return typeof maybeError === "string" && maybeError.trim().length > 0 ? maybeError : null;
}

async function executeJsonFetch(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  maxBytes: number,
  externalSignal?: AbortSignal
): Promise<HttpResult<unknown>> {
  const { signal, didTimeout, cleanup } = createTimeoutController(timeoutMs, externalSignal);

  try {
    const response = await fetch(url, { ...init, redirect: "manual", signal });
    if (
      response.type === "opaqueredirect" ||
      (response.status >= 300 && response.status < 400)
    ) {
      await response.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        kind: "redirect_blocked",
        status: response.status,
        message: "HTTP redirects are not allowed",
      };
    }

    const textResult = await readBoundedResponseText(response, maxBytes);
    if (!textResult.ok) {
      return {
        ok: false,
        kind: "response_too_large",
        status: response.status,
        message: textResult.message,
      };
    }

    const parsed = safeJsonParse(textResult.text, maxBytes);

    if (!response.ok) {
      const parsedError = parsed.ok ? extractErrorString(parsed.value) : null;
      return {
        ok: false,
        kind: "http_error",
        status: response.status,
        message: parsedError ?? `HTTP ${response.status}`,
      };
    }

    if (!parsed.ok) {
      return {
        ok: false,
        kind: "invalid_json",
        status: response.status,
        message: parsed.error,
      };
    }

    return {
      ok: true,
      status: response.status,
      data: parsed.value,
    };
  } catch (error) {
    if (didTimeout()) {
      return { ok: false, kind: "timeout", message: "Request timed out" };
    }
    if (externalSignal?.aborted || (error instanceof Error && error.name === "AbortError")) {
      return { ok: false, kind: "aborted", message: "Request was aborted" };
    }
    return {
      ok: false,
      kind: "network",
      message: error instanceof Error ? error.message : "Network request failed",
    };
  } finally {
    cleanup();
  }
}

/**
 * Fetch JSON from an allowlisted external HTTPS endpoint with strict timeout,
 * host pinning, response size cap, and prototype-safe JSON parsing.
 */
export async function fetchExternalJson(
  rawUrl: string,
  options: FetchExternalJsonOptions
): Promise<HttpResult<unknown>> {
  const safeBase = sanitizeExternalUrl(rawUrl, {
    allowHttp: false,
    context: "external_fetch",
  });
  if (!safeBase) {
    return { ok: false, kind: "invalid_url", message: "URL rejected by security policy" };
  }

  // Enforce the canonical live policy table from lib/state/security-policy.ts as the
  // non-bypassable ceiling, intersected with the caller's narrowed host subset.
  const canonicalChecked = sanitizeExternalUrl(rawUrl, {
    allowedHosts: ALLOWED_EXTERNAL_FETCH_HOSTS,
    allowHttp: false,
    context: "external_fetch",
  });
  if (!canonicalChecked) {
    return { ok: false, kind: "disallowed_host", message: "Host is not in canonical allowlist" };
  }

  const effectiveAllowedHosts = options.allowedHosts.filter((host) =>
    isAllowedExternalFetchHost(host)
  );
  const hostChecked = sanitizeExternalUrl(canonicalChecked, {
    allowedHosts: effectiveAllowedHosts,
    allowHttp: false,
    context: "external_fetch",
  });
  if (!hostChecked) {
    return { ok: false, kind: "disallowed_host", message: "Host is not in allowlist" };
  }

  return executeJsonFetch(
    hostChecked,
    {
      method: "GET",
      headers: options.headers,
      redirect: "manual",
    },
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    options.maxBytes ?? DEFAULT_MAX_BYTES,
    options.signal
  );
}

/**
 * Fetch JSON from a relative same-origin API route (`/api/...`).
 */
export async function fetchInternalJson(
  apiPath: string,
  options: FetchInternalJsonOptions = {}
): Promise<HttpResult<unknown>> {
  if (!apiPath.startsWith("/api/") || apiPath.startsWith("//") || /[\u0000-\u001F\u007F]/.test(apiPath)) {
    return { ok: false, kind: "invalid_url", message: "Invalid internal API path" };
  }

  const method = options.method ?? "GET";
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  let serializedBody: string | undefined;

  if (options.body !== undefined) {
    headers["Content-Type"] = headers["Content-Type"] ?? "application/json";
    serializedBody = JSON.stringify(options.body);
  }

  return executeJsonFetch(
    apiPath,
    {
      method,
      headers,
      body: serializedBody,
    },
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    options.maxBytes ?? DEFAULT_MAX_BYTES,
    options.signal
  );
}
