/**
 * Canonical security, scheme, host, and codec policy tables.
 * Single Source of Truth for runtime enforcement AND Lean 4 formal verification.
 */

export type UrlScheme =
  | "https:"
  | "http:"
  | "javascript:"
  | "data:"
  | "vbscript:"
  | "file:"
  | "blob:";

export interface UrlSchemeRule {
  readonly scheme: UrlScheme;
  readonly allowExternalLink: boolean;
  readonly allowImageSrc: boolean;
  readonly allowExternalFetch: boolean;
}

export const URL_SCHEME_POLICY: readonly UrlSchemeRule[] = [
  { scheme: "https:", allowExternalLink: true, allowImageSrc: true, allowExternalFetch: true },
  { scheme: "http:", allowExternalLink: true, allowImageSrc: false, allowExternalFetch: false },
  { scheme: "javascript:", allowExternalLink: false, allowImageSrc: false, allowExternalFetch: false },
  { scheme: "data:", allowExternalLink: false, allowImageSrc: false, allowExternalFetch: false },
  { scheme: "vbscript:", allowExternalLink: false, allowImageSrc: false, allowExternalFetch: false },
  { scheme: "file:", allowExternalLink: false, allowImageSrc: false, allowExternalFetch: false },
  { scheme: "blob:", allowExternalLink: false, allowImageSrc: false, allowExternalFetch: false },
] as const;

export const EXTERNAL_FETCH_HOST_GROUPS = {
  pexels: ["api.pexels.com"],
  openMeteoGeocoding: ["geocoding-api.open-meteo.com"],
  openMeteoForecast: ["api.open-meteo.com"],
  exchangeRate: ["api.exchangerate-api.com"],
  photon: ["photon.komoot.io"],
} as const;

export const ALLOWED_EXTERNAL_FETCH_HOSTS = [
  ...EXTERNAL_FETCH_HOST_GROUPS.pexels,
  ...EXTERNAL_FETCH_HOST_GROUPS.openMeteoGeocoding,
  ...EXTERNAL_FETCH_HOST_GROUPS.openMeteoForecast,
  ...EXTERNAL_FETCH_HOST_GROUPS.exchangeRate,
  ...EXTERNAL_FETCH_HOST_GROUPS.photon,
] as const;

export type AllowedExternalFetchHost = (typeof ALLOWED_EXTERNAL_FETCH_HOSTS)[number];

export const ALLOWED_IMAGE_HOSTS = ["images.pexels.com"] as const;

export const ALLOWED_DEEPLINK_HOSTS = [
  "m.uber.com",
  "lyft.com",
  "www.google.com",
  "maps.apple.com",
  "waze.com",
  "calendar.google.com",
] as const;

export const TRIP_STYLES = ["culture", "food", "nature", "custom"] as const;
export type CanonicalTripStyle = (typeof TRIP_STYLES)[number];

export const DOMAIN_BOUNDS = {
  minStops: 1,
  maxStops: 12,
  targetStops: 4,
  maxSavedTrips: 10,
  maxCityLength: 120,
  maxBasecampLength: 200,
  maxCustomStyleLength: 500,
  maxChatMessageLength: 2000,
  maxChatHistoryTurns: 30,
  maxChecklistItems: 50,
  maxChecklistTextLength: 200,
  maxNotesLength: 1000,
  maxApiBodyBytes: 65536,
  maxShareDecodedBytes: 16384,
  maxShareEncodedChars: 24576,
  maxUrlLength: 2048,
  minLatitude: -90,
  maxLatitude: 90,
  minLongitude: -180,
  maxLongitude: 180,
} as const;

export type ShareCodecVersionTag = "v1";

export interface ShareCodecSpec {
  readonly tag: ShareCodecVersionTag;
  readonly supported: boolean;
  readonly maxEncodedChars: number;
  readonly maxDecodedBytes: number;
  readonly maxStops: number;
  readonly maxChecklistItems: number;
}

export const SHARE_CODEC_VERSIONS: readonly ShareCodecSpec[] = [
  {
    tag: "v1",
    supported: true,
    maxEncodedChars: DOMAIN_BOUNDS.maxShareEncodedChars,
    maxDecodedBytes: DOMAIN_BOUNDS.maxShareDecodedBytes,
    maxStops: DOMAIN_BOUNDS.maxStops,
    maxChecklistItems: DOMAIN_BOUNDS.maxChecklistItems,
  },
] as const;

export interface StorageSchemaSpec {
  readonly version: number;
  readonly supported: boolean;
  readonly maxSavedTrips: number;
  readonly maxRawBytes: number;
}

export const STORAGE_SCHEMA_VERSIONS: readonly StorageSchemaSpec[] = [
  {
    version: 1,
    supported: true,
    maxSavedTrips: DOMAIN_BOUNDS.maxSavedTrips,
    maxRawBytes: 524288,
  },
] as const;

export function isAllowedExternalFetchHost(host: string): boolean {
  const normalized = host.toLowerCase();
  return ALLOWED_EXTERNAL_FETCH_HOSTS.some((allowed) => allowed === normalized);
}

export function lookupSchemeRule(scheme: string): UrlSchemeRule | undefined {
  const normalized = scheme.toLowerCase();
  return URL_SCHEME_POLICY.find((rule) => rule.scheme === normalized);
}

export function isSchemeAllowedFor(
  scheme: string,
  context: "external_link" | "image_src" | "external_fetch"
): boolean {
  const rule = lookupSchemeRule(scheme);
  if (!rule) return false;
  switch (context) {
    case "external_link":
      return rule.allowExternalLink;
    case "image_src":
      return rule.allowImageSrc;
    case "external_fetch":
      return rule.allowExternalFetch;
  }
}

export function lookupShareCodecSpec(tag: string): ShareCodecSpec | undefined {
  return SHARE_CODEC_VERSIONS.find((spec) => spec.tag === tag);
}
