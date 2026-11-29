import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseItineraryResponse } from "@/lib/validation";

describe("lib/validation characterization", () => {
  it("parses a valid itinerary array", () => {
    const steps = parseItineraryResponse([
      {
        id: 1,
        time: "9:00 AM",
        title: "Senso-ji Temple",
        description: "Historic Buddhist temple in Asakusa.",
        image_keyword: "tokyo senso-ji temple",
        address: "2-3-1 Asakusa, Taito City, Tokyo",
        coordinates: { lat: 35.7148, lng: 139.7967 },
        stops: ["Nakamise Street", "Kaminarimon Gate"],
        color: "blue",
        travelTimeFromPrevious: "15 min subway",
      },
    ]);

    assert.equal(steps.length, 1);
    assert.equal(steps[0].title, "Senso-ji Temple");
    assert.deepEqual(steps[0].coordinates, { lat: 35.7148, lng: 139.7967 });
    assert.deepEqual(steps[0].stops, ["Nakamise Street", "Kaminarimon Gate"]);
  });

  it("unwraps { itinerary: [...] } and converts null optional fields gracefully", () => {
    const steps = parseItineraryResponse({
      itinerary: [
        {
          id: 1,
          time: "10:00 AM",
          title: "Ueno Park",
          description: "Large public park with museums.",
          image_keyword: "tokyo ueno park",
          address: "Uenokoen, Taito City, Tokyo",
          coordinates: null,
          stops: null,
          color: null,
          travelTimeFromPrevious: null,
        },
      ],
    });

    assert.equal(steps.length, 1);
    assert.equal(steps[0].coordinates, undefined);
    assert.deepEqual(steps[0].stops, []);
    assert.equal(steps[0].color, "blue");
    assert.equal(steps[0].travelTimeFromPrevious, undefined);
  });

  it("rejects structurally invalid itinerary entries", () => {
    assert.throws(
      () => parseItineraryResponse([{ id: "bad", title: 123 }]),
      /Invalid itinerary format/
    );
  });
});
