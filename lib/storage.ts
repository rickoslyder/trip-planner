/**
 * Local storage persistence — SINGLE OWNER of all `localStorage` access.
 * Enforces Zod schema validation, prototype-pollution stripping, corrupt-entry quarantine,
 * QuotaExceededError recovery, and monotonic write versioning.
 */

import { safeJsonParse } from "@/lib/primitives/safe-json";
import { DOMAIN_BOUNDS, STORAGE_SCHEMA_VERSIONS } from "@/lib/state/security-policy";
import { CurrentTripSchema, SavedTripSchema } from "@/lib/validation";
import type {
  ChecklistItem,
  CurrentTripState,
  ItineraryStep,
  SavedTrip,
  TripStyle,
} from "@/types";

const STORAGE_KEY = "trip-planner-saved-trips";
const CURRENT_TRIP_KEY = "trip-planner-current";
const STORAGE_VERSION_KEY = "trip-planner-storage-version";
const QUARANTINE_SAVED_KEY = "trip-planner-quarantine-saved-trips";
const QUARANTINE_CURRENT_KEY = "trip-planner-quarantine-current";

const MAX_STORAGE_BYTES = STORAGE_SCHEMA_VERSIONS[0].maxRawBytes;
const MAX_QUARANTINE_CHARS = 8192;

export interface StorageWriteResult {
  readonly ok: boolean;
  readonly quotaExceeded?: boolean;
  readonly trimmedCount?: number;
  readonly version: number;
  readonly error?: string;
}

function getStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? localStorage;
  } catch {
    return null;
  }
}

function isQuotaError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = Reflect.get(error, "name");
  const code = Reflect.get(error, "code");
  return (
    name === "QuotaExceededError" ||
    name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    code === 22 ||
    code === 1014
  );
}

function safeReadRaw(key: string): string | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safeWriteRaw(key: string, value: string): { ok: boolean; quotaExceeded: boolean; error?: string } {
  const storage = getStorage();
  if (!storage) {
    return { ok: false, quotaExceeded: false, error: "Storage unavailable" };
  }
  try {
    storage.setItem(key, value);
    return { ok: true, quotaExceeded: false };
  } catch (error) {
    return {
      ok: false,
      quotaExceeded: isQuotaError(error),
      error: error instanceof Error ? error.message : "Failed to write storage",
    };
  }
}

function safeRemoveRaw(key: string): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // Best-effort removal
  }
}

function quarantineRawEntry(quarantineKey: string, raw: string): void {
  const truncated = raw.slice(0, MAX_QUARANTINE_CHARS);
  safeWriteRaw(quarantineKey, truncated);
}

export function getStorageVersion(): number {
  const raw = safeReadRaw(STORAGE_VERSION_KEY);
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function bumpStorageVersion(): number {
  const next = getStorageVersion() + 1;
  safeWriteRaw(STORAGE_VERSION_KEY, String(next));
  return next;
}

function generateId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `trip-${crypto.randomUUID()}`;
  }
  const randomSuffix = Math.random().toString(36).slice(2, 11);
  return `trip-${Date.now()}-${randomSuffix}`;
}

/**
 * Get all valid saved trips. Corrupt JSON or invalid entries are quarantined
 * so malformed storage data can never crash the UI.
 */
export function getSavedTrips(): SavedTrip[] {
  const raw = safeReadRaw(STORAGE_KEY);
  if (!raw) return [];

  const parsed = safeJsonParse(raw, MAX_STORAGE_BYTES);
  if (!parsed.ok || !Array.isArray(parsed.value)) {
    quarantineRawEntry(QUARANTINE_SAVED_KEY, raw);
    safeRemoveRaw(STORAGE_KEY);
    return [];
  }

  const validTrips: SavedTrip[] = [];
  let hadInvalidEntries = false;

  for (const item of parsed.value) {
    const validated = SavedTripSchema.safeParse(item);
    if (validated.success) {
      validTrips.push(validated.data);
    } else {
      hadInvalidEntries = true;
    }
    if (validTrips.length >= DOMAIN_BOUNDS.maxSavedTrips) {
      break;
    }
  }

  if (hadInvalidEntries) {
    quarantineRawEntry(QUARANTINE_SAVED_KEY, raw);
    safeWriteRaw(STORAGE_KEY, JSON.stringify(validTrips));
  }

  return validTrips;
}

function writeTripsWithQuotaRecovery(trips: SavedTrip[]): StorageWriteResult {
  const capped = trips.slice(0, DOMAIN_BOUNDS.maxSavedTrips);
  let candidate = capped;
  let trimmedCount = 0;

  while (candidate.length > 0) {
    const writeAttempt = safeWriteRaw(STORAGE_KEY, JSON.stringify(candidate));
    if (writeAttempt.ok) {
      const version = bumpStorageVersion();
      return { ok: true, trimmedCount, version };
    }
    if (!writeAttempt.quotaExceeded || candidate.length === 1) {
      return {
        ok: false,
        quotaExceeded: writeAttempt.quotaExceeded,
        trimmedCount,
        version: getStorageVersion(),
        error: writeAttempt.error,
      };
    }
    // Evict oldest trip and retry
    candidate = candidate.slice(0, candidate.length - 1);
    trimmedCount += 1;
  }

  const writeEmpty = safeWriteRaw(STORAGE_KEY, "[]");
  return {
    ok: writeEmpty.ok,
    quotaExceeded: writeEmpty.quotaExceeded,
    trimmedCount,
    version: writeEmpty.ok ? bumpStorageVersion() : getStorageVersion(),
    error: writeEmpty.error,
  };
}

