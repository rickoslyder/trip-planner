/**
 * Two-stage grounded itinerary generation pipeline runner.
 * Explicitly driven by the canonical state machine in `lib/state/generation-pipeline.ts`.
 */

import { GoogleGenAI } from "@google/genai";
import { fetchImagesForItinerary } from "@/lib/pexels";
import { extractBalancedJsonArray, safeJsonParse } from "@/lib/primitives/safe-json";
import {
  classifyUpstreamException,
  runWithStageBudget,
} from "@/lib/server/api-boundary";
import {
  assertPipelineTransition,
  STAGE_BUDGET_MS,
  type PipelineErrorCode,
  type PipelineState,
} from "@/lib/state/generation-pipeline";
import { GenerateRequestSchema, parseItineraryResponse } from "@/lib/validation";
import type { ItineraryStep } from "@/types";

export const GROUNDING_MODEL = "gemini-2.5-flash";
export const JSON_MODEL = "gemini-2.5-flash-lite";

export interface GroundingSummary {
  readonly chunks: number;
  readonly supports: number;
  readonly hasWidget: boolean;
}

export interface GenerationDeps {
  readonly apiKey?: string;
  readonly stage1Research: (
    prompt: string,
    signal: AbortSignal
  ) => Promise<{ readonly text: string; readonly grounding?: GroundingSummary }>;
  readonly stage2Structure: (prompt: string, signal: AbortSignal) => Promise<string>;
  readonly fetchImages: (
    steps: readonly { readonly image_keyword: string }[],
    signal: AbortSignal
  ) => Promise<(string | null)[]>;
  readonly stageBudgets?: {
    readonly stage1Ms?: number;
    readonly stage2Ms?: number;
    readonly enrichingMs?: number;
  };
}

export type GenerationPipelineResult =
  | {
      readonly ok: true;
      readonly state: "completed";
      readonly data: ItineraryStep[];
      readonly trace: readonly PipelineState[];
      readonly degradedEnrichment: boolean;
    }
  | {
      readonly ok: false;
      readonly state: "failed" | "cancelled";
      readonly errorCode: PipelineErrorCode;
      readonly safeMessage?: string;
      readonly trace: readonly PipelineState[];
    };

/**
 * Safely extract grounding metadata summary without `any` casts.
 */
export function extractGroundingSummary(response: unknown): GroundingSummary | undefined {
  if (!response || typeof response !== "object") return undefined;
  const candidates = Reflect.get(response, "candidates");
  if (!Array.isArray(candidates) || candidates.length === 0) return undefined;
  const firstCandidate: unknown = candidates[0];
  if (!firstCandidate || typeof firstCandidate !== "object") return undefined;

  const gm: unknown = Reflect.get(firstCandidate, "groundingMetadata");
  if (!gm || typeof gm !== "object") return undefined;

  const chunks = Reflect.get(gm, "groundingChunks");
  const supports = Reflect.get(gm, "groundingSupports");
  const widgetToken = Reflect.get(gm, "googleMapsWidgetContextToken");

  return {
    chunks: Array.isArray(chunks) ? chunks.length : 0,
    supports: Array.isArray(supports) ? supports.length : 0,
    hasWidget: Boolean(widgetToken),
  };
}

export function createDefaultGenerationDeps(apiKey: string | undefined): GenerationDeps {
  const ai = apiKey ? new GoogleGenAI({ apiKey }) : null;

  return {
    apiKey,
    async stage1Research(prompt) {
      if (!ai) {
        throw new Error("Missing API key");
      }
      const response = await ai.models.generateContent({
        model: GROUNDING_MODEL,
        contents: prompt,
        config: {
          tools: [{ googleMaps: {} }],
        },
      });
      return {
        text: response.text ?? "",
        grounding: extractGroundingSummary(response),
      };
    },
    async stage2Structure(prompt) {
      if (!ai) {
        throw new Error("Missing API key");
      }
      const response = await ai.models.generateContent({
        model: JSON_MODEL,
        contents: prompt,
        config: {
          responseMimeType: "application/json",
        },
      });
      return response.text ?? "";
    },
    async fetchImages(steps, signal) {
      return fetchImagesForItinerary(steps, { signal });
    },
  };
}

function buildGroundingPrompt(city: string, basecamp: string, styleDescription: string): string {
  return `
Create a 1-day itinerary for a trip to ${city}, focusing on ${styleDescription}, starting from "${basecamp}".

Recommend exactly 4 real places to visit. For each place, provide:
- The exact name of the place
- A 2-3 sentence description
- The full street address
- Approximate coordinates (latitude, longitude)
- 2-3 nearby points of interest
- Estimated travel time from the previous stop

Use accurate, real information from Google Maps. Only recommend places that actually exist.
  `.trim();
}

function buildJsonPrompt(groundedText: string): string {
  return `
Convert the following trip itinerary into a JSON array.

Input itinerary:
${groundedText}

Output format - Return ONLY a valid JSON array with exactly 4 objects:
[
  {
    "id": 1,
    "time": "9:00 AM",
    "title": "Place Name",
    "description": "2-3 sentence description",
    "image_keyword": "search term for photo (e.g., 'tokyo temple', 'paris cafe')",
    "address": "Full street address",
    "coordinates": { "lat": number, "lng": number },
    "stops": ["nearby point 1", "nearby point 2"],
    "color": "blue",
    "travelTimeFromPrevious": "15 min walk"
  }
]

Rules:
- id: sequential 1-4
- time: spread throughout day starting 9:00 AM
- color: use different colors (blue, orange, purple, red, green, indigo)
- travelTimeFromPrevious: omit for first stop, include for others
- image_keyword: descriptive search term including location context
- Never use null values
  `.trim();
}

