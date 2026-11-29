/**
 * Client-side API wrappers calling server routes via Layer-0 HTTP guard.
 * API keys are kept strictly server-side.
 */

import { z } from "zod";
import { fetchInternalJson } from "@/lib/primitives/http";
import { ItineraryResponseSchema } from "@/lib/validation";
import type { ChatHistoryTurn, ItineraryStep, TripStyle } from "@/types";

const GENERATE_CLIENT_TIMEOUT_MS = 65_000;
const CHAT_CLIENT_TIMEOUT_MS = 30_000;
const API_MAX_RESPONSE_BYTES = 256 * 1024;

const GenerateResponseEnvelopeSchema = z.object({
  success: z.boolean(),
  data: ItineraryResponseSchema.optional(),
  error: z.string().optional(),
});

const ChatResponseEnvelopeSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  error: z.string().optional(),
});

export interface ClientRequestOptions {
  readonly signal?: AbortSignal;
}

export async function generateItinerary(
  city: string,
  basecamp: string,
  style: TripStyle,
  customStyle?: string,
  options: ClientRequestOptions = {}
): Promise<ItineraryStep[]> {
  const result = await fetchInternalJson("/api/generate", {
    method: "POST",
    body: { city, basecamp, style, customStyle },
    timeoutMs: GENERATE_CLIENT_TIMEOUT_MS,
    maxBytes: API_MAX_RESPONSE_BYTES,
    signal: options.signal,
  });

  if (!result.ok) {
    if (result.kind === "aborted") {
      const abortErr = new Error("Itinerary generation cancelled");
      abortErr.name = "AbortError";
      throw abortErr;
    }
    throw new Error(result.message || "Failed to generate itinerary");
  }

  const parsed = GenerateResponseEnvelopeSchema.safeParse(result.data);
  if (!parsed.success) {
    throw new Error("Received invalid itinerary response from server");
  }

  if (!parsed.data.success || !parsed.data.data) {
    throw new Error(parsed.data.error || "Failed to generate itinerary");
  }

  return parsed.data.data;
}

export async function chatWithAI(
  city: string,
  basecamp: string,
  history: ChatHistoryTurn[],
  userMessage: string,
  itinerary?: ItineraryStep[],
  options: ClientRequestOptions = {}
): Promise<string> {
  const result = await fetchInternalJson("/api/chat", {
    method: "POST",
    body: {
      city,
      basecamp,
      message: userMessage,
      history,
      itinerary,
    },
    timeoutMs: CHAT_CLIENT_TIMEOUT_MS,
    maxBytes: API_MAX_RESPONSE_BYTES,
    signal: options.signal,
  });

  if (!result.ok) {
    if (result.kind === "aborted") {
      const abortErr = new Error("Chat request cancelled");
      abortErr.name = "AbortError";
      throw abortErr;
    }
    throw new Error(result.message || "Failed to get response");
  }

  const parsed = ChatResponseEnvelopeSchema.safeParse(result.data);
  if (!parsed.success) {
    throw new Error("Received invalid chat response from server");
  }

  if (!parsed.data.success || typeof parsed.data.message !== "string") {
    throw new Error(parsed.data.error || "Failed to get response");
  }

  return parsed.data.message;
}
