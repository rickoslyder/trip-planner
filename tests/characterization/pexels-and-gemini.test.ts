import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fetchImagesForItinerary, searchPexelsImage } from "@/lib/pexels";
import { chatWithAI, generateItinerary } from "@/lib/gemini";
import { jsonResponse, withMockFetch } from "@/tests/helpers/mocks";

describe("lib/pexels & lib/gemini characterization", () => {
  it("returns null gracefully when PEXELS_API_KEY is unset", async () => {
    const prevKey = process.env.PEXELS_API_KEY;
    delete process.env.PEXELS_API_KEY;
    try {
      const url = await searchPexelsImage("tokyo temple");
      assert.equal(url, null);
      const urls = await fetchImagesForItinerary([{ image_keyword: "tokyo" }]);
      assert.deepEqual(urls, [null]);
    } finally {
      if (prevKey !== undefined) process.env.PEXELS_API_KEY = prevKey;
    }
  });

  it("generateItinerary returns itinerary steps on success and throws on failure", async () => {
    await withMockFetch(
      async () =>
        jsonResponse({
          success: true,
          data: [
            {
              id: 1,
              time: "9:00 AM",
              title: "Senso-ji",
              description: "Temple",
              image_keyword: "tokyo",
              address: "Asakusa",
              stops: [],
              color: "blue",
            },
          ],
        }),
      async () => {
        const steps = await generateItinerary("Tokyo", "Shinjuku Hotel", "culture");
        assert.equal(steps.length, 1);
        assert.equal(steps[0].title, "Senso-ji");
      }
    );

    await withMockFetch(
      async () => jsonResponse({ success: false, error: "Bad input" }, { status: 400 }),
      async () => {
        await assert.rejects(
          () => generateItinerary("Tokyo", "Shinjuku Hotel", "culture"),
          /Bad input/
        );
      }
    );
  });

  it("chatWithAI returns assistant message on success and throws on error", async () => {
    await withMockFetch(
      async () => jsonResponse({ success: true, message: "Try Ichiran Ramen." }),
      async () => {
        const reply = await chatWithAI("Tokyo", "Shinjuku", [], "Where to eat?");
        assert.equal(reply, "Try Ichiran Ramen.");
      }
    );

    await withMockFetch(
      async () => jsonResponse({ success: false, error: "Upstream unavailable" }, { status: 502 }),
      async () => {
        await assert.rejects(
          () => chatWithAI("Tokyo", "Shinjuku", [], "Where to eat?"),
          /Upstream unavailable/
        );
      }
    );
  });
});