/**
 * Save a new trip with quota recovery metadata.
 */
export function saveTripSafe(
  city: string,
  basecamp: string,
  style: TripStyle,
  itinerary: ItineraryStep[],
  checklist: ChecklistItem[]
): { readonly trip: SavedTrip; readonly write: StorageWriteResult } {
  const trips = getSavedTrips();
  const now = new Date().toISOString();

  const candidateTrip: SavedTrip = {
    id: generateId(),
    city,
    basecamp,
    style,
    itinerary,
    checklist,
    createdAt: now,
    updatedAt: now,
  };

  const validated = SavedTripSchema.safeParse(candidateTrip);
  const safeTrip = validated.success ? validated.data : candidateTrip;

  const updatedList = [safeTrip, ...trips].slice(0, DOMAIN_BOUNDS.maxSavedTrips);
  const write = writeTripsWithQuotaRecovery(updatedList);
  return { trip: safeTrip, write };
}

/**
 * Save a new trip (backward-compatible signature; never throws on QuotaExceededError).
 */
export function saveTrip(
  city: string,
  basecamp: string,
  style: TripStyle,
  itinerary: ItineraryStep[],
  checklist: ChecklistItem[]
): SavedTrip {
  return saveTripSafe(city, basecamp, style, itinerary, checklist).trip;
}

/**
 * Update an existing trip.
 */
export function updateTrip(
  id: string,
  updates: Partial<Pick<SavedTrip, "itinerary" | "checklist">>
): SavedTrip | null {
  const trips = getSavedTrips();
  const index = trips.findIndex((t) => t.id === id);

  if (index === -1) return null;

  const candidate: SavedTrip = {
    ...trips[index],
    ...updates,
    updatedAt: new Date().toISOString(),
  };

  const validated = SavedTripSchema.safeParse(candidate);
  if (!validated.success) {
    return null;
  }

  trips[index] = validated.data;
  writeTripsWithQuotaRecovery(trips);
  return trips[index];
}

/**
 * Delete a saved trip.
 */
export function deleteTrip(id: string): boolean {
  const trips = getSavedTrips();
  const filtered = trips.filter((t) => t.id !== id);

  if (filtered.length === trips.length) return false;

  if (filtered.length === 0) {
    const cleared = safeWriteRaw(STORAGE_KEY, "[]");
    if (cleared.ok) bumpStorageVersion();
  } else {
    writeTripsWithQuotaRecovery(filtered);
  }
  return true;
}

/**
 * Get a specific trip by ID.
 */
export function getTripById(id: string): SavedTrip | null {
  const trips = getSavedTrips();
  return trips.find((t) => t.id === id) || null;
}

/**
 * Save current trip state with structured status (never throws on quota exhaustion).
 */
export function saveCurrentTripSafe(
  city: string,
  basecamp: string,
  style: TripStyle,
  itinerary: ItineraryStep[],
  checklist: ChecklistItem[]
): StorageWriteResult {
  const candidate: CurrentTripState = {
    city,
    basecamp,
    style,
    itinerary,
    checklist,
    savedAt: new Date().toISOString(),
  };

  const validated = CurrentTripSchema.safeParse(candidate);
  if (!validated.success) {
    return {
      ok: false,
      version: getStorageVersion(),
      error: "Current trip failed schema validation",
    };
  }

  const writeAttempt = safeWriteRaw(CURRENT_TRIP_KEY, JSON.stringify(validated.data));
  if (!writeAttempt.ok) {
    return {
      ok: false,
      quotaExceeded: writeAttempt.quotaExceeded,
      version: getStorageVersion(),
      error: writeAttempt.error,
    };
  }

  return { ok: true, version: bumpStorageVersion() };
}

/**
 * Save current trip state (backward-compatible void helper).
 */
export function saveCurrentTrip(
  city: string,
  basecamp: string,
  style: TripStyle,
  itinerary: ItineraryStep[],
  checklist: ChecklistItem[]
): void {
  saveCurrentTripSafe(city, basecamp, style, itinerary, checklist);
}

/**
 * Load current trip state with strict Zod validation & corrupt-entry quarantine.
 */
export function loadCurrentTrip(): CurrentTripState | null {
  const raw = safeReadRaw(CURRENT_TRIP_KEY);
  if (!raw) return null;

  const parsed = safeJsonParse(raw, MAX_STORAGE_BYTES);
  if (!parsed.ok) {
    quarantineRawEntry(QUARANTINE_CURRENT_KEY, raw);
    safeRemoveRaw(CURRENT_TRIP_KEY);
    return null;
  }

  const validated = CurrentTripSchema.safeParse(parsed.value);
  if (!validated.success) {
    quarantineRawEntry(QUARANTINE_CURRENT_KEY, raw);
    safeRemoveRaw(CURRENT_TRIP_KEY);
    return null;
  }

  return validated.data;
}

/**
 * Clear current trip state.
 */
export function clearCurrentTrip(): void {
  safeRemoveRaw(CURRENT_TRIP_KEY);
}
