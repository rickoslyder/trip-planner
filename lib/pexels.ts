/**
 * Server-side Pexels photo search & bounded itinerary enrichment.
 * Routes all external HTTP calls through Layer-0 fetchExternalJson + Zod validation + image URL sanitization.
 */

import { z } from "zod";
import { fetchExternalJson } from "@/lib/primitives/http";
import { sanitizeImageUrl } from "@/lib/primitives/safe-url";
import { EXTERNAL_FETCH_HOST_GROUPS } from "@/lib/state/security-policy";

const PEXELS_ALLOWED_HOSTS = EXTERNAL_FETCH_HOST_GROUPS.pexels;
const PEXELS_TIMEOUT_MS = 6000;
const PEXELS_MAX_BYTES = 128 * 1024;
const PEXELS_CONCURRENCY = 4;

const PexelsResponseSchema = z.object({
  photos: z
    .array(
      z.object({
        src: z.object({
          landscape: z.string(),
        }),
      })
    )
    .default([]),
});

export interface PexelsFetchOptions {
  readonly signal?: AbortSignal;
  readonly apiKey?: string;
}

export async function searchPexelsImage(
  query: string,
  options: PexelsFetchOptions = {}
): Promise<string | null> {
  const apiKey = options.apiKey ?? process.env.PEXELS_API_KEY;
  if (!apiKey) {
    return null;
  }

  const normalizedQuery = query.trim().slice(0, 120);
  if (!normalizedQuery) {
    return null;
  }

  const url = `https://api.pexels.com/v1/search?query=${encodeURIComponent(normalizedQuery)}&per_page=1&orientation=landscape`;
  const result = await fetchExternalJson(url, {
    allowedHosts: PEXELS_ALLOWED_HOSTS,
    timeoutMs: PEXELS_TIMEOUT_MS,
    maxBytes: PEXELS_MAX_BYTES,
    headers: { Authorization: apiKey },
    signal: options.signal,
  });

  if (!result.ok) {
    return null;
  }

  const parsed = PexelsResponseSchema.safeParse(result.data);
  if (!parsed.success || parsed.data.photos.length === 0) {
    return null;
  }

  const candidateUrl = parsed.data.photos[0].src.landscape;
  return sanitizeImageUrl(candidateUrl) ?? null;
}

/**
 * Fetch images for multiple itinerary steps with bounded concurrency.
 * Never throws; failed lookups gracefully degrade to null.
 */
export async function fetchImagesForItinerary(
  steps: readonly { readonly image_keyword: string }[],
  options: PexelsFetchOptions = {}
): Promise<(string | null)[]> {
  if (steps.length === 0) return [];

  const results: (string | null)[] = new Array(steps.length).fill(null);
  let nextIndex = 0;

  const worker = async () => {
    while (nextIndex < steps.length) {
      if (options.signal?.aborted) {
        return;
      }
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await searchPexelsImage(steps[current].image_keyword, options);
    }
  };

  const workerCount = Math.min(PEXELS_CONCURRENCY, steps.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}
