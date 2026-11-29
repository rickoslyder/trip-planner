import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getAppleMapsLink,
  getGoogleMapsLink,
  getLyftLink,
  getSmartMapsLink,
  getUberLink,
  getWazeLink,
} from "@/lib/deeplinks";

describe("lib/deeplinks characterization", () => {
  it("builds Uber universal link with coordinates and address", () => {
    const link = getUberLink({
      address: "1600 Amphitheatre Pkwy",
      lat: 37.422,
      lng: -122.084,
    });
    const parsed = new URL(link);
    assert.equal(parsed.origin, "https://m.uber.com");
    assert.equal(parsed.searchParams.get("dropoff[latitude]"), "37.422");
    assert.equal(parsed.searchParams.get("dropoff[longitude]"), "-122.084");
    assert.equal(parsed.searchParams.get("dropoff[formatted_address]"), "1600 Amphitheatre Pkwy");
  });

  it("builds Lyft, Google Maps, Apple Maps, and Waze links", () => {
    const params = { address: "Eiffel Tower, Paris", lat: 48.8584, lng: 2.2945 };

    const lyft = new URL(getLyftLink(params));
    assert.equal(lyft.origin, "https://lyft.com");
    assert.equal(lyft.searchParams.get("destination[latitude]"), "48.8584");

    const gmaps = new URL(getGoogleMapsLink(params));
    assert.equal(gmaps.origin, "https://www.google.com");
    assert.equal(gmaps.searchParams.get("destination"), "48.8584,2.2945");

    const amaps = new URL(getAppleMapsLink(params));
    assert.equal(amaps.origin, "https://maps.apple.com");
    assert.equal(amaps.searchParams.get("daddr"), "48.8584,2.2945");

    const waze = new URL(getWazeLink(params));
    assert.equal(waze.origin, "https://waze.com");
    assert.equal(waze.searchParams.get("ll"), "48.8584,2.2945");
  });

  it("falls back to address when coordinates are omitted", () => {
    const gmaps = new URL(getGoogleMapsLink({ address: "Shibuya Crossing, Tokyo" }));
    assert.equal(gmaps.searchParams.get("destination"), "Shibuya Crossing, Tokyo");

    const waze = new URL(getWazeLink({ address: "Shibuya Crossing, Tokyo" }));
    assert.equal(waze.searchParams.get("q"), "Shibuya Crossing, Tokyo");

    const smart = new URL(getSmartMapsLink({ address: "Shibuya Crossing, Tokyo" }));
    assert.equal(smart.protocol, "https:");
  });
});
