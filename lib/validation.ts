/**
 * Canonical Zod validation schemas for API boundaries, LLM structured outputs,
 * localStorage persistence, and shared-link payloads.
 */

import { z } from "zod";
import { sanitizeImageUrl } from "@/lib/primitives/safe-url";
import { DOMAIN_BOUNDS, TRIP_STYLES } from "@/lib/state/security-policy";
import type { ChatHistoryTurn } from "@/types";

export const MAX_CHAT_HISTORY_ENTRY_CHARS = DOMAIN_BOUNDS.maxChatMessageLength * 2;

/**
 * Truncate text to at most `maxChars` UTF-16 code units without splitting a surrogate pair.
 */
export function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 0) return "";
  let end = maxChars;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

/**
 * Bound chat history to `DOMAIN_BOUNDS.maxChatHistoryTurns` newest turns,
 * truncating every part to `MAX_CHAT_HISTORY_ENTRY_CHARS` (4,000 chars) and
 * guaranteeing the resulting window starts on a `"user"` turn.
 */
export function boundChatHistory(history: readonly ChatHistoryTurn[]): ChatHistoryTurn[] {
  const sanitized: ChatHistoryTurn[] = [];
  for (const turn of history) {
    if (turn.role !== "user" && turn.role !== "model") continue;
    const boundedParts = turn.parts
      .slice(0, 4)
      .map((part) => ({ text: truncateText(part.text, MAX_CHAT_HISTORY_ENTRY_CHARS) }))
      .filter((part) => part.text.length > 0);
    if (boundedParts.length === 0) continue;
    sanitized.push({ role: turn.role, parts: boundedParts });
  }

  let windowed = sanitized.slice(-DOMAIN_BOUNDS.maxChatHistoryTurns);
  while (windowed.length > 0 && windowed[0].role !== "user") {
    windowed = windowed.slice(1);
  }
  return windowed;
}

/**
 * Append a user/model exchange to chat history while preserving schema turn & char bounds.
 */
export function appendBoundedChatExchange(
  prev: readonly ChatHistoryTurn[],
  userMsg: string,
  modelReply: string
): ChatHistoryTurn[] {
  const next: ChatHistoryTurn[] = [...prev];
  const boundedUser = truncateText(userMsg.trim(), MAX_CHAT_HISTORY_ENTRY_CHARS);
  const boundedModel = truncateText(modelReply.trim(), MAX_CHAT_HISTORY_ENTRY_CHARS);

  if (boundedUser.length > 0) {
    next.push({ role: "user", parts: [{ text: boundedUser }] });
  }
  if (boundedModel.length > 0) {
    next.push({ role: "model", parts: [{ text: boundedModel }] });
  }
  return boundChatHistory(next);
}

// Helper to convert null to undefined for optional fields returned by LLMs
const nullToUndefined = <T>(schema: z.ZodType<T>) =>
  z.union([schema, z.null()]).transform((val) => (val === null ? undefined : val));

export const TripStyleSchema = z.enum(TRIP_STYLES);

export const CoordinateSchema = z.object({
  lat: z
    .number()
    .finite()
    .min(DOMAIN_BOUNDS.minLatitude, "Latitude out of bounds")
    .max(DOMAIN_BOUNDS.maxLatitude, "Latitude out of bounds"),
  lng: z
    .number()
    .finite()
    .min(DOMAIN_BOUNDS.minLongitude, "Longitude out of bounds")
    .max(DOMAIN_BOUNDS.maxLongitude, "Longitude out of bounds"),
});

export const ItineraryStepSchema = z.object({
  id: z.number().finite().int().min(1).max(1000),
  time: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(2000),
  image_keyword: z.string().trim().min(1).max(200),
  address: z.string().trim().min(1).max(300),
  coordinates: nullToUndefined(CoordinateSchema).optional(),
  stops: z
    .array(z.string().trim().min(1).max(200))
    .max(12)
    .nullable()
    .default([])
    .transform((val) => val ?? []),
  color: z
    .string()
    .trim()
    .max(32)
    .nullable()
    .default("blue")
    .transform((val) => (val && val.length > 0 ? val : "blue")),
  imageUrl: z
    .string()
    .nullable()
    .optional()
    .transform((val) => sanitizeImageUrl(val)),
  notes: z
    .string()
    .max(DOMAIN_BOUNDS.maxNotesLength)
    .nullable()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),
  travelTimeFromPrevious: z
    .string()
    .trim()
    .max(120)
    .nullable()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),
});

export const ItineraryResponseSchema = z
  .array(ItineraryStepSchema)
  .min(DOMAIN_BOUNDS.minStops, "Itinerary must contain at least one stop")
  .max(DOMAIN_BOUNDS.maxStops, `Itinerary cannot exceed ${DOMAIN_BOUNDS.maxStops} stops`);

