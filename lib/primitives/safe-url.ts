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

  if (!parsed.hostname) {
    return null;
  }

  if (options.allowedHosts && options.allowedHosts.length > 0) {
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
