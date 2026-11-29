import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getAppleMapsLink,
  getGoogleMapsLink,
  getGoogleMapsSearchLink,
  getLyftLink,
  getUberLink,
  getWazeLink,
} from "@/lib/deeplinks";
import { fetchExternalJson, fetchInternalJson } from "@/lib/primitives/http";
import {
  escapeHtml,
  escapeIcsText,
  extractBalancedJsonArray,
  formatForecastWeekday,
  parseTimeOfDay,
  safeJsonParse,
  sanitizeDownloadFilename,
} from "@/lib/primitives/safe-json";
import {
  isValidCoordinate,
  sanitizeCssHexColor,
  sanitizeExternalUrl,
  sanitizeImageUrl,
  sanitizeTelHref,
} from "@/lib/primitives/safe-url";
import { generateICSFile, generatePDFHTML } from "@/lib/share";
import { withMockFetch } from "@/tests/helpers/mocks";
import type { ItineraryStep } from "@/types";

describe("Layer-0 security & sanitization primitives", () => {
  it("blocks dangerous URL schemes, credentials, control chars, and disallowed hosts", () => {
    const blockedUrls = [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(document.cookie)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "blob:https://trip-planner.example/uuid",
      "https://user:pass@m.uber.com/ul/",
      "https://m.uber.com/ul/\r\nX-Injected: true",
      "http://169.254.169.254/latest/meta-data/",
      `https://m.uber.com/${"a".repeat(2100)}`,
    ];

    for (const bad of blockedUrls) {
      assert.equal(
        sanitizeExternalUrl(bad, { allowedHosts: ["m.uber.com"], allowHttp: false }),
        null,
        `Expected URL to be blocked: ${bad}`
      );
    }

    assert.equal(
      sanitizeExternalUrl("https://m.uber.com/ul/?action=setPickup", {
        allowedHosts: ["m.uber.com"],
        allowHttp: false,
      }),
      "https://m.uber.com/ul/?action=setPickup"
    );
  });

  it("restricts image URLs strictly to HTTPS images.pexels.com", () => {
    assert.equal(
      sanitizeImageUrl("https://images.pexels.com/photos/123/test.jpeg"),
      "https://images.pexels.com/photos/123/test.jpeg"
    );
    assert.equal(sanitizeImageUrl("http://images.pexels.com/photos/123/test.jpeg"), undefined);
    assert.equal(sanitizeImageUrl("https://evil.example/tracker.png"), undefined);
    assert.equal(sanitizeImageUrl("javascript:alert(1)"), undefined);
    assert.equal(sanitizeImageUrl("data:image/svg+xml,<svg onload=alert(1)>"), undefined);
  });

  it("validates tel hrefs, hex colors, and zero-valued WGS-84 coordinates", () => {
    assert.equal(sanitizeTelHref("911"), "tel:911");
    assert.equal(sanitizeTelHref("+1 (555) 123-4567"), "tel:+1555123-4567");
    assert.equal(sanitizeTelHref("javascript:alert(1)"), null);
    assert.equal(sanitizeTelHref("911;evil=1"), null);

    assert.equal(sanitizeCssHexColor("#abc"), "#abc");
    assert.equal(sanitizeCssHexColor("#1a2B3c"), "#1a2B3c");
    assert.equal(sanitizeCssHexColor("#1234; background:url(javascript:1)"), null);

    // Equator (0 lat) and Prime Meridian (0 lng) must be accepted!
    assert.equal(isValidCoordinate(0, 0), true);
    assert.equal(isValidCoordinate(91, 0), false);
    assert.equal(isValidCoordinate(0, -181), false);
    assert.equal(isValidCoordinate(Number.NaN, 10), false);

    const equatorGmaps = new URL(getGoogleMapsLink({ address: "Quito", lat: 0, lng: -78.4678 }));
    assert.equal(equatorGmaps.searchParams.get("destination"), "0,-78.4678");

    const meridianUber = new URL(getUberLink({ address: "Greenwich", lat: 51.4779, lng: 0 }));
    assert.equal(meridianUber.searchParams.get("dropoff[longitude]"), "0");

    assert.equal(new URL(getLyftLink({ address: "Zero", lat: 0, lng: 0 })).origin, "https://lyft.com");
    assert.equal(new URL(getAppleMapsLink({ address: "Zero", lat: 0, lng: 0 })).searchParams.get("daddr"), "0,0");
    assert.equal(new URL(getWazeLink({ address: "Zero", lat: 0, lng: 0 })).searchParams.get("ll"), "0,0");
    assert.equal(new URL(getGoogleMapsSearchLink("Shinjuku Hotel")).searchParams.get("query"), "Shinjuku Hotel");
  });

  it("enforces host allowlist, size limits, timeouts, and prototype-safe parsing in fetchExternalJson", async () => {
    let fetchCalled = false;
    await withMockFetch(
      async () => {
        fetchCalled = true;
        return new Response("{}");
      },
      async () => {
        const blocked = await fetchExternalJson("https://evil.internal/secret", {
          allowedHosts: ["api.pexels.com"],
        });
        assert.equal(blocked.ok, false);
        if (!blocked.ok) assert.equal(blocked.kind, "disallowed_host");
        assert.equal(fetchCalled, false);

        const badInternal = await fetchInternalJson("//evil.example/api/generate");
        assert.equal(badInternal.ok, false);
        if (!badInternal.ok) assert.equal(badInternal.kind, "invalid_url");
        assert.equal(fetchCalled, false);
      }
    );

    // Oversized response byte cap
    await withMockFetch(
      async () => new Response(JSON.stringify({ blob: "x".repeat(4096) }), { status: 200 }),
      async () => {
        const res = await fetchExternalJson("https://api.pexels.com/v1/search?query=tokyo", {
          allowedHosts: ["api.pexels.com"],
          maxBytes: 512,
        });
        assert.equal(res.ok, false);
        if (!res.ok) assert.equal(res.kind, "response_too_large");
      }
    );

    // Timeout enforcement
    await withMockFetch(
      async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
      async () => {
        const res = await fetchExternalJson("https://api.pexels.com/v1/search?query=slow", {
          allowedHosts: ["api.pexels.com"],
          timeoutMs: 30,
        });
        assert.equal(res.ok, false);
        if (!res.ok) assert.equal(res.kind, "timeout");
      }
    );
  });

  it("strips prototype-polluting keys and extracts balanced JSON arrays safely", () => {
    const raw = '{"__proto__":{"polluted":true},"constructor":{"bad":1},"ok":42}';
    const parsed = safeJsonParse(raw);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(Reflect.get(Object.prototype, "polluted"), undefined);
      assert.equal(Object.prototype.hasOwnProperty.call(parsed.value, "__proto__"), false);
      assert.equal(Object.prototype.hasOwnProperty.call(parsed.value, "constructor"), false);
      assert.equal((parsed.value as { ok: number }).ok, 42);
    }

    const messy = 'Here is your plan: [{"title": "Stop [1]", "nested": [1, 2]}] trailing text [ignored]';
    assert.equal(extractBalancedJsonArray(messy), '[{"title": "Stop [1]", "nested": [1, 2]}]');

    assert.equal(parseTimeOfDay("12:00 AM").hours, 0);
    assert.equal(parseTimeOfDay("12:30 PM").hours, 12);
    assert.equal(parseTimeOfDay("11:45 PM").hours, 23);
    assert.equal(parseTimeOfDay("garbage").hours, 9);
    assert.equal(formatForecastWeekday("2026-06-15"), "Mon");
    assert.equal(sanitizeDownloadFilename("../../etc/passwd"), "etc-passwd");
  });

  it("neutralizes XSS in PDF HTML and CRLF/property injection in ICS exports", () => {
    const hostileStep: ItineraryStep = {
      id: 1,
      time: '9:00 AM"><script>alert(1)</script>',
      title: '<img src=x onerror="alert(2)">Museum',
      description: "Line1\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\n<script>evil()</script>",
      image_keyword: "museum",
      address: "123 St; Evil, Addr\nEND:VEVENT",
      stops: ['<svg onload="alert(3)">'],
      color: "blue",
      notes: "<b>bold</b> & 'quote'",
    };

    const html = generatePDFHTML('<script>x()</script>Paris', '"Base" & <Camp>', [hostileStep], [
      { id: 1, text: '<iframe src="javascript:alert(1)">', done: true },
    ]);

    assert.match(html, /Content-Security-Policy/);
    assert.equal(html.includes("<script>"), false);
    assert.equal(html.includes("<img "), false);
    assert.equal(html.includes("<svg "), false);
    assert.equal(html.includes("<iframe "), false);
    assert.ok(html.includes(escapeHtml('<script>x()</script>Paris')));

    const ics = generateICSFile("Paris\r\nX-EVIL:1", [hostileStep], new Date("2026-06-15T00:00:00Z"));
    // No injected BEGIN:VALARM or X-EVIL property on its own line
    const lines = ics.split("\r\n");
    assert.equal(lines.some((line) => line.startsWith("BEGIN:VALARM")), false);
    assert.equal(lines.some((line) => line.startsWith("X-EVIL:")), false);
    assert.equal(lines.some((line) => line.startsWith("UID:")), true);
    assert.equal(escapeIcsText("a;b,c\\d\r\ne"), "a\\;b\\,c\\\\d\\ne");
  });
});
