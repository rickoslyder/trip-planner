import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clearCurrencyCache,
  convertCurrency,
  formatCurrency,
  getCurrencyForCity,
  getCurrencyInfo,
} from "@/lib/currency";
import {
  getAppleMapsLink,
  getGoogleMapsLink,
  getGoogleMapsSearchLink,
  getLyftLink,
  getUberLink,
  getWazeLink,
} from "@/lib/deeplinks";
import { getCountryFromCity, getEmergencyInfo } from "@/lib/emergency";
import { fetchExternalJson, fetchInternalJson } from "@/lib/primitives/http";
import {
  escapeHtml,
  escapeIcsText,
  extractBalancedJsonArray,
  formatForecastWeekday,
  parseTimeOfDay,
  safeJsonParse,
  sanitizeDownloadFilename,
  utf8ByteLength,
} from "@/lib/primitives/safe-json";
import {
  isValidCoordinate,
  resolveBadgeColor,
  sanitizeCssHexColor,
  sanitizeExternalUrl,
  sanitizeImageUrl,
  sanitizeTelHref,
} from "@/lib/primitives/safe-url";
import {
  buildCleanUrlWithoutTripParam,
  exportToPDF,
  foldIcsLine,
  generateICSFile,
  generatePDFHTML,
} from "@/lib/share";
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

  it("rejects HTTP 3xx redirects, non-canonical hosts, non-default HTTPS ports, and cancels oversized bodies", async () => {
    // 1. Canonical ALLOWED_EXTERNAL_FETCH_HOSTS cannot be bypassed by caller options
    let fetchInvoked = false;
    await withMockFetch(
      async () => {
        fetchInvoked = true;
        return new Response("{}", { status: 200 });
      },
      async () => {
        const res = await fetchExternalJson("https://evil.example/data", {
          allowedHosts: ["evil.example"],
        });
        assert.equal(res.ok, false);
        if (!res.ok) assert.equal(res.kind, "disallowed_host");
        assert.equal(fetchInvoked, false);

        // Empty allowedHosts must fail closed, never open
        const emptyAllowed = await fetchExternalJson("https://api.pexels.com/v1/search?query=tokyo", {
          allowedHosts: [],
        });
        assert.equal(emptyAllowed.ok, false);
        if (!emptyAllowed.ok) assert.equal(emptyAllowed.kind, "disallowed_host");
        assert.equal(fetchInvoked, false);
      }
    );

    // 2. Non-default HTTPS ports rejected; default :443 allowed
    assert.equal(sanitizeImageUrl("https://images.pexels.com:8443/photos/1.jpg"), undefined);
    assert.equal(
      sanitizeImageUrl("https://images.pexels.com:443/photos/1.jpg"),
      "https://images.pexels.com/photos/1.jpg"
    );
    assert.equal(
      sanitizeExternalUrl("https://api.pexels.com:9999/v1/search", {
        allowedHosts: ["api.pexels.com"],
        allowHttp: false,
        context: "external_fetch",
      }),
      null
    );
    await withMockFetch(
      async () => {
        fetchInvoked = true;
        return new Response("{}", { status: 200 });
      },
      async () => {
        const portBlocked = await fetchExternalJson("https://api.pexels.com:8443/v1/search", {
          allowedHosts: ["api.pexels.com"],
        });
        assert.equal(portBlocked.ok, false);
        if (!portBlocked.ok) assert.equal(portBlocked.kind, "invalid_url");
        assert.equal(fetchInvoked, false);
      }
    );

    // 3. Redirects set to manual and 3xx responses rejected + body cancelled
    let capturedRedirect: RequestRedirect | undefined;
    let redirectBodyCancelled = false;
    await withMockFetch(
      async (_input, init) => {
        capturedRedirect = init?.redirect;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.enqueue(new TextEncoder().encode("redirect body"));
          },
          cancel() {
            redirectBodyCancelled = true;
          },
        });
        return new Response(stream, {
          status: 302,
          headers: { Location: "http://127.0.0.1/latest/meta-data/" },
        });
      },
      async () => {
        const res = await fetchExternalJson("https://api.pexels.com/v1/search?query=tokyo", {
          allowedHosts: ["api.pexels.com"],
        });
        assert.equal(capturedRedirect, "manual");
        assert.equal(res.ok, false);
        if (!res.ok) assert.equal(res.kind, "redirect_blocked");
        assert.equal(redirectBodyCancelled, true);
      }
    );

    // 4. Oversized Content-Length cancels response.body immediately
    let oversizedCancelled = false;
    await withMockFetch(
      async () => {
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.enqueue(new Uint8Array(1024));
          },
          cancel() {
            oversizedCancelled = true;
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Length": "999999" },
        });
      },
      async () => {
        const res = await fetchExternalJson("https://api.pexels.com/v1/search?query=big", {
          allowedHosts: ["api.pexels.com"],
          maxBytes: 512,
        });
        assert.equal(res.ok, false);
        if (!res.ok) assert.equal(res.kind, "response_too_large");
        assert.equal(oversizedCancelled, true);
      }
    );
  });

  it("exports printable PDF via transient noopener anchor without false popup errors and shows print banner", () => {
    // SSR guard
    assert.equal(exportToPDF("Paris", "Marais", []), false);

    const sample: ItineraryStep[] = [
      {
        id: 1,
        time: "9:00 AM",
        title: "Louvre",
        description: "Museum",
        image_keyword: "paris louvre",
        address: "Rue de Rivoli",
        stops: [],
        color: "blue",
      },
    ];

    const html = generatePDFHTML("Paris", "Marais", sample);
    assert.match(html, /class="print-banner"/);
    assert.match(html, /Ctrl\+P/);
    assert.match(html, /\.print-banner\s*\{\s*display:\s*none;\s*\}/);
    assert.match(html, /Content-Security-Policy/);

    const createdAnchors: Array<{
      href: string;
      target: string;
      rel: string;
      style: { display: string };
      clicked: boolean;
      appended: boolean;
      removed: boolean;
      click: () => void;
    }> = [];

    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document");
    const prevCreateObjectURL = URL.createObjectURL;
    const prevRevokeObjectURL = URL.revokeObjectURL;

    URL.createObjectURL = () => "blob:https://trip-planner.example/pdf-test";
    URL.revokeObjectURL = () => undefined;

    Object.defineProperty(globalThis, "document", {
      configurable: true,
      writable: true,
      value: {
        createElement: (tag: string) => {
          assert.equal(tag, "a");
          const anchor = {
            href: "",
            target: "",
            rel: "",
            style: { display: "" },
            clicked: false,
            appended: false,
            removed: false,
            click() {
              anchor.clicked = true;
            },
          };
          createdAnchors.push(anchor);
          return anchor;
        },
        body: {
          appendChild: (node: { appended: boolean }) => {
            node.appended = true;
            return node;
          },
          removeChild: (node: { removed: boolean }) => {
            node.removed = true;
            return node;
          },
        },
      },
    });

    try {
      const ok = exportToPDF("Paris", "Marais", sample);
      assert.equal(ok, true);
      assert.equal(createdAnchors.length, 1);
      assert.equal(createdAnchors[0].href, "blob:https://trip-planner.example/pdf-test");
      assert.equal(createdAnchors[0].target, "_blank");
      assert.equal(createdAnchors[0].rel, "noopener noreferrer");
      assert.equal(createdAnchors[0].appended, true);
      assert.equal(createdAnchors[0].clicked, true);
      assert.equal(createdAnchors[0].removed, true);
    } finally {
      URL.createObjectURL = prevCreateObjectURL;
      URL.revokeObjectURL = prevRevokeObjectURL;
      if (prevDoc) {
        Object.defineProperty(globalThis, "document", prevDoc);
      } else {
        delete (globalThis as { document?: unknown }).document;
      }
    }
  });

  it("guards Object.prototype keys across emergency, currency, and badge color lookups", async () => {
    const hostileKeys = ["constructor", "__proto__", "toString", "valueOf", "hasOwnProperty"];

    for (const key of hostileKeys) {
      const em = getEmergencyInfo(key);
      assert.ok(em);
      assert.equal(em.country, "Unknown");
      assert.equal(em.emergencyNumber, "112");

      assert.equal(getCountryFromCity(key), "Unknown");
      assert.equal(getCurrencyForCity(key), "USD");
      assert.equal(formatCurrency(25, key), "25.00");

      const badge = resolveBadgeColor(key);
      assert.equal(badge.className, "bg-blue-600");
      assert.equal(badge.hexColor, undefined);
    }

    clearCurrencyCache();
    await withMockFetch(
      async () => new Response(JSON.stringify({ rates: { USD: 1, EUR: 0.9 } }), { status: 200 }),
      async () => {
        const info = await getCurrencyInfo("constructor");
        assert.ok(info);
        assert.equal(info.code, "USD");
        assert.equal(info.rate, 1);

        const converted = await convertCurrency(10, "constructor", "__proto__");
        assert.equal(converted, 10);
      }
    );
  });

  it("extracts valid JSON arrays even when preamble prose contains bracketed text or footnotes", () => {
    assert.equal(
      extractBalancedJsonArray('Here is your [Paris] itinerary:\n[{"id":1,"title":"Louvre"}]'),
      '[{"id":1,"title":"Louvre"}]'
    );
    assert.equal(
      extractBalancedJsonArray('[Note: approximate times]\n[{"id":1,"title":"Tower"}]'),
      '[{"id":1,"title":"Tower"}]'
    );
    assert.equal(
      extractBalancedJsonArray('[1] Based on Google Maps:\n[{"id":1,"title":"Cafe"}]'),
      '[{"id":1,"title":"Cafe"}]'
    );
    assert.equal(
      extractBalancedJsonArray('Unclosed [ bracket in note\n[{"id":1,"title":"Park"}]'),
      '[{"id":1,"title":"Park"}]'
    );
    assert.equal(extractBalancedJsonArray("Only [non-json prose] here"), null);
  });

  it("emits RFC 5545 compliant ICS with unique trip UIDs, <=75-octet UTF-8 folding, and trailing CRLF", () => {
    const longStep: ItineraryStep = {
      id: 1,
      time: "Day 1 - 9:00 AM",
      title: "Senso-ji Temple 浅草寺 — Historic Morning Exploration Tour Around Asakusa District",
      description:
        "Visit Tokyo's oldest Buddhist temple ✈️ 東京観光スポット with traditional shops along Nakamise Street. ".repeat(
          3
        ),
      image_keyword: "tokyo temple",
      address: "2-3-1 Asakusa, Taito City, Tokyo 111-0032, Japan — Main Kaminarimon Entrance Gate",
      stops: [],
      color: "blue",
    };

    const icsParis = generateICSFile("Paris", [longStep], new Date("2026-06-15T00:00:00Z"));
    const icsTokyo = generateICSFile("Tokyo", [longStep], new Date("2026-06-15T00:00:00Z"));
    const icsTokyoOtherDay = generateICSFile("Tokyo", [longStep], new Date("2026-06-20T00:00:00Z"));

    assert.equal(icsParis.endsWith("\r\n"), true);
    assert.equal(icsTokyo.endsWith("\r\n"), true);

    const extractUid = (ics: string) =>
      ics
        .replace(/\r\n /g, "")
        .split("\r\n")
        .find((l) => l.startsWith("UID:"));

    const uidParis = extractUid(icsParis);
    const uidTokyo = extractUid(icsTokyo);
    const uidTokyoOtherDay = extractUid(icsTokyoOtherDay);
    assert.ok(uidParis && uidTokyo && uidTokyoOtherDay);
    assert.notEqual(uidParis, uidTokyo);
    assert.notEqual(uidTokyo, uidTokyoOtherDay);

    for (const line of icsTokyo.split("\r\n")) {
      assert.ok(
        utf8ByteLength(line) <= 75,
        `ICS line exceeded 75 UTF-8 octets (${utf8ByteLength(line)}): ${line}`
      );
    }

    const folded = foldIcsLine(`DESCRIPTION:${"東京✈️".repeat(30)}`);
    for (const seg of folded.split("\r\n")) {
      assert.ok(utf8ByteLength(seg) <= 75);
    }
    assert.equal(folded.replace(/\r\n /g, ""), `DESCRIPTION:${"東京✈️".repeat(30)}`);
  });

  it("clears stale trip URL params cleanly and tightens parseTimeOfDay against leading non-time digits", () => {
    assert.equal(buildCleanUrlWithoutTripParam("/", "", "#trip=v1.abc"), "/");
    assert.equal(buildCleanUrlWithoutTripParam("/plan", "?trip=v1.abc&lang=en", "#trip=v1.def"), "/plan?lang=en");
    assert.equal(buildCleanUrlWithoutTripParam("/plan", "?lang=en", "#section"), "/plan?lang=en#section");

    assert.deepEqual(parseTimeOfDay("Day 1 - 9:00 AM"), { hours: 9, minutes: 0 });
    assert.deepEqual(parseTimeOfDay("Day 2 - 2:30 PM"), { hours: 14, minutes: 30 });
    assert.deepEqual(parseTimeOfDay("Day 3 - 8 PM"), { hours: 20, minutes: 0 });
    assert.deepEqual(parseTimeOfDay("Stop 2 at 14:15"), { hours: 14, minutes: 15 });
    assert.deepEqual(parseTimeOfDay("Day 1"), { hours: 9, minutes: 0 });
    assert.deepEqual(parseTimeOfDay("14"), { hours: 14, minutes: 0 });
  });
});
