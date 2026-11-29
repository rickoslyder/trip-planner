/**
 * Location autocomplete client using Photon (Komoot) via Layer-0 HTTP guard + Zod validation.
 */

import { z } from "zod";
import { fetchExternalJson } from "@/lib/primitives/http";
import { isValidCoordinate } from "@/lib/primitives/safe-url";
import { EXTERNAL_FETCH_HOST_GROUPS } from "@/lib/state/security-policy";

const PHOTON_ALLOWED_HOSTS = EXTERNAL_FETCH_HOST_GROUPS.photon;
const PHOTON_TIMEOUT_MS = 6000;
const PHOTON_MAX_BYTES = 128 * 1024;

export const PhotonFeatureSchema = z.object({
  properties: z.object({
    name: z.string().optional(),
    city: z.string().optional(),
    state: z.string().optional(),
    country: z.string().optional(),
    street: z.string().optional(),
    housenumber: z.string().optional(),
    postcode: z.string().optional(),
    osm_value: z.string().optional(),
  }),
  geometry: z.object({
    coordinates: z.tuple([z.number(), z.number()]),
  }),
});

const PhotonResponseSchema = z.object({
  features: z.array(PhotonFeatureSchema).max(10).default([]),
});

export type PhotonFeature = z.infer<typeof PhotonFeatureSchema>;

export interface LocationSearchOptions {
  readonly type: "city" | "address";
  readonly biasLocation?: { readonly lat: number; readonly lng: number };
  readonly signal?: AbortSignal;
}

export async function searchPhotonLocations(
  query: string,
  options: LocationSearchOptions
): Promise<{ readonly ok: true; readonly features: PhotonFeature[] } | { readonly ok: false; readonly aborted: boolean }> {
  const trimmed = query.trim().slice(0, 120);
  if (trimmed.length < 2) {
    return { ok: true, features: [] };
  }

  const params = new URLSearchParams({
    q: trimmed,
    limit: "5",
  });

  if (options.biasLocation && isValidCoordinate(options.biasLocation.lat, options.biasLocation.lng)) {
    params.set("lat", String(options.biasLocation.lat));
    params.set("lon", String(options.biasLocation.lng));
  }

  if (options.type === "city") {
    params.append("osm_tag", "place:city");
    params.append("osm_tag", "place:town");
    params.append("osm_tag", "place:village");
  }

  const result = await fetchExternalJson(`https://photon.komoot.io/api/?${params.toString()}`, {
    allowedHosts: PHOTON_ALLOWED_HOSTS,
    timeoutMs: PHOTON_TIMEOUT_MS,
    maxBytes: PHOTON_MAX_BYTES,
    signal: options.signal,
  });

  if (!result.ok) {
    return { ok: false, aborted: result.kind === "aborted" };
  }

  const parsed = PhotonResponseSchema.safeParse(result.data);
  if (!parsed.success) {
    return { ok: true, features: [] };
  }

  return { ok: true, features: parsed.data.features };
}
