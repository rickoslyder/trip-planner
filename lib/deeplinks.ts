/**
 * Deep link utilities for transport and navigation apps.
 * All returned URLs pass through Layer-0 strict URL sanitization and host pinning.
 */

import { isValidCoordinate, sanitizeExternalUrl } from "@/lib/primitives/safe-url";
import { ALLOWED_DEEPLINK_HOSTS } from "@/lib/state/security-policy";

export interface DeepLinkParams {
  address: string;
  lat?: number;
  lng?: number;
  name?: string;
}

const MAX_ADDRESS_LEN = 300;
const FALLBACK_MAPS_URL = "https://www.google.com/maps";

function sanitizeAddress(address: string): string {
  return address
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .trim()
    .slice(0, MAX_ADDRESS_LEN);
}

function finalizeDeeplink(rawUrl: string): string {
  return (
    sanitizeExternalUrl(rawUrl, {
      allowedHosts: ALLOWED_DEEPLINK_HOSTS,
      allowHttp: false,
      context: "external_link",
    }) ?? FALLBACK_MAPS_URL
  );
}

/**
 * Generate Uber universal deep link.
 */
export function getUberLink(params: DeepLinkParams): string {
  const address = sanitizeAddress(params.address);
  const queryParams = new URLSearchParams({
    action: "setPickup",
    "pickup[latitude]": "my_location",
    "pickup[longitude]": "my_location",
    "pickup[nickname]": "Current Location",
  });

  if (isValidCoordinate(params.lat, params.lng)) {
    queryParams.set("dropoff[latitude]", String(params.lat));
    queryParams.set("dropoff[longitude]", String(params.lng));
  }
  queryParams.set("dropoff[formatted_address]", address);

  return finalizeDeeplink(`https://m.uber.com/ul/?${queryParams.toString()}`);
}

/**
 * Generate Lyft deep link.
 */
export function getLyftLink(params: DeepLinkParams): string {
  const queryParams = new URLSearchParams({ id: "lyft" });

  if (isValidCoordinate(params.lat, params.lng)) {
    queryParams.set("destination[latitude]", String(params.lat));
    queryParams.set("destination[longitude]", String(params.lng));
  }

  return finalizeDeeplink(`https://lyft.com/ride?${queryParams.toString()}`);
}

/**
 * Generate Google Maps directions link.
 */
export function getGoogleMapsLink(params: DeepLinkParams): string {
  const address = sanitizeAddress(params.address);
  const queryParams = new URLSearchParams({
    api: "1",
    travelmode: "driving",
  });

  if (isValidCoordinate(params.lat, params.lng)) {
    queryParams.set("destination", `${params.lat},${params.lng}`);
  } else {
    queryParams.set("destination", address);
  }

  return finalizeDeeplink(`https://www.google.com/maps/dir/?${queryParams.toString()}`);
}

/**
 * Generate Google Maps place search link (e.g. Base Camp dock).
 */
export function getGoogleMapsSearchLink(query: string): string {
  const sanitized = sanitizeAddress(query);
  const queryParams = new URLSearchParams({
    api: "1",
    query: sanitized,
  });
  return finalizeDeeplink(`https://www.google.com/maps/search/?${queryParams.toString()}`);
}

/**
 * Generate Apple Maps directions link.
 */
export function getAppleMapsLink(params: DeepLinkParams): string {
  const address = sanitizeAddress(params.address);
  const queryParams = new URLSearchParams({ dirflg: "d" });

  if (isValidCoordinate(params.lat, params.lng)) {
    queryParams.set("daddr", `${params.lat},${params.lng}`);
  } else {
    queryParams.set("daddr", address);
  }

  return finalizeDeeplink(`https://maps.apple.com/?${queryParams.toString()}`);
}

/**
 * Generate Waze navigation link.
 */
export function getWazeLink(params: DeepLinkParams): string {
  const address = sanitizeAddress(params.address);
  const queryParams = new URLSearchParams({ navigate: "yes" });

  if (isValidCoordinate(params.lat, params.lng)) {
    queryParams.set("ll", `${params.lat},${params.lng}`);
  } else {
    queryParams.set("q", address);
  }

  return finalizeDeeplink(`https://waze.com/ul?${queryParams.toString()}`);
}

/**
 * Detect if user is on iOS.
 */
export function isIOS(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent);
}

/**
 * Get best maps link based on platform.
 */
export function getSmartMapsLink(params: DeepLinkParams): string {
  return isIOS() ? getAppleMapsLink(params) : getGoogleMapsLink(params);
}
