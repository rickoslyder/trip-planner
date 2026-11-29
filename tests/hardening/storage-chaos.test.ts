import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getSavedTrips,
  getStorageVersion,
  loadCurrentTrip,
  saveCurrentTripSafe,
  saveTripSafe,
} from "@/lib/storage";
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
});
