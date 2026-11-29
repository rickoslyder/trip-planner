/**
 * Hardened server-side travel concierge chat runner.
 * Preserves itinerary context across all turns via `systemInstruction`,
 * enforces strict Zod validation & bounds, and maps errors cleanly.
 */

import { GoogleGenAI, type Content } from "@google/genai";
import { classifyUpstreamException, runWithStageBudget } from "@/lib/server/api-boundary";
import type { PipelineErrorCode } from "@/lib/state/generation-pipeline";
import { ChatRequestSchema } from "@/lib/validation";
import type { ChatHistoryTurn, ItineraryStep } from "@/types";

export const CHAT_MODEL_ID = "gemini-3-flash-preview";
export const CHAT_TIMEOUT_MS = 25_000;

export interface ChatDeps {
  readonly apiKey?: string;
  readonly sendMessage: (params: {
    readonly systemInstruction: string;
    readonly history: readonly ChatHistoryTurn[];
    readonly message: string;
    readonly signal: AbortSignal;
  }) => Promise<string>;
  readonly timeoutMs?: number;
}

export type ChatPipelineResult =
  | { readonly ok: true; readonly message: string }
  | {
      readonly ok: false;
      readonly errorCode: PipelineErrorCode;
      readonly safeMessage?: string;
    };

export function buildTripSystemInstruction(
  city: string,
  basecamp: string,
  itinerary?: readonly ItineraryStep[]
): string {
  const baseLocation = basecamp ? ` and staying at "${basecamp}"` : "";
  let context = `You are a helpful travel assistant. The user is planning a trip to ${city}${baseLocation}.`;

  if (itinerary && itinerary.length > 0) {
    context += `\n\nTheir current itinerary has ${itinerary.length} stops:\n`;
    itinerary.forEach((stop, index) => {
      context += `\nStop ${index + 1}: ${stop.title} at ${stop.time}`;
      context += `\n  - ${stop.description}`;
      context += `\n  - Address: ${stop.address}`;
      if (stop.stops && stop.stops.length > 0) {
        context += `\n  - Nearby: ${stop.stops.join(", ")}`;
      }
    });
    context += "\n\nYou can reference these stops when answering questions.";
  }

  return context;
}

export function createDefaultChatDeps(apiKey: string | undefined): ChatDeps {
  const ai = apiKey ? new GoogleGenAI({ apiKey }) : null;

  return {
    apiKey,
    async sendMessage({ systemInstruction, history, message, signal }) {
      if (!ai) {
        throw new Error("Missing API key");
      }

      const contentHistory: Content[] = history.map((turn) => ({
        role: turn.role,
        parts: turn.parts.map((part) => ({ text: part.text })),
      }));

      const chat = ai.chats.create({
        model: CHAT_MODEL_ID,
        history: contentHistory,
        config: {
          systemInstruction,
          tools: [{ googleSearch: {} }],
          abortSignal: signal,
        },
      });

      const response = await chat.sendMessage({ message });
      return response.text ?? "";
    },
  };
}

export async function runChatPipeline(
  rawBody: unknown,
  deps: ChatDeps,
  signal?: AbortSignal
): Promise<ChatPipelineResult> {
  if (signal?.aborted) {
    return { ok: false, errorCode: "aborted" };
  }

  const validated = ChatRequestSchema.safeParse(rawBody);
  if (!validated.success) {
    return {
      ok: false,
      errorCode: "validation_error",
      safeMessage: "Missing or invalid required fields",
    };
  }

  if (!deps.apiKey) {
    return { ok: false, errorCode: "missing_api_key" };
  }

  const { city, basecamp, message, history, itinerary } = validated.data;
  const systemInstruction = buildTripSystemInstruction(city, basecamp, itinerary);

  try {
    const reply = await runWithStageBudget(
      "chat",
      deps.timeoutMs ?? CHAT_TIMEOUT_MS,
      signal,
      (stageSignal) =>
        deps.sendMessage({
          systemInstruction,
          history,
          message,
          signal: stageSignal,
        })
    );

    const trimmed = reply.trim();
    if (!trimmed) {
      return { ok: false, errorCode: "upstream_empty" };
    }

    return { ok: true, message: trimmed };
  } catch (error) {
    return { ok: false, errorCode: classifyUpstreamException(error) };
  }
}
