import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
import { POST as generatePost } from "@/app/api/generate/route";
import { POST as chatPost } from "@/app/api/chat/route";

function makeJsonRequest(url: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("API routes characterization", () => {
  it("POST /api/generate returns 400 when required fields are missing", async () => {
    const res = await generatePost(
      makeJsonRequest("http://localhost:3000/api/generate", { city: "Tokyo" })
    );
    assert.equal(res.status, 400);
    const json = (await res.json()) as { success: boolean; error?: string };
    assert.equal(json.success, false);
    assert.ok(json.error);
  });

  it("POST /api/generate returns 400 when custom style has blank description", async () => {
    const res = await generatePost(
      makeJsonRequest("http://localhost:3000/api/generate", {
        city: "Tokyo",
        basecamp: "Shinjuku Hotel",
        style: "custom",
        customStyle: "   ",
      })
    );
    assert.equal(res.status, 400);
    const json = (await res.json()) as { success: boolean; error?: string };
    assert.equal(json.success, false);
  });

  it("POST /api/generate returns 500 when GEMINI_API_KEY is missing", async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const res = await generatePost(
        makeJsonRequest("http://localhost:3000/api/generate", {
          city: "Tokyo",
          basecamp: "Shinjuku Hotel",
          style: "culture",
        })
      );
      assert.equal(res.status, 500);
      const json = (await res.json()) as { success: boolean; error?: string };
      assert.equal(json.success, false);
      assert.match(json.error ?? "", /API key/i);
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }
  });

  it("POST /api/chat returns 400 when city or message is missing", async () => {
    const res = await chatPost(
      makeJsonRequest("http://localhost:3000/api/chat", {
        city: "Tokyo",
        basecamp: "Shinjuku",
        history: [],
      })
    );
    assert.equal(res.status, 400);
    const json = (await res.json()) as { success: boolean; error?: string };
    assert.equal(json.success, false);
  });

  it("POST /api/chat returns 500 when GEMINI_API_KEY is missing", async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const res = await chatPost(
        makeJsonRequest("http://localhost:3000/api/chat", {
          city: "Tokyo",
          basecamp: "Shinjuku",
          message: "Best ramen nearby?",
          history: [],
        })
      );
      assert.equal(res.status, 500);
      const json = (await res.json()) as { success: boolean; error?: string };
      assert.equal(json.success, false);
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }
  });
});