function parseStage2Json(responseText: string): unknown | null {
  const cleanJson = responseText
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();

  if (!cleanJson) return null;

  const direct = safeJsonParse(cleanJson, 256 * 1024);
  if (direct.ok) {
    return direct.value;
  }

  const extracted = extractBalancedJsonArray(cleanJson);
  if (!extracted) return null;

  const extractedParsed = safeJsonParse(extracted, 256 * 1024);
  return extractedParsed.ok ? extractedParsed.value : null;
}

/**
 * Execute the full two-stage itinerary generation pipeline under explicit state-machine control.
 */
export async function runGenerationPipeline(
  rawBody: unknown,
  deps: GenerationDeps,
  signal?: AbortSignal
): Promise<GenerationPipelineResult> {
  let state: PipelineState = "idle";
  const trace: PipelineState[] = [state];

  const advance = (event: Parameters<typeof assertPipelineTransition>[1]) => {
    state = assertPipelineTransition(state, event);
    trace.push(state);
  };

  advance("start");

  if (signal?.aborted) {
    advance("abort");
    return { ok: false, state: "cancelled", errorCode: "aborted", trace };
  }

  // Validate input schema
  const validatedInput = GenerateRequestSchema.safeParse(rawBody);
  if (!validatedInput.success) {
    advance("validation_failed");
    const firstIssue = validatedInput.error.issues[0];
    const isCustomMissing = firstIssue?.path.includes("customStyle");
    return {
      ok: false,
      state: "failed",
      errorCode: "validation_error",
      safeMessage: isCustomMissing
        ? "Custom style description is required"
        : "Missing or invalid required fields",
      trace,
    };
  }

  if (!deps.apiKey) {
    advance("validation_failed");
    return {
      ok: false,
      state: "failed",
      errorCode: "missing_api_key",
      trace,
    };
  }

  advance("validation_ok");

  const { city, basecamp, style, customStyle } = validatedInput.data;
  const styleDescription = style === "custom" && customStyle ? customStyle : style;
  const stage1Budget = deps.stageBudgets?.stage1Ms ?? STAGE_BUDGET_MS.researching_stage1;
  const stage2Budget = deps.stageBudgets?.stage2Ms ?? STAGE_BUDGET_MS.structuring_stage2;
  const enrichBudget = deps.stageBudgets?.enrichingMs ?? STAGE_BUDGET_MS.enriching;

  // STAGE 1: Grounded place recommendations
  let groundedText: string;
  try {
    const stage1Result = await runWithStageBudget(
      "researching_stage1",
      stage1Budget,
      signal,
      (stageSignal) =>
        deps.stage1Research(buildGroundingPrompt(city, basecamp, styleDescription), stageSignal)
    );
    groundedText = stage1Result.text.trim();
  } catch (error) {
    const errorCode = classifyUpstreamException(error);
    if (errorCode === "aborted") {
      advance("abort");
      return { ok: false, state: "cancelled", errorCode, trace };
    }
    advance("stage1_failed");
    return { ok: false, state: "failed", errorCode, trace };
  }

  if (!groundedText) {
    advance("stage1_empty");
    return { ok: false, state: "failed", errorCode: "upstream_empty", trace };
  }

  advance("stage1_ok");

  // STAGE 2: Convert grounded text to structured JSON
  let stage2Text: string;
  try {
    stage2Text = await runWithStageBudget(
      "structuring_stage2",
      stage2Budget,
      signal,
      (stageSignal) => deps.stage2Structure(buildJsonPrompt(groundedText), stageSignal)
    );
  } catch (error) {
    const errorCode = classifyUpstreamException(error);
    if (errorCode === "aborted") {
      advance("abort");
      return { ok: false, state: "cancelled", errorCode, trace };
    }
    advance("stage2_failed");
    return { ok: false, state: "failed", errorCode, trace };
  }

  const parsedRaw = parseStage2Json(stage2Text);
  if (parsedRaw === null) {
    advance("stage2_failed");
    return { ok: false, state: "failed", errorCode: "parse_error", trace };
  }

  let validatedSteps: ItineraryStep[];
  try {
    validatedSteps = parseItineraryResponse(parsedRaw);
  } catch {
    advance("stage2_failed");
    return { ok: false, state: "failed", errorCode: "parse_error", trace };
  }

  advance("stage2_ok");

  // STAGE 3: Enrich with Pexels images (degrades gracefully on timeout/errors)
  if (signal?.aborted) {
    advance("abort");
    return { ok: false, state: "cancelled", errorCode: "aborted", trace };
  }

  let imageUrls: (string | null)[] = new Array(validatedSteps.length).fill(null);
  let degradedEnrichment = false;

  try {
    imageUrls = await runWithStageBudget("enriching", enrichBudget, signal, (stageSignal) =>
      deps.fetchImages(validatedSteps, stageSignal)
    );
    degradedEnrichment = imageUrls.some((url) => url === null);
  } catch (error) {
    const code = classifyUpstreamException(error);
    if (code === "aborted") {
      advance("abort");
      return { ok: false, state: "cancelled", errorCode: "aborted", trace };
    }
    degradedEnrichment = true;
  }

  const enrichedSteps: ItineraryStep[] = validatedSteps.map((step, index) => ({
    ...step,
    imageUrl: imageUrls[index] ?? step.imageUrl,
  }));

  advance(degradedEnrichment ? "enrichment_degraded" : "enrichment_ok");

  return {
    ok: true,
    state: "completed",
    data: enrichedSteps,
    trace,
    degradedEnrichment,
  };
}
