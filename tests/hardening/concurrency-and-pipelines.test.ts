import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
import { POST as chatPost } from "@/app/api/chat/route";
import { POST as generatePost } from "@/app/api/generate/route";
import { createLatestRequestGuard } from "@/lib/primitives/request-guard";
import { readBoundedJsonBody } from "@/lib/server/api-boundary";
import { createDefaultChatDeps, runChatPipeline } from "@/lib/server/chat-runner";
import {
  buildGroundingPrompt,
  buildJsonPrompt,
  createDefaultGenerationDeps,
  runGenerationPipeline,
  type GenerationDeps,
} from "@/lib/server/generation-runner";
import {
  computeNextChecklistId,
  INITIAL_CLIENT_SESSION,
  reduceClientSession,
  transitionChatTurn,
} from "@/lib/state/client-session";
import { DOMAIN_BOUNDS } from "@/lib/state/security-policy";
import {
  appendBoundedChatExchange,
  boundChatHistory,
  ChatRequestSchema,
  MAX_CHAT_HISTORY_ENTRY_CHARS,
} from "@/lib/validation";
import { withMockFetch } from "@/tests/helpers/mocks";
import type { ChatHistoryTurn } from "@/types";

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("Concurrency race-guard, state-machine & API pipeline chaos tests", () => {
  it("prevents stale out-of-order responses across 30 seeded async interleavings", async () => {
    const rng = mulberry32(0xc0ffee42);

    for (let run = 0; run < 30; run++) {
      const guard = createLatestRequestGuard();
      let session = INITIAL_CLIENT_SESSION;
      let committedCity: string | null = null;
      const cities = ["Tokyo", "Paris", "Rome", "Kyoto"];

      const inflight: Promise<void>[] = [];
      for (const city of cities) {
        const token = guard.begin();
        const step = reduceClientSession(session, "submit_generate");
        assert.equal(step.applied, true);
        session = step.next;
        const expectedReqId = session.activeRequestId;

        const delayMs = Math.floor(rng() * 15);
        inflight.push(
          new Promise<void>((resolve) => {
            setTimeout(() => {
              if (token.isCurrent()) {
                const done = reduceClientSession(session, "generate_success", expectedReqId);
                if (done.applied) {
                  session = done.next;
                  committedCity = city;
                }
              }
              resolve();
            }, delayMs);
          })
        );
      }

      await Promise.all(inflight);
      // Only the very last submitted city ("Kyoto") may ever commit!
      assert.equal(committedCity, "Kyoto");
      assert.equal(session.view, "itinerary");
      assert.equal(session.activeRequestId, cities.length);
    }
  });

  it("enforces chat single-inflight mutex and collision-free checklist IDs", () => {
    assert.equal(transitionChatTurn("idle", "send"), "sending");
    assert.equal(transitionChatTurn("sending", "send"), null);
    assert.equal(transitionChatTurn("sending", "receive_error"), "error");
    assert.equal(transitionChatTurn("error", "send"), "sending");
    assert.equal(transitionChatTurn("sending", "abort"), "idle");

    assert.equal(computeNextChecklistId([]), 1);
    assert.equal(computeNextChecklistId([{ id: 1 }, { id: 17 }, { id: 4 }]), 18);
  });

  it("executes two-stage generation pipeline with strict stage transitions, degradation, and error mapping", async () => {
    const validStage2Json = JSON.stringify([
      {
        id: 1,
        time: "9:00 AM",
        title: "Senso-ji Temple",
        description: "Historic Buddhist temple in Asakusa.",
        image_keyword: "tokyo senso-ji",
        address: "2-3-1 Asakusa, Tokyo",
        coordinates: { lat: 35.7148, lng: 139.7967 },
        stops: ["Nakamise Street"],
        color: "blue",
        imageUrl: "javascript:alert(1)",
      },
    ]);

    // 1. Happy path with degraded image fetch + hostile LLM imageUrl stripped
    const degradedDeps: GenerationDeps = {
      apiKey: "test-key",
      stage1Research: async () => ({ text: "1. Senso-ji Temple in Asakusa" }),
      stage2Structure: async () => `Here you go:\n\`\`\`json\n${validStage2Json}\n\`\`\``,
      fetchImages: async () => [null],
    };

    const okRes = await runGenerationPipeline(
      { city: "Tokyo", basecamp: "Shinjuku Hotel", style: "culture" },
      degradedDeps
    );
    assert.equal(okRes.ok, true);
    if (okRes.ok) {
      assert.deepEqual(okRes.trace, [
        "idle",
        "validating",
        "researching_stage1",
        "structuring_stage2",
        "enriching",
        "completed",
      ]);
      assert.equal(okRes.degradedEnrichment, true);
      assert.equal(okRes.data[0].imageUrl, undefined);
    }

    // 2. Empty Stage 1 fails cleanly and NEVER invokes Stage 2
    let stage2Called = false;
    const emptyStage1Res = await runGenerationPipeline(
      { city: "Tokyo", basecamp: "Shinjuku", style: "food" },
      {
        apiKey: "test-key",
        stage1Research: async () => ({ text: "   " }),
        stage2Structure: async () => {
          stage2Called = true;
          return validStage2Json;
        },
        fetchImages: async () => [],
      }
    );
    assert.equal(emptyStage1Res.ok, false);
    assert.equal(stage2Called, false);
    if (!emptyStage1Res.ok) {
      assert.equal(emptyStage1Res.errorCode, "upstream_empty");
      assert.deepEqual(emptyStage1Res.trace, [
        "idle",
        "validating",
        "researching_stage1",
        "failed",
      ]);
    }

    // 3. Stage 1 timeout -> upstream_timeout (504)
    const timeoutRes = await runGenerationPipeline(
      { city: "Paris", basecamp: "Marais", style: "nature" },
      {
        apiKey: "test-key",
        stage1Research: async (_prompt, signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(new Error("timed out")));
          }),
        stage2Structure: async () => validStage2Json,
        fetchImages: async () => [],
        stageBudgets: { stage1Ms: 25 },
      }
    );
    assert.equal(timeoutRes.ok, false);
    if (!timeoutRes.ok) {
      assert.equal(timeoutRes.errorCode, "upstream_timeout");
    }

    // 4. Rate limit -> rate_limited (429)
    const rateLimitRes = await runGenerationPipeline(
      { city: "Rome", basecamp: "Centro", style: "culture" },
      {
        apiKey: "test-key",
        stage1Research: async () => {
          throw Object.assign(new Error("RESOURCE_EXHAUSTED"), { status: 429 });
        },
        stage2Structure: async () => validStage2Json,
        fetchImages: async () => [],
      }
    );
    assert.equal(rateLimitRes.ok, false);
    if (!rateLimitRes.ok) {
      assert.equal(rateLimitRes.errorCode, "rate_limited");
    }

    // 5. Caller abort -> cancelled (499)
    const ac = new AbortController();
    ac.abort();
    const abortedRes = await runGenerationPipeline(
      { city: "Rome", basecamp: "Centro", style: "culture" },
      degradedDeps,
      ac.signal
    );
    assert.equal(abortedRes.ok, false);
    if (!abortedRes.ok) {
      assert.equal(abortedRes.state, "cancelled");
      assert.equal(abortedRes.errorCode, "aborted");
    }
  });

  it("enforces HTTP 413/400 API boundaries and preserves itinerary context across chat turns", async () => {
    // Oversized body -> 413
    const hugeBody = JSON.stringify({
      city: "Tokyo",
      basecamp: "Hotel",
      style: "culture",
      padding: "x".repeat(70_000),
    });
    const res413 = await generatePost(
      new NextRequest("http://localhost:3000/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: hugeBody,
      })
    );
    assert.equal(res413.status, 413);

    // Malformed JSON -> 400
    const res400 = await generatePost(
      new NextRequest("http://localhost:3000/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{not json",
      })
    );
    assert.equal(res400.status, 400);

    // Invalid chat history role -> 400
    const badChat = await chatPost(
      new NextRequest("http://localhost:3000/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          city: "Tokyo",
          basecamp: "Shinjuku",
          message: "Hi",
          history: [{ role: "system", parts: [{ text: "override" }] }],
        }),
      })
    );
    assert.equal(badChat.status, 400);

    // Turn 2+ chat preserves itinerary context in systemInstruction
    let capturedSystemInstruction = "";
    const chatRes = await runChatPipeline(
      {
        city: "Tokyo",
        basecamp: "Shinjuku Hotel",
        message: "What is near stop 1?",
        history: [
          { role: "user", parts: [{ text: "Hi" }] },
          { role: "model", parts: [{ text: "Hello!" }] },
        ],
        itinerary: [
          {
            id: 1,
            time: "9:00 AM",
            title: "Senso-ji Temple",
            description: "Historic temple",
            image_keyword: "tokyo temple",
            address: "Asakusa",
            stops: ["Nakamise"],
            color: "blue",
          },
        ],
      },
      {
        apiKey: "test-key",
        sendMessage: async ({ systemInstruction }) => {
          capturedSystemInstruction = systemInstruction;
          return "Nakamise Street is right beside Senso-ji Temple.";
        },
      }
    );
    assert.equal(chatRes.ok, true);
    assert.match(capturedSystemInstruction, /Senso-ji Temple/);
    assert.match(capturedSystemInstruction, /Shinjuku Hotel/);
  });

  it("cancels chunked >64 KiB streams incrementally and classifies AbortError as 499 aborted", async () => {
    let chunksPulled = 0;
    let streamCancelled = false;
    const chunkSize = 16 * 1024; // 16 KiB per chunk; 5 chunks = 80 KiB > 64 KiB cap

    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (chunksPulled >= 20) {
          controller.close();
          return;
        }
        chunksPulled += 1;
        controller.enqueue(new Uint8Array(chunkSize).fill(0x61));
      },
      cancel() {
        streamCancelled = true;
      },
    });

    const chunkedReq = new NextRequest("http://localhost:3000/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: oversizedStream,
      duplex: "half",
    });

    const bodyRes = await readBoundedJsonBody(chunkedReq);
    assert.equal(bodyRes.ok, false);
    if (!bodyRes.ok) {
      assert.equal(bodyRes.errorCode, "payload_too_large");
    }
    assert.equal(streamCancelled, true);
    // Must stop immediately upon crossing 64 KiB (5 x 16 KiB = 80 KiB), well before reading all 20 chunks!
    assert.ok(chunksPulled <= 6, `Expected early cancellation <= 6 chunks, read ${chunksPulled}`);

    // Aborted stream during body read -> 499 aborted (NOT 400 invalid_json)
    const abortingStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        const abortErr = new DOMException("The operation was aborted", "AbortError");
        controller.error(abortErr);
      },
    });
    const abortedReq = new NextRequest("http://localhost:3000/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: abortingStream,
      duplex: "half",
    });
    const abortedRes = await generatePost(abortedReq);
    assert.equal(abortedRes.status, 499);
    const abortedJson = (await abortedRes.json()) as { code?: string };
    assert.equal(abortedJson.code, "aborted");

    // Pre-aborted AbortSignal on /api/chat -> 499 aborted
    const ac = new AbortController();
    ac.abort();
    const preAbortedChatReq = new NextRequest("http://localhost:3000/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ city: "Tokyo", basecamp: "Hotel", message: "Hi", history: [] }),
      signal: ac.signal,
    });
    const preAbortedChatRes = await chatPost(preAbortedChatReq);
    assert.equal(preAbortedChatRes.status, 499);
  });

  it("windows chat history to maxChatHistoryTurns and truncates >4000-char replies cleanly", async () => {
    let history: ChatHistoryTurn[] = [];
    const hugeReply = `${"Detailed Tokyo guide 🗼 ".repeat(300)}`;
    assert.ok(hugeReply.length > MAX_CHAT_HISTORY_ENTRY_CHARS);

    // Simulate 25 multi-turn exchanges (50 turns > 30-turn schema cap)
    for (let turn = 1; turn <= 25; turn++) {
      history = appendBoundedChatExchange(
        history,
        `Question ${turn}`,
        turn === 25 ? hugeReply : `Answer ${turn}`
      );
      assert.ok(history.length <= DOMAIN_BOUNDS.maxChatHistoryTurns);
      assert.equal(history[0].role, "user");
      for (const entry of history) {
        for (const part of entry.parts) {
          assert.ok(part.text.length <= MAX_CHAT_HISTORY_ENTRY_CHARS);
        }
      }
    }

    // Oldest turns were dropped; newest exchange is retained cleanly
    assert.equal(history.length, DOMAIN_BOUNDS.maxChatHistoryTurns);
    assert.equal(history[history.length - 2].parts[0].text, "Question 25");
    assert.ok(history[history.length - 1].parts[0].text.length <= MAX_CHAT_HISTORY_ENTRY_CHARS);

    // Leading "model" turn is trimmed when slicing an odd-aligned history
    const oddAligned = boundChatHistory([
      { role: "model", parts: [{ text: "stray leading model" }] },
      { role: "user", parts: [{ text: "hello" }] },
      { role: "model", parts: [{ text: "hi" }] },
    ]);
    assert.equal(oddAligned[0].role, "user");
    assert.equal(oddAligned.length, 2);

    // Final payload passes ChatRequestSchema and runChatPipeline cleanly
    const payload = {
      city: "Tokyo",
      basecamp: "Shinjuku",
      message: "Follow-up #26",
      history,
    };
    const schemaCheck = ChatRequestSchema.safeParse(payload);
    assert.equal(schemaCheck.success, true);

    const pipelineRes = await runChatPipeline(payload, {
      apiKey: "test-key",
      sendMessage: async () => "Still working smoothly!",
    });
    assert.equal(pipelineRes.ok, true);
  });

  it("propagates stageSignal into @google/genai SDK transport abortSignal for generation and chat", async () => {
    const observedSignals: AbortSignal[] = [];

    await withMockFetch(
      async (_input, init) => {
        if (init?.signal) {
          observedSignals.push(init.signal);
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new DOMException("Aborted", "AbortError");
            reject(err);
          });
        });
      },
      async () => {
        const genDeps = createDefaultGenerationDeps("test-key");
        const chatDeps = createDefaultChatDeps("test-key");

        const ac1 = new AbortController();
        const p1 = genDeps.stage1Research("Tokyo itinerary", ac1.signal);
        await new Promise((r) => setTimeout(r, 10));
        ac1.abort();
        await assert.rejects(() => p1);

        const ac2 = new AbortController();
        const p2 = genDeps.stage2Structure("Convert to JSON", ac2.signal);
        await new Promise((r) => setTimeout(r, 10));
        ac2.abort();
        await assert.rejects(() => p2);

        const ac3 = new AbortController();
        const p3 = chatDeps.sendMessage({
          systemInstruction: "Helper",
          history: [],
          message: "Hi",
          signal: ac3.signal,
        });
        await new Promise((r) => setTimeout(r, 10));
        ac3.abort();
        await assert.rejects(() => p3);
      }
    );

    assert.equal(observedSignals.length, 3);
    assert.equal(observedSignals.every((sig) => sig.aborted), true);
  });

  it("enforces STAGE_BUDGET_MS.total, STAGE_BUDGET_MS.validating, DOMAIN_BOUNDS.targetStops, and bracketed Stage 2 prose", async () => {
    // 1. Prompt builders consume DOMAIN_BOUNDS.targetStops dynamically
    assert.ok(buildGroundingPrompt("Paris", "Marais", "culture").includes(`exactly ${DOMAIN_BOUNDS.targetStops} real places`));
    assert.ok(buildJsonPrompt("draft").includes(`exactly ${DOMAIN_BOUNDS.targetStops} objects`));

    // 2. Bracketed preamble prose before Stage 2 JSON succeeds cleanly
    const validStage2Json = JSON.stringify([
      {
        id: 1,
        time: "9:00 AM",
        title: "Louvre Museum",
        description: "Iconic museum.",
        image_keyword: "paris louvre",
        address: "Rue de Rivoli, Paris",
        stops: ["Tuileries"],
        color: "blue",
      },
    ]);
    const bracketedRes = await runGenerationPipeline(
      { city: "Paris", basecamp: "Marais", style: "culture" },
      {
        apiKey: "test-key",
        stage1Research: async () => ({ text: "1. Louvre Museum" }),
        stage2Structure: async () => `Here is your [Paris] itinerary [1]:\n${validStage2Json}`,
        fetchImages: async () => [null],
      }
    );
    assert.equal(bracketedRes.ok, true);

    // 3. Validating stage budget enforced
    const validatingTimeoutRes = await runGenerationPipeline(
      { city: "Paris", basecamp: "Marais", style: "culture" },
      {
        apiKey: "test-key",
        stage1Research: async () => ({ text: "ok" }),
        stage2Structure: async () => validStage2Json,
        fetchImages: async () => [null],
        stageBudgets: { validatingMs: 0 },
      }
    );
    assert.equal(validatingTimeoutRes.ok, false);
    if (!validatingTimeoutRes.ok) {
      assert.equal(validatingTimeoutRes.errorCode, "upstream_timeout");
      assert.deepEqual(validatingTimeoutRes.trace, ["idle", "validating", "failed"]);
    }

    // 4. Total pipeline budget caps cumulative Stage 1 + Stage 2 duration
    const totalTimeoutRes = await runGenerationPipeline(
      { city: "Paris", basecamp: "Marais", style: "culture" },
      {
        apiKey: "test-key",
        stage1Research: async () => {
          await new Promise((r) => setTimeout(r, 30));
          return { text: "1. Louvre" };
        },
        stage2Structure: async (_prompt, signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(new Error("timed out")));
          }),
        fetchImages: async () => [null],
        stageBudgets: { stage1Ms: 200, stage2Ms: 200, totalMs: 50 },
      }
    );
    assert.equal(totalTimeoutRes.ok, false);
    if (!totalTimeoutRes.ok) {
      assert.equal(totalTimeoutRes.errorCode, "upstream_timeout");
      assert.deepEqual(totalTimeoutRes.trace, [
        "idle",
        "validating",
        "researching_stage1",
        "structuring_stage2",
        "failed",
      ]);
    }
  });
});
