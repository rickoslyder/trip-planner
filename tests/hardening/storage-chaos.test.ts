import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  deleteTrip,
  getSavedTrips,
  getStorageVersion,
  loadCurrentTrip,
  saveCurrentTripSafe,
  saveTripSafe,
  updateTrip,
} from "@/lib/storage";
import { DOMAIN_BOUNDS } from "@/lib/state/security-policy";
import { MemoryStorage, withBrowserMocks } from "@/tests/helpers/mocks";
import type { ChecklistItem, ItineraryStep } from "@/types";

const validItinerary: ItineraryStep[] = [
  {
    id: 1,
    time: "9:00 AM",
    title: "Senso-ji",
    description: "Temple",
    image_keyword: "tokyo temple",
    address: "Asakusa",
    stops: ["Nakamise"],
    color: "blue",
  },
];

const validChecklist: ChecklistItem[] = [{ id: 1, text: "JR Pass", done: false }];

describe("Storage corruption, quarantine & QuotaExceededError chaos tests", () => {
  it("quarantines corrupt JSON and heals invalid entries without crashing", () => {
    const storage = new MemoryStorage();
    withBrowserMocks(storage, () => {
      storage.setItem("trip-planner-saved-trips", "{{not valid json");
      assert.deepEqual(getSavedTrips(), []);
      assert.equal(storage.getItem("trip-planner-saved-trips"), null);
      assert.equal(storage.getItem("trip-planner-quarantine-saved-trips"), "{{not valid json");

      storage.setItem("trip-planner-current", '{"city":"Tokyo","itinerary":"not-an-array"}');
      assert.equal(loadCurrentTrip(), null);
      assert.equal(storage.getItem("trip-planner-current"), null);
      assert.ok(storage.getItem("trip-planner-quarantine-current"));
    });
  });

  it("filters partial corruption, strips prototype pollution and hostile imageUrls on read", () => {
    const storage = new MemoryStorage();
    withBrowserMocks(storage, () => {
      const mixedPayload = JSON.stringify([
        {
          id: "trip-valid-1",
          city: "Paris",
          basecamp: "Hotel Marais",
          style: "food",
          itinerary: [
            {
              id: 1,
              time: "10:00 AM",
              title: "Boulangerie",
              description: "Pastries",
              image_keyword: "paris bakery",
              address: "Rue de Bretagne",
              stops: [],
              color: "orange",
              imageUrl: "javascript:alert(1)",
            },
          ],
          checklist: [{ id: 1, text: "Napkins", done: false }],
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "trip-broken",
          city: "",
          itinerary: null,
        },
      ]);

      storage.setItem("trip-planner-saved-trips", mixedPayload);
      const trips = getSavedTrips();
      assert.equal(trips.length, 1);
      assert.equal(trips[0].id, "trip-valid-1");
      assert.equal(trips[0].itinerary[0].imageUrl, undefined);
      assert.ok(storage.getItem("trip-planner-quarantine-saved-trips"));
    });
  });

  it("recovers from QuotaExceededError by evicting oldest saved trips and never throws", () => {
    const baseStorage = new MemoryStorage();
    let maxBytesAllowed = 100_000;

    const quotaStorage: Storage = {
      get length() {
        return baseStorage.length;
      },
      clear: () => baseStorage.clear(),
      getItem: (k) => baseStorage.getItem(k),
      key: (i) => baseStorage.key(i),
      removeItem: (k) => baseStorage.removeItem(k),
      setItem: (k, v) => {
        if (k === "trip-planner-saved-trips" && v.length > maxBytesAllowed) {
          const err = new Error("Storage quota exceeded");
          err.name = "QuotaExceededError";
          throw err;
        }
        baseStorage.setItem(k, v);
      },
    };

    withBrowserMocks(quotaStorage, () => {
      const v0 = getStorageVersion();
      saveTripSafe("City 1", "Base 1", "culture", validItinerary, validChecklist);
      saveTripSafe("City 2", "Base 2", "culture", validItinerary, validChecklist);
      saveTripSafe("City 3", "Base 3", "culture", validItinerary, validChecklist);
      const vBefore = getStorageVersion();
      assert.ok(vBefore > v0);

      // Tighten quota so only ~2 trips fit in the serialized JSON array
      const singleLen = JSON.stringify([getSavedTrips()[0]]).length;
      maxBytesAllowed = singleLen * 2 + 20;

      const res = saveTripSafe("City 4", "Base 4", "food", validItinerary, validChecklist);
      assert.equal(res.write.ok, true);
      assert.ok((res.write.trimmedCount ?? 0) >= 2);
      assert.ok(getStorageVersion() > vBefore);
      assert.equal(getSavedTrips()[0].city, "City 4");

      // Total quota exhaustion on current trip must return ok:false without throwing
      baseStorage.throwOnSet = Object.assign(new Error("QuotaExceeded"), {
        name: "QuotaExceededError",
      });
      const currentRes = saveCurrentTripSafe(
        "City 4",
        "Base 4",
        "food",
        validItinerary,
        validChecklist
      );
      assert.equal(currentRes.ok, false);
      assert.equal(currentRes.quotaExceeded, true);
    });
  });

  it("never persists unvalidated trips in saveTripSafe and sanitizes hostile imageUrl before writing", () => {
    const storage = new MemoryStorage();
    withBrowserMocks(storage, () => {
      const seed = saveTripSafe("Kyoto", "Gion Hotel", "culture", validItinerary, validChecklist);
      assert.equal(seed.write.ok, true);
      const versionBefore = getStorageVersion();

      // Oversized note (> 1,000 chars) must fail validation without writing or quarantining
      const oversizedItinerary: ItineraryStep[] = [
        { ...validItinerary[0], notes: "x".repeat(DOMAIN_BOUNDS.maxNotesLength + 50) },
      ];
      const badNoteSave = saveTripSafe("Paris", "Marais", "culture", oversizedItinerary, validChecklist);
      assert.equal(badNoteSave.write.ok, false);
      assert.match(badNoteSave.write.error ?? "", /schema validation/i);
      assert.equal(getStorageVersion(), versionBefore);
      assert.equal(storage.getItem("trip-planner-quarantine-saved-trips"), null);
      assert.equal(getSavedTrips().length, 1);
      assert.equal(getSavedTrips()[0].city, "Kyoto");

      // > 50 checklist items must also be rejected cleanly
      const oversizedChecklist: ChecklistItem[] = Array.from(
        { length: DOMAIN_BOUNDS.maxChecklistItems + 1 },
        (_, i) => ({ id: i + 1, text: `Item ${i + 1}`, done: false })
      );
      const badChecklistSave = saveTripSafe("Paris", "Marais", "culture", validItinerary, oversizedChecklist);
      assert.equal(badChecklistSave.write.ok, false);
      assert.equal(getSavedTrips().length, 1);

      // Hostile imageUrl in an otherwise valid trip is sanitized BEFORE writing
      const hostileImgItinerary: ItineraryStep[] = [
        { ...validItinerary[0], imageUrl: "javascript:alert(1)" },
      ];
      const cleanSave = saveTripSafe("Rome", "Centro", "food", hostileImgItinerary, validChecklist);
      assert.equal(cleanSave.write.ok, true);
      const rawPersisted = storage.getItem("trip-planner-saved-trips") ?? "";
      assert.equal(rawPersisted.includes("javascript:"), false);
      assert.equal(getSavedTrips().length, 2);
      assert.equal(storage.getItem("trip-planner-quarantine-saved-trips"), null);
    });
  });

  it("protects the updated trip during quota eviction, propagates write errors, and keeps storageVersion monotonic", () => {
    const baseStorage = new MemoryStorage();
    let maxBytesAllowed = 100_000;
    let failVersionWrite = false;
    let failAllWrites = false;

    const quotaStorage: Storage = {
      get length() {
        return baseStorage.length;
      },
      clear: () => baseStorage.clear(),
      getItem: (k) => baseStorage.getItem(k),
      key: (i) => baseStorage.key(i),
      removeItem: (k) => baseStorage.removeItem(k),
      setItem: (k, v) => {
        if (failAllWrites) {
          throw Object.assign(new Error("QuotaExceeded"), { name: "QuotaExceededError" });
        }
        if (failVersionWrite && k === "trip-planner-storage-version") {
          throw Object.assign(new Error("QuotaExceeded"), { name: "QuotaExceededError" });
        }
        if (k === "trip-planner-saved-trips" && v.length > maxBytesAllowed) {
          throw Object.assign(new Error("QuotaExceeded"), { name: "QuotaExceededError" });
        }
        baseStorage.setItem(k, v);
      },
    };

    withBrowserMocks(quotaStorage, () => {
      // Save OldCity first, then NewCity -> stored order is [NewCity, OldCity]
      const oldSave = saveTripSafe("OldCity", "Old Base", "culture", validItinerary, validChecklist);
      const newSave = saveTripSafe("NewCity", "New Base", "food", validItinerary, validChecklist);
      assert.equal(oldSave.write.ok, true);
      assert.equal(newSave.write.ok, true);

      // Tighten quota so ONLY ONE trip fits
      const singleTripLen = JSON.stringify([getSavedTrips()[0]]).length;
      maxBytesAllowed = singleTripLen + 60;

      // Updating OldCity (tail index) must evict NewCity and PRESERVE OldCity!
      const updated = updateTrip(oldSave.trip.id, {
        checklist: [{ id: 1, text: "Updated item", done: true }],
      });
      assert.ok(updated);
      const remaining = getSavedTrips();
      assert.equal(remaining.length, 1);
      assert.equal(remaining[0].id, oldSave.trip.id);
      assert.equal(remaining[0].city, "OldCity");
      assert.equal(remaining[0].checklist[0].text, "Updated item");

      // Version write failure must NOT return an unpersisted incremented version
      maxBytesAllowed = 100_000;
      const vBeforeFail = getStorageVersion();
      failVersionWrite = true;
      const saveWhenVersionFails = saveTripSafe("Lisbon", "Baixa", "nature", validItinerary, validChecklist);
      assert.equal(saveWhenVersionFails.write.ok, true);
      assert.equal(saveWhenVersionFails.write.version, vBeforeFail);
      assert.equal(getStorageVersion(), vBeforeFail);
      failVersionWrite = false;

      // Full write failure propagates null from updateTrip and false from deleteTrip
      failAllWrites = true;
      assert.equal(
        updateTrip(oldSave.trip.id, { checklist: [{ id: 1, text: "Fail", done: false }] }),
        null
      );
      assert.equal(deleteTrip(oldSave.trip.id), false);
      failAllWrites = false;
    });
  });
});
