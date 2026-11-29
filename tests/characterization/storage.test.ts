import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clearCurrentTrip,
  deleteTrip,
  getSavedTrips,
  getTripById,
  loadCurrentTrip,
  saveCurrentTrip,
  saveTrip,
  updateTrip,
} from "@/lib/storage";
import { MemoryStorage, withBrowserMocks } from "@/tests/helpers/mocks";
import type { ChecklistItem, ItineraryStep } from "@/types";

const sampleSteps: ItineraryStep[] = [
  {
    id: 1,
    time: "9:00 AM",
    title: "Colosseum",
    description: "Ancient Roman amphitheatre.",
    image_keyword: "rome colosseum",
    address: "Piazza del Colosseo, 1, Rome",
    stops: ["Roman Forum"],
    color: "blue",
  },
];

const sampleChecklist: ChecklistItem[] = [{ id: 1, text: "Water bottle", done: false }];

describe("lib/storage characterization", () => {
  it("saves, lists, fetches, updates, and deletes trips with a 10-trip cap", () => {
    const storage = new MemoryStorage();
    withBrowserMocks(storage, () => {
      assert.deepEqual(getSavedTrips(), []);

      const first = saveTrip("Rome", "Hotel Artemide", "culture", sampleSteps, sampleChecklist);
      assert.equal(getSavedTrips().length, 1);
      assert.equal(getTripById(first.id)?.city, "Rome");

      const updated = updateTrip(first.id, {
        checklist: [{ id: 1, text: "Water bottle", done: true }],
      });
      assert.equal(updated?.checklist[0].done, true);

      // Push 11 more trips to verify cap of 10
      for (let i = 0; i < 11; i++) {
        saveTrip(`City ${i}`, "Base", "food", sampleSteps, sampleChecklist);
      }
      const all = getSavedTrips();
      assert.equal(all.length, 10);
      assert.equal(all[0].city, "City 10");

      const removed = deleteTrip(all[0].id);
      assert.equal(removed, true);
      assert.equal(getSavedTrips().length, 9);
      assert.equal(deleteTrip("non-existent-id"), false);
    });
  });

  it("saves, loads, and clears current trip and survives corrupt JSON", () => {
    const storage = new MemoryStorage();
    withBrowserMocks(storage, () => {
      saveCurrentTrip("Kyoto", "Ryokan", "culture", sampleSteps, sampleChecklist);
      const current = loadCurrentTrip();
      assert.ok(current);
      assert.equal(current.city, "Kyoto");

      clearCurrentTrip();
      assert.equal(loadCurrentTrip(), null);

      storage.setItem("trip-planner-saved-trips", "{not valid json");
      assert.deepEqual(getSavedTrips(), []);
      storage.setItem("trip-planner-current", "{not valid json");
      assert.equal(loadCurrentTrip(), null);
    });
  });
});
