/**
 * Layer-0 pure URL, scheme, image, phone, color, and coordinate sanitizers.
 * Enforces canonical policy tables from lib/state/security-policy.ts.
 */

import {
  ALLOWED_IMAGE_HOSTS,
  DOMAIN_BOUNDS,
  isSchemeAllowedFor,
} from "@/lib/state/security-policy";

export const DEFAULT_FALLBACK_IMAGE_URL =
  "https://images.pexels.com/photos/1271619/pexels-photo-1271619.jpeg?auto=compress&cs=tinysrgb&w=800&h=400&fit=crop";

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const CSS_HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const TEL_ALLOWED_PATTERN = /^[0-9+*#-]{2,20}$/;

export interface SanitizeUrlOptions {
  readonly allowedHosts?: readonly string[];
  readonly allowHttp?: boolean;
  readonly context?: "external_link" | "image_src" | "external_fetch";
}

/**
 * Strictly validate and normalize an external URL.
 * Rejects control characters, credentialed URLs, oversized URLs,
 * dangerous schemes (javascript:, data:, vbscript:, file:, blob:),
 * and hosts outside an optional allowlist.
 */
export function sanitizeExternalUrl(
  rawUrl: string | undefined | null,
  options: SanitizeUrlOptions = {}
): string | null {
  if (typeof rawUrl !== "string") return null;

  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > DOMAIN_BOUNDS.maxUrlLength) {
    return null;
  }

  if (CONTROL_CHAR_PATTERN.test(trimmed)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const context = options.context ?? "external_link";
  const scheme = parsed.protocol.toLowerCase();

  if (!isSchemeAllowedFor(scheme, context)) {
    return null;
  }

  if (scheme === "http:" && options.allowHttp !== true) {
    return null;
  }

  // Reject credentialed URLs (https://user:pass@host)
  if (parsed.username !== "" || parsed.password !== "") {
    return null;
  }

  // Reject non-default ports (WHATWG URL normalizes :443 for https: and :80 for http: to "")
  if (scheme === "https:" && parsed.port !== "" && parsed.port !== "443") {
    return null;
  }
  if (
    scheme === "http:" &&
    (context !== "external_link" || options.allowedHosts !== undefined) &&
    parsed.port !== "" &&
    parsed.port !== "80"
  ) {
    return null;
  }

  if (!parsed.hostname) {
    return null;
  }

  if (options.allowedHosts !== undefined) {
    const normalizedHost = parsed.hostname.toLowerCase();
    const allowed = options.allowedHosts.some((host) => host.toLowerCase() === normalizedHost);
    if (!allowed) {
      return null;
    }
  }

  return parsed.toString();
}

/**
 * Validate an image URL against strict HTTPS + approved image hosts.
 */
export function sanitizeImageUrl(rawUrl: string | undefined | null): string | undefined {
  const sanitized = sanitizeExternalUrl(rawUrl, {
    allowedHosts: ALLOWED_IMAGE_HOSTS,
    allowHttp: false,
    context: "image_src",
  });
  return sanitized ?? undefined;
}

/**
 * Validate and build a safe `tel:` href for emergency dialers.
 */
export function sanitizeTelHref(phoneNumber: string | undefined | null): string | null {
  if (typeof phoneNumber !== "string") return null;
  const compact = phoneNumber.replace(/[\s()]/g, "");
  if (!TEL_ALLOWED_PATTERN.test(compact)) {
    return null;
  }
  return `tel:${compact}`;
}

/**
 * Validate a strict CSS hex color (#RGB or #RRGGBB).
 */
export function sanitizeCssHexColor(color: string | undefined | null): string | null {
  if (typeof color !== "string") return null;
  const trimmed = color.trim();
  return CSS_HEX_COLOR_PATTERN.test(trimmed) ? trimmed : null;
}

const NAMED_BADGE_COLORS: Record<string, string> = {
  blue: "bg-blue-600",
  orange: "bg-orange-500",
  purple: "bg-purple-600",
  red: "bg-red-600",
  green: "bg-green-600",
  yellow: "bg-yellow-500",
  pink: "bg-pink-500",
  indigo: "bg-indigo-600",
  teal: "bg-teal-600",
  cyan: "bg-cyan-600",
  emerald: "bg-emerald-600",
  amber: "bg-amber-500",
};

/**
 * Resolve an itinerary stop color to either a sanitized CSS `#hex` background or
 * an allowlisted Tailwind background class, safely ignoring `Object.prototype` keys.
 */
export function resolveBadgeColor(
  color: string | undefined | null
): { readonly className?: string; readonly hexColor?: string } {
  const safeHex = sanitizeCssHexColor(color);
  if (safeHex) {
    return { hexColor: safeHex };
  }
  const normalized = typeof color === "string" ? color.trim().toLowerCase() : "";
  const namedClass = Object.hasOwn(NAMED_BADGE_COLORS, normalized)
    ? NAMED_BADGE_COLORS[normalized]
    : undefined;
  return { className: namedClass ?? "bg-blue-600" };
}

/**
 * Validate finite WGS-84 geographic coordinates.
 * Correctly accepts 0 latitude (equator) and 0 longitude (prime meridian).
 */
export function isValidCoordinate(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= DOMAIN_BOUNDS.minLatitude &&
    lat <= DOMAIN_BOUNDS.maxLatitude &&
    lng >= DOMAIN_BOUNDS.minLongitude &&
    lng <= DOMAIN_BOUNDS.maxLongitude
  );
}
