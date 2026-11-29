/**
 * Layer-0 pure JSON, prototype-pollution stripping, HTML/ICS escaping,
 * and date/time parsing primitives.
 */

const FORBIDDEN_KEYS = new Set<string>(["__proto__", "constructor", "prototype"]);
const MAX_JSON_DEPTH = 24;

export type SafeJsonParseResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: string };

function sanitizeValueRecursive(value: unknown, depth: number): unknown {
  if (depth > MAX_JSON_DEPTH) {
    throw new Error("JSON nesting depth exceeded");
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValueRecursive(item, depth + 1));
  }

  const clean: Record<string, unknown> = Object.create(null);
  for (const [key, entryValue] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      continue;
    }
    clean[key] = sanitizeValueRecursive(entryValue, depth + 1);
  }
  return Object.assign({}, clean);
}

/**
 * Recursively clone an object/array graph while dropping prototype-polluting keys
 * and enforcing a maximum nesting depth.
 */
export function stripPrototypePollution(value: unknown): unknown {
  return sanitizeValueRecursive(value, 0);
}

/**
 * Compute UTF-8 byte length safely across Node and browser environments.
 */
export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/**
 * Parse untrusted JSON with an explicit byte budget, depth limit,
 * and prototype-pollution key stripping.
 */
export function safeJsonParse(raw: string, maxBytes = 256 * 1024): SafeJsonParseResult {
  if (typeof raw !== "string") {
    return { ok: false, error: "Input is not a string" };
  }
  if (utf8ByteLength(raw) > maxBytes) {
    return { ok: false, error: "JSON payload exceeds maximum size" };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    const cleaned = stripPrototypePollution(parsed);
    return { ok: true, value: cleaned };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Invalid JSON",
    };
  }
}

function findBalancedArrayEnd(
  text: string,
  startIndex: number,
  stepBudget: { remaining: number }
): number {
  let depth = 0;
  let inString = false;
  let escapeNext = false;

  for (let i = startIndex; i < text.length; i++) {
    stepBudget.remaining -= 1;
    if (stepBudget.remaining <= 0) {
      return -1;
    }

    const char = text[i];

    if (escapeNext) {
      escapeNext = false;
      continue;
    }

    if (char === "\\") {
      if (inString) {
        escapeNext = true;
      }
      continue;
    }

    if (char === '"') {
      inString = !inString;
      continue;
    }

    if (inString) continue;

    if (char === "[") {
      depth++;
    } else if (char === "]") {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }

  return -1;
}

function scanBalancedJsonArray(text: string, maxBytes: number): string | null {
  let firstValidJsonArray: string | null = null;
  let searchFrom = 0;
  let attempts = 0;
  const maxAttempts = 64;
  const stepBudget = { remaining: Math.max(text.length * 4, 262_144) };

  while (searchFrom < text.length && attempts < maxAttempts && stepBudget.remaining > 0) {
    const startIndex = text.indexOf("[", searchFrom);
    if (startIndex === -1) break;
    attempts += 1;

    const endIndex = findBalancedArrayEnd(text, startIndex, stepBudget);
    if (endIndex === -1) {
      searchFrom = startIndex + 1;
      continue;
    }

    const candidate = text.substring(startIndex, endIndex + 1);
    const parsed = safeJsonParse(candidate, maxBytes);
    if (parsed.ok && Array.isArray(parsed.value)) {
      const hasObjectElement = parsed.value.some(
        (item) => typeof item === "object" && item !== null && !Array.isArray(item)
      );
      if (hasObjectElement) {
        return candidate;
      }
      if (firstValidJsonArray === null) {
        firstValidJsonArray = candidate;
      }
      searchFrom = endIndex + 1;
      continue;
    }

    searchFrom = startIndex + 1;
  }

  return firstValidJsonArray;
}

/**
 * Extract a balanced top-level JSON array from text that may include prose,
 * bracketed notes/citations (e.g. `[Paris]`), or markdown fences.
 * Scans candidate `[...]` blocks until one parses as valid JSON.
 */
export function extractBalancedJsonArray(text: string, maxBytes = 256 * 1024): string | null {
  const fencePattern = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match = fencePattern.exec(text);
  while (match !== null) {
    const fencedCandidate = scanBalancedJsonArray(match[1], maxBytes);
    if (fencedCandidate !== null) {
      return fencedCandidate;
    }
    match = fencePattern.exec(text);
  }

  return scanBalancedJsonArray(text, maxBytes);
}

const HTML_ESCAPE_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
  "`": "&#96;",
};

/**
 * Escape arbitrary untrusted text for safe insertion into HTML text/attribute contexts.
 */
export function escapeHtml(input: string): string {
  return input.replace(/[&<>"'`]/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

/**
 * Escape text according to RFC 5545 Section 3.3.11 and strip unsafe control chars / CRs
 * to prevent ICS property/CRLF injection.
 */
export function escapeIcsText(input: string): string {
  return input
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

/**
 * Sanitize a filename stem (without extension) for safe browser downloads.
 */
export function sanitizeDownloadFilename(name: string, fallback = "trip"): string {
  const normalized = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return normalized || fallback;
}

/**
 * Parse a human-readable time string (e.g., "9:00 AM", "Day 1 - 2:30 PM", "14:15")
 * into bounded 24-hour clock components. Prefers explicit HH:MM or H AM/PM matches
 * so leading non-time digits (e.g. "Day 1") are never misparsed as hours.
 * Falls back to 09:00 on unparseable input.
 */
export function parseTimeOfDay(timeStr: string): { readonly hours: number; readonly minutes: number } {
  let rawHours: string | undefined;
  let rawMinutes = "0";
  let meridiem: string | undefined;

  const hhmmMatch = timeStr.match(/\b(\d{1,2}):(\d{2})\s*(AM|PM)?\b/i);
  if (hhmmMatch) {
    rawHours = hhmmMatch[1];
    rawMinutes = hhmmMatch[2];
    meridiem = hhmmMatch[3]?.toUpperCase();
  } else {
    const meridiemOnlyMatch = timeStr.match(/\b(\d{1,2})\s*(AM|PM)\b/i);
    if (meridiemOnlyMatch) {
      rawHours = meridiemOnlyMatch[1];
      meridiem = meridiemOnlyMatch[2]?.toUpperCase();
    } else {
      const bareHourMatch = timeStr.match(/^\s*(\d{1,2})\s*$/);
      if (bareHourMatch) {
        rawHours = bareHourMatch[1];
      }
    }
  }

  if (!rawHours) {
    return { hours: 9, minutes: 0 };
  }

  let hours = Number.parseInt(rawHours, 10);
  let minutes = Number.parseInt(rawMinutes, 10);

  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) {
    return { hours: 9, minutes: 0 };
  }

  if (meridiem === "PM" && hours >= 1 && hours <= 11) {
    hours += 12;
  } else if (meridiem === "AM" && hours === 12) {
    hours = 0;
  }

  hours = Math.max(0, Math.min(23, hours));
  minutes = Math.max(0, Math.min(59, minutes));

  return { hours, minutes };
}

/**
 * Format an ISO calendar date string ("YYYY-MM-DD") to a short weekday name
 * without triggering UTC-midnight negative-offset day-shift bugs.
 */
export function formatForecastWeekday(isoDate: string): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return "";
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const localDate = new Date(year, month - 1, day);
  if (Number.isNaN(localDate.getTime())) {
    return "";
  }
  return localDate.toLocaleDateString("en-US", { weekday: "short" });
}
