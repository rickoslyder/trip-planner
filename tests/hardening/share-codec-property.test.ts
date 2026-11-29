import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildShareUrl,
  decodeSharedTrip,
  encodeSharedTrip,
  extractSharedTripFromLocation,
} from "@/lib/share";
import type { ChecklistItem, ItineraryStep, TripStyle } from "@/types";

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STYLES: readonly TripStyle[] = ["culture", "food", "nature", "custom"];
const ALPHABET = "abcXYZ0123456789 ✈️東京<>\"'&;\\,😀";

function randomText(rng: () => number, minLen: number, maxLen: number): string {
  const len = minLen + Math.floor(rng() * (maxLen - minLen + 1));
  const chars = Array.from(ALPHABET);
  let out = "A";
  for (let i = 1; i < len; i++) {
    out += chars[Math.floor(rng() * chars.length)];
  }
  return out.trim() || "Trip";
}

describe("Share-link codec deterministic property & adversarial tests", () => {
  it("preserves valid payloads across 50 seeded random round-trips and strips unsafe imageUrls", () => {
    const rng = mulberry32(0x5eed1234);

    for (let trial = 0; trial < 50; trial++) {
      const stopCount = 1 + Math.floor(rng() * 4);
      const itinerary: ItineraryStep[] = [];
      for (let i = 0; i < stopCount; i++) {
        const useHostileImg = rng() < 0.5;
        itinerary.push({
          id: i + 1,
          time: `${9 + i}:00 AM`,
          title: randomText(rng, 4, 28),
          description: randomText(rng, 8, 64),
          image_keyword: randomText(rng, 4, 20),
          address: randomText(rng, 6, 40),
          coordinates: {
            lat: Number(((rng() * 180) - 90).toFixed(4)),
            lng: Number(((rng() * 360) - 180).toFixed(4)),
          },
          stops: [randomText(rng, 3, 18)],
          color: "blue",
          imageUrl: useHostileImg
            ? "javascript:alert(1)"
            : "https://images.pexels.com/photos/1271619/pexels-photo-1271619.jpeg",
          notes: rng() < 0.5 ? randomText(rng, 2, 30) : undefined,
        });
      }

      const checklist: ChecklistItem[] = [
        { id: 1, text: randomText(rng, 3, 25), done: rng() < 0.5 },
      ];
      const payload = {
        city: randomText(rng, 3, 24),
        basecamp: randomText(rng, 3, 28),
        style: STYLES[Math.floor(rng() * STYLES.length)],
        itinerary,
        checklist,
      };

      const encoded = encodeSharedTrip(payload);
      assert.equal(encoded.ok, true, `Failed to encode trial ${trial}`);
      if (!encoded.ok) continue;

      const decoded = decodeSharedTrip(encoded.token);
      assert.equal(decoded.ok, true, `Failed to decode trial ${trial}`);
      if (!decoded.ok) continue;

      assert.equal(decoded.trip.v, "v1");
      assert.equal(decoded.trip.city, payload.city);
      assert.equal(decoded.trip.basecamp, payload.basecamp);
      assert.equal(decoded.trip.style, payload.style);
      assert.equal(decoded.trip.itinerary.length, payload.itinerary.length);

      for (let i = 0; i < stopCount; i++) {
        const expectedImg = payload.itinerary[i].imageUrl?.startsWith("https://images.pexels.com/")
          ? payload.itinerary[i].imageUrl
          : undefined;
        assert.equal(decoded.trip.itinerary[i].imageUrl, expectedImg);
      }
    }
  });

  it("rejects malformed, truncated, oversized, unknown-version, and prototype-polluted tokens", () => {
    const hostileTokens = [
      "",
      "not-versioned",
      "v2.eyJ2IjoidjIifQ",
      "v1.!!!not_base64!!!",
      `v1.${"A".repeat(30000)}`,
      "v1.e30", // {} -> missing fields
    ];

    for (const token of hostileTokens) {
      const res = decodeSharedTrip(token);
      assert.equal(res.ok, false, `Expected failure for token: ${token.slice(0, 32)}`);
    }

    // Prototype pollution embedded inside otherwise valid v1 JSON
    const pollutedJson = JSON.stringify({
      v: "v1",
      city: "Tokyo",
      basecamp: "Shinjuku",
      style: "culture",
      itinerary: [
        {
          id: 1,
          time: "9:00 AM",
          title: "Senso-ji",
          description: "Historic temple",
          image_keyword: "tokyo temple",
          address: "Asakusa",
          stops: [],
          color: "blue",
          imageUrl: "javascript:alert(1)",
        },
      ],
      checklist: [],
    }).replace("{", '{"__proto__":{"pollutedShare":true},');

    const b64 = Buffer.from(pollutedJson, "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");

    const decoded = decodeSharedTrip(`v1.${b64}`);
    assert.equal(decoded.ok, true);
    assert.equal(Reflect.get(Object.prototype, "pollutedShare"), undefined);
    if (decoded.ok) {
      assert.equal(decoded.trip.itinerary[0].imageUrl, undefined);
    }
  });

  it("builds hash share URLs and extracts trips from hash or query strings", () => {
    const urlRes = buildShareUrl("https://trip-planner.example/app?old=1#stale", {
      city: "Kyoto",
      basecamp: "Gion Ryokan",
      style: "culture",
      itinerary: [
        {
          id: 1,
          time: "9:00 AM",
          title: "Fushimi Inari",
          description: "Torii gates",
          image_keyword: "kyoto torii",
          address: "Fushimi, Kyoto",
          stops: [],
          color: "red",
        },
      ],
      checklist: [{ id: 1, text: "Walking shoes", done: false }],
    });

    assert.equal(urlRes.ok, true);
    if (!urlRes.ok) return;

    const parsedUrl = new URL(urlRes.url);
    assert.equal(parsedUrl.pathname, "/app");
    assert.match(parsedUrl.hash, /^#trip=v1\./);

    const extractedHash = extractSharedTripFromLocation("", parsedUrl.hash);
    assert.ok(extractedHash && extractedHash.ok);
    if (extractedHash && extractedHash.ok) {
      assert.equal(extractedHash.trip.city, "Kyoto");
    }

    assert.equal(extractSharedTripFromLocation("", ""), null);
    const badQuery = extractSharedTripFromLocation("?trip=v1.corrupt!!!", "");
    assert.ok(badQuery && !badQuery.ok);
  });
});