export const ChecklistItemSchema = z.object({
  id: z.number().finite().int().min(1).max(1_000_000),
  text: z.string().trim().min(1).max(DOMAIN_BOUNDS.maxChecklistTextLength),
  done: z.boolean(),
});

export const ChecklistSchema = z
  .array(ChecklistItemSchema)
  .max(DOMAIN_BOUNDS.maxChecklistItems);

export const GenerateRequestSchema = z
  .object({
    city: z.string().trim().min(1, "City is required").max(DOMAIN_BOUNDS.maxCityLength),
    basecamp: z
      .string()
      .trim()
      .min(1, "Basecamp is required")
      .max(DOMAIN_BOUNDS.maxBasecampLength),
    style: TripStyleSchema,
    customStyle: z.string().trim().max(DOMAIN_BOUNDS.maxCustomStyleLength).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.style === "custom" && (!val.customStyle || val.customStyle.trim().length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["customStyle"],
        message: "Custom style description is required",
      });
    }
  });

export const ChatHistoryTurnSchema = z.object({
  role: z.enum(["user", "model"]),
  parts: z
    .array(
      z.object({
        text: z.string().min(1).max(DOMAIN_BOUNDS.maxChatMessageLength * 2),
      })
    )
    .min(1)
    .max(4),
});

export const ChatRequestSchema = z.object({
  city: z.string().trim().min(1, "City is required").max(DOMAIN_BOUNDS.maxCityLength),
  basecamp: z
    .string()
    .trim()
    .max(DOMAIN_BOUNDS.maxBasecampLength)
    .default(""),
  message: z
    .string()
    .trim()
    .min(1, "Message is required")
    .max(DOMAIN_BOUNDS.maxChatMessageLength),
  history: z
    .array(ChatHistoryTurnSchema)
    .max(DOMAIN_BOUNDS.maxChatHistoryTurns)
    .default([]),
  itinerary: z.array(ItineraryStepSchema).max(DOMAIN_BOUNDS.maxStops).optional(),
});

export const SavedTripSchema = z.object({
  id: z.string().trim().min(1).max(128),
  city: z.string().trim().min(1).max(DOMAIN_BOUNDS.maxCityLength),
  basecamp: z.string().trim().min(1).max(DOMAIN_BOUNDS.maxBasecampLength),
  style: TripStyleSchema,
  itinerary: ItineraryResponseSchema,
  checklist: ChecklistSchema.default([]),
  createdAt: z.string().min(1).max(64),
  updatedAt: z.string().min(1).max(64),
});

export const CurrentTripSchema = z.object({
  city: z.string().trim().min(1).max(DOMAIN_BOUNDS.maxCityLength),
  basecamp: z.string().trim().min(1).max(DOMAIN_BOUNDS.maxBasecampLength),
  style: TripStyleSchema,
  itinerary: ItineraryResponseSchema,
  checklist: ChecklistSchema.default([]),
  savedAt: z.string().max(64).optional(),
});

export const SharedTripEnvelopeV1Schema = z.object({
  v: z.literal("v1"),
  city: z.string().trim().min(1).max(DOMAIN_BOUNDS.maxCityLength),
  basecamp: z.string().trim().min(1).max(DOMAIN_BOUNDS.maxBasecampLength),
  style: TripStyleSchema,
  itinerary: ItineraryResponseSchema,
  checklist: ChecklistSchema.default([]),
});

export type ValidatedItineraryStep = z.infer<typeof ItineraryStepSchema>;
export type ValidatedGenerateRequest = z.infer<typeof GenerateRequestSchema>;
export type ValidatedChatRequest = z.infer<typeof ChatRequestSchema>;
export type ValidatedSavedTrip = z.infer<typeof SavedTripSchema>;
export type ValidatedCurrentTrip = z.infer<typeof CurrentTripSchema>;
export type ValidatedSharedTripV1 = z.infer<typeof SharedTripEnvelopeV1Schema>;

/**
 * Extract the itinerary array from either a raw array or `{ itinerary: [...] }` wrapper
 * without unsafe type casts.
 */
function unwrapItineraryPayload(data: unknown): unknown {
  if (Array.isArray(data)) {
    return data;
  }
  if (typeof data === "object" && data !== null && "itinerary" in data) {
    const candidate = Reflect.get(data, "itinerary");
    if (Array.isArray(candidate)) {
      return candidate;
    }
  }
  return data;
}

/**
 * Parse and validate an itinerary array with strict Zod constraints and imageUrl sanitization.
 */
export function parseItineraryResponse(data: unknown): ValidatedItineraryStep[] {
  const arrayData = unwrapItineraryPayload(data);
  const parsed = ItineraryResponseSchema.safeParse(arrayData);
  if (!parsed.success) {
    throw new Error(
      `Invalid itinerary format: ${parsed.error.issues.map((issue) => issue.message).join(", ")}`
    );
  }
  return parsed.data;
}
