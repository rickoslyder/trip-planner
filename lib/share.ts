/**
 * Share, URL codec, and export utilities.
 * - XSS-hardened PDF HTML export (entity escaping + strict CSP + isolated Blob tab)
 * - Injection-hardened RFC 5545 ICS calendar export
 * - Versioned, bounded, Zod-validated URL share codec (`v1`)
 */

import {
  escapeHtml,
  escapeIcsText,
  parseTimeOfDay,
  safeJsonParse,
  sanitizeDownloadFilename,
  utf8ByteLength,
} from "@/lib/primitives/safe-json";
import { sanitizeExternalUrl } from "@/lib/primitives/safe-url";
import {
  ALLOWED_DEEPLINK_HOSTS,
  SHARE_CODEC_VERSIONS,
  lookupShareCodecSpec,
} from "@/lib/state/security-policy";
import { SharedTripEnvelopeV1Schema } from "@/lib/validation";
import type { ChecklistItem, ItineraryStep, SharedTripV1, TripStyle } from "@/types";

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const V1_CODEC_SPEC = SHARE_CODEC_VERSIONS[0];

function encodeBase64UrlUtf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeBase64UrlUtf8(token: string, maxDecodedBytes: number): { ok: true; text: string } | { ok: false; error: string } {
  if (!token || !BASE64URL_PATTERN.test(token)) {
    return { ok: false, error: "Malformed share token encoding" };
  }

  const padded = token.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (token.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    return { ok: false, error: "Invalid base64url share payload" };
  }

  if (binary.length > maxDecodedBytes) {
    return { ok: false, error: "Decoded share payload exceeds maximum size" };
  }

  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { ok: true, text };
  } catch {
    return { ok: false, error: "Share payload is not valid UTF-8" };
  }
}

export type EncodeSharedTripResult =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly error: string };

export type DecodeSharedTripResult =
  | { readonly ok: true; readonly trip: SharedTripV1 }
  | { readonly ok: false; readonly error: string };

/**
 * Encode a trip into a versioned, bounded, URL-safe token (`v1.<base64url>`).
 */
export function encodeSharedTrip(payload: {
  city: string;
  basecamp: string;
  style: TripStyle;
  itinerary: ItineraryStep[];
  checklist: ChecklistItem[];
}): EncodeSharedTripResult {
  const envelopeCandidate = {
    v: "v1" as const,
    city: payload.city,
    basecamp: payload.basecamp,
    style: payload.style,
    itinerary: payload.itinerary,
    checklist: payload.checklist,
  };

  const validated = SharedTripEnvelopeV1Schema.safeParse(envelopeCandidate);
  if (!validated.success) {
    return { ok: false, error: "Trip payload is invalid and cannot be encoded" };
  }

  const serialized = JSON.stringify(validated.data);
  if (utf8ByteLength(serialized) > V1_CODEC_SPEC.maxDecodedBytes) {
    return { ok: false, error: "Trip is too large to encode into a shareable link" };
  }

  const token = `v1.${encodeBase64UrlUtf8(serialized)}`;
  if (token.length > V1_CODEC_SPEC.maxEncodedChars) {
    return { ok: false, error: "Encoded share link exceeds maximum length" };
  }

  return { ok: true, token };
}

/**
 * Decode and strictly validate an untrusted share token (`v1.<base64url>`).
 * Enforces version tag allowlist, size bounds, prototype-pollution stripping, and Zod schema validation.
 */
export function decodeSharedTrip(rawToken: string): DecodeSharedTripResult {
  if (typeof rawToken !== "string") {
    return { ok: false, error: "Share token must be a string" };
  }

  const trimmed = rawToken.trim();
  const dotIndex = trimmed.indexOf(".");
  if (dotIndex <= 0) {
    return { ok: false, error: "Missing share token version prefix" };
  }

  const versionTag = trimmed.slice(0, dotIndex);
  const spec = lookupShareCodecSpec(versionTag);
  if (!spec || !spec.supported) {
    return { ok: false, error: "Unsupported share link version" };
  }

  if (trimmed.length > spec.maxEncodedChars) {
    return { ok: false, error: "Share token exceeds maximum allowed length" };
  }

  const encodedBody = trimmed.slice(dotIndex + 1);
  const decoded = decodeBase64UrlUtf8(encodedBody, spec.maxDecodedBytes);
  if (!decoded.ok) {
    return decoded;
  }

  const parsed = safeJsonParse(decoded.text, spec.maxDecodedBytes);
  if (!parsed.ok) {
    return { ok: false, error: "Share payload contains invalid JSON" };
  }

  const validated = SharedTripEnvelopeV1Schema.safeParse(parsed.value);
  if (!validated.success) {
    return { ok: false, error: "Share payload failed schema validation" };
  }

  return { ok: true, trip: validated.data };
}

/**
 * Build a shareable URL containing the encoded trip in the hash fragment (`#trip=...`).
 */
export function buildShareUrl(
  originAndPath: string,
  payload: {
    city: string;
    basecamp: string;
    style: TripStyle;
    itinerary: ItineraryStep[];
    checklist: ChecklistItem[];
  }
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly error: string } {
  const encoded = encodeSharedTrip(payload);
  if (!encoded.ok) return encoded;
  const cleanBase = originAndPath.split("#")[0]?.split("?")[0] ?? "";
  return { ok: true, url: `${cleanBase}#trip=${encoded.token}` };
}

/**
 * Inspect browser `location.search` and `location.hash` for a shared trip token.
 */
export function extractSharedTripFromLocation(
  search: string,
  hash: string
): DecodeSharedTripResult | null {
  const hashClean = hash.startsWith("#") ? hash.slice(1) : hash;
  const hashParams = new URLSearchParams(hashClean);
  const hashToken = hashParams.get("trip");
  if (hashToken !== null) {
    return decodeSharedTrip(hashToken);
  }

  const searchClean = search.startsWith("?") ? search.slice(1) : search;
  const searchParams = new URLSearchParams(searchClean);
  const queryToken = searchParams.get("trip");
  if (queryToken !== null) {
    return decodeSharedTrip(queryToken);
  }

  return null;
}

/**
 * Remove any `trip` parameter from URL search/hash while preserving pathname
 * and unrelated query/fragment values so reloads do not re-import stale links.
 */
export function buildCleanUrlWithoutTripParam(
  pathname: string,
  search: string,
  hash: string
): string {
  const searchParams = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  searchParams.delete("trip");
  const nextSearch = searchParams.toString();

  const hashClean = hash.startsWith("#") ? hash.slice(1) : hash;
  const hashParams = new URLSearchParams(hashClean);
  let nextHash = "";
  if (hashParams.has("trip")) {
    hashParams.delete("trip");
    nextHash = hashParams.toString();
  } else if (hashClean) {
    nextHash = hashClean;
  }

  return `${pathname || "/"}${nextSearch ? `?${nextSearch}` : ""}${nextHash ? `#${nextHash}` : ""}`;
}

/**
 * Generate shareable plain-text version of itinerary.
 */
export function generateShareText(
  city: string,
  basecamp: string,
  itinerary: ItineraryStep[],
  checklist?: ChecklistItem[]
): string {
  let text = `\u2708\uFE0F ${city} Trip Itinerary\n`;
  text += `\u{1F3E8} Base Camp: ${basecamp}\n`;
  text += `\u2500`.repeat(30) + "\n\n";

  itinerary.forEach((stop, index) => {
    text += `${index + 1}. ${stop.time} - ${stop.title}\n`;
    text += `   ${stop.description}\n`;
    text += `   \u{1F4CD} ${stop.address}\n`;
    if (stop.stops && stop.stops.length > 0) {
      text += `   Nearby: ${stop.stops.join(", ")}\n`;
    }
    if (stop.notes) {
      text += `   \u{1F4DD} Notes: ${stop.notes}\n`;
    }
    text += "\n";
  });

  if (checklist && checklist.length > 0) {
    text += `\u2500`.repeat(30) + "\n";
    text += "\u2705 Checklist:\n";
    checklist.forEach((item) => {
      text += `${item.done ? "\u2611\uFE0F" : "\u2610"} ${item.text}\n`;
    });
  }

  text += `\n\u2500`.repeat(30) + "\n";
  text += "Generated with AI Trip Planner";

  return text;
}

/**
 * Copy text to clipboard safely.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Share via Web Share API (mobile-friendly).
 */
export async function shareNative(city: string, text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.share) {
    return false;
  }

  try {
    await navigator.share({
      title: `${city} Trip Itinerary`,
      text,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Generate XSS-safe HTML document for printable PDF export.
 * All dynamic fields are entity-escaped and guarded by a strict CSP meta header.
 */
export function generatePDFHTML(
  city: string,
  basecamp: string,
  itinerary: ItineraryStep[],
  checklist?: ChecklistItem[]
): string {
  const safeCity = escapeHtml(city);
  const safeBasecamp = escapeHtml(basecamp);
  const safeDate = escapeHtml(new Date().toLocaleDateString("en-US"));

  const stopsHtml = itinerary
    .map((stop, index) => {
      const safeTime = escapeHtml(stop.time);
      const safeTitle = escapeHtml(stop.title);
      const safeDescription = escapeHtml(stop.description);
      const safeAddress = escapeHtml(stop.address);
      const nearbyHtml =
        stop.stops && stop.stops.length > 0
          ? `<div class="stop-nearby"><strong>Nearby:</strong> ${escapeHtml(stop.stops.join(", "))}</div>`
          : "";
      const notesHtml = stop.notes
        ? `<div class="stop-notes">\u{1F4DD} ${escapeHtml(stop.notes)}</div>`
        : "";

      return `
    <div class="stop">
      <div class="stop-header">
        <div class="stop-number">${index + 1}</div>
        <span class="stop-time">${safeTime}</span>
      </div>
      <h3 class="stop-title">${safeTitle}</h3>
      <p class="stop-desc">${safeDescription}</p>
      <div class="stop-address">\u{1F4CD} ${safeAddress}</div>
      ${nearbyHtml}
      ${notesHtml}
    </div>`;
    })
    .join("");

  const checklistHtml =
    checklist && checklist.length > 0
      ? `
    <div class="checklist">
      <h2>\u2705 Travel Checklist</h2>
      ${checklist
        .map(
          (item) => `
        <div class="checklist-item">
          <div class="checkbox ${item.done ? "checked" : ""}"></div>
          <span>${escapeHtml(item.text)}</span>
        </div>`
        )
        .join("")}
    </div>`
      : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
  <title>${safeCity} Trip Itinerary</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; padding: 40px; max-width: 800px; margin: 0 auto; color: #1e293b; }
    h1 { font-size: 28px; margin-bottom: 8px; color: #0f172a; }
    .subtitle { color: #64748b; margin-bottom: 24px; font-size: 14px; }
    .basecamp { background: #f1f5f9; padding: 12px 16px; border-radius: 8px; margin-bottom: 32px; }
    .basecamp-label { font-size: 10px; text-transform: uppercase; letter-spacing: 1px; color: #64748b; }
    .basecamp-name { font-weight: 600; font-size: 16px; }
    .stop { margin-bottom: 24px; page-break-inside: avoid; }
    .stop-header { display: flex; align-items: center; gap: 12px; margin-bottom: 8px; }
    .stop-number { width: 32px; height: 32px; background: #3b82f6; color: white; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 14px; }
    .stop-time { background: #e0e7ff; color: #4338ca; padding: 4px 8px; border-radius: 4px; font-size: 12px; font-weight: 600; }
    .stop-title { font-size: 18px; font-weight: 600; margin-bottom: 4px; }
    .stop-desc { color: #475569; font-size: 14px; margin-bottom: 8px; line-height: 1.5; }
    .stop-address { font-size: 12px; color: #64748b; background: #f8fafc; padding: 8px; border-radius: 4px; margin-bottom: 8px; }
    .stop-nearby { font-size: 12px; color: #64748b; }
    .stop-notes { font-size: 12px; color: #7c3aed; background: #f5f3ff; padding: 8px; border-radius: 4px; margin-top: 8px; }
    .checklist { margin-top: 32px; padding-top: 24px; border-top: 2px solid #e2e8f0; }
    .checklist h2 { font-size: 16px; margin-bottom: 12px; }
    .checklist-item { display: flex; align-items: center; gap: 8px; padding: 6px 0; font-size: 14px; }
    .checkbox { width: 16px; height: 16px; border: 2px solid #cbd5e1; border-radius: 4px; }
    .checkbox.checked { background: #3b82f6; border-color: #3b82f6; }
    .print-banner { background: #eff6ff; border: 1px solid #bfdbfe; color: #1e3a8a; padding: 12px 16px; border-radius: 8px; margin-bottom: 24px; font-size: 13px; line-height: 1.5; }
    .print-banner kbd { background: #ffffff; border: 1px solid #93c5fd; border-radius: 4px; padding: 1px 5px; font-family: inherit; font-size: 12px; font-weight: 600; }
    .footer { margin-top: 40px; padding-top: 16px; border-top: 1px solid #e2e8f0; font-size: 11px; color: #94a3b8; text-align: center; }
    @media print {
      body { padding: 20px; }
      .print-banner { display: none; }
      .stop { page-break-inside: avoid; }
    }
  </style>
</head>
<body>
  <div class="print-banner" role="note">
    <strong>Printable Itinerary:</strong> Press <kbd>Ctrl+P</kbd> (or <kbd>&#8984;+P</kbd> on Mac) and select <strong>Save as PDF</strong> to print or save.
  </div>
  <h1>\u2708\uFE0F ${safeCity} Trip</h1>
  <p class="subtitle">AI-Generated Itinerary</p>

  <div class="basecamp">
    <div class="basecamp-label">Base Camp</div>
    <div class="basecamp-name">\u{1F3E8} ${safeBasecamp}</div>
  </div>
  ${stopsHtml}
  ${checklistHtml}

  <div class="footer">
    Generated with AI Trip Planner \u2022 ${safeDate}
  </div>
</body>
</html>`.trim();
}

/**
 * Export itinerary as printable HTML/PDF in an isolated CSP-hardened Blob tab.
 * Uses a transient `<a target="_blank" rel="noopener noreferrer">` click instead of
 * checking `window.open(..., "noopener,noreferrer") !== null` (which per the HTML spec
 * always returns `null` even when the tab opens cleanly).
 */
export function exportToPDF(
  city: string,
  basecamp: string,
  itinerary: ItineraryStep[],
  checklist?: ChecklistItem[]
): boolean {
  if (
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return false;
  }

  const html = generatePDFHTML(city, basecamp, itinerary, checklist);
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const blobUrl = URL.createObjectURL(blob);

  try {
    const link = document.createElement("a");
    link.href = blobUrl;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    const revokeTimer = setTimeout(() => {
      URL.revokeObjectURL(blobUrl);
    }, 60_000);
    if (
      typeof revokeTimer === "object" &&
      revokeTimer !== null &&
      "unref" in revokeTimer &&
      typeof revokeTimer.unref === "function"
    ) {
      revokeTimer.unref();
    }

    return true;
  } catch {
    URL.revokeObjectURL(blobUrl);
    return false;
  }
}

function buildStopWindow(stop: ItineraryStep, tripDate: Date): { startDate: Date; endDate: Date } {
  const { hours, minutes } = parseTimeOfDay(stop.time);
  const baseDate = Number.isNaN(tripDate.getTime()) ? new Date() : tripDate;

  const startDate = new Date(baseDate);
  startDate.setHours(hours, minutes, 0, 0);

  const endDate = new Date(startDate);
  endDate.setHours(startDate.getHours() + 2);

  return { startDate, endDate };
}

/**
 * Generate Google Calendar link for a stop.
 */
export function getGoogleCalendarLink(
  stop: ItineraryStep,
  tripDate: Date,
  city: string
): string {
  const { startDate, endDate } = buildStopWindow(stop, tripDate);
  const formatDate = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: `${stop.title} - ${city} Trip`,
    dates: `${formatDate(startDate)}/${formatDate(endDate)}`,
    details: `${stop.description}\n\nAddress: ${stop.address}`,
    location: stop.address,
  });

  return (
    sanitizeExternalUrl(`https://calendar.google.com/calendar/render?${params.toString()}`, {
      allowedHosts: ALLOWED_DEEPLINK_HOSTS,
      allowHttp: false,
      context: "external_link",
    }) ?? "https://calendar.google.com"
  );
}

const ICS_ENCODER = new TextEncoder();

/**
 * Fold an RFC 5545 content line at <= 75 UTF-8 octets using `\r\n ` continuations,
 * never splitting multi-byte Unicode code points mid-sequence.
 */
export function foldIcsLine(line: string, maxOctets = 75): string {
  if (ICS_ENCODER.encode(line).byteLength <= maxOctets) {
    return line;
  }

  const segments: string[] = [];
  let current = "";
  let currentOctets = 0;
  let limit = maxOctets;

  for (const char of line) {
    const charOctets = ICS_ENCODER.encode(char).byteLength;
    if (current.length > 0 && currentOctets + charOctets > limit) {
      segments.push(current);
      current = char;
      currentOctets = charOctets;
      // Continuation lines include a leading single space (1 octet)
      limit = Math.max(1, maxOctets - 1);
    } else {
      current += char;
      currentOctets += charOctets;
    }
  }

  if (current.length > 0) {
    segments.push(current);
  }

  return segments.join("\r\n ");
}

function computeTripUidHash(
  city: string,
  dateKey: string,
  itinerary: readonly ItineraryStep[]
): string {
  const material = [
    city.trim().toLowerCase(),
    dateKey,
    ...itinerary.map((stop) => `${stop.id}:${stop.time}:${stop.title}:${stop.address}`),
  ].join("|");

  // Deterministic 32-bit FNV-1a hash so re-exporting the same trip keeps stable UIDs
  // while distinct trips/dates produce non-colliding UIDs.
  let hash = 0x811c9dc5;
  const bytes = ICS_ENCODER.encode(material);
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * Generate RFC 5545 compliant ICS file content for calendar import
 * (unique trip-scoped UIDs, <=75-octet UTF-8 folding, and trailing CRLF).
 */
export function generateICSFile(
  city: string,
  itinerary: ItineraryStep[],
  tripDate: Date
): string {
  const formatICSDate = (d: Date) =>
    d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const safeBaseDate = Number.isNaN(tripDate.getTime()) ? new Date() : tripDate;
  const dateKey = safeBaseDate.toISOString().slice(0, 10).replace(/-/g, "");
  const citySlug = sanitizeDownloadFilename(city, "trip").slice(0, 24);
  const tripHash = computeTripUidHash(city, dateKey, itinerary);
  const stamp = formatICSDate(new Date());

  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//AI Trip Planner//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText(`${city} Trip`)}`,
  ];

  itinerary.forEach((stop, index) => {
    const { startDate, endDate } = buildStopWindow(stop, safeBaseDate);
    lines.push(
      "BEGIN:VEVENT",
      `UID:trip-${citySlug}-${dateKey}-${tripHash}-stop-${stop.id}-${index + 1}@trip-planner.local`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${formatICSDate(startDate)}`,
      `DTEND:${formatICSDate(endDate)}`,
      `SUMMARY:${escapeIcsText(stop.title)}`,
      `DESCRIPTION:${escapeIcsText(stop.description)}`,
      `LOCATION:${escapeIcsText(stop.address)}`,
      "END:VEVENT"
    );
  });

  lines.push("END:VCALENDAR");
  return `${lines.map((line) => foldIcsLine(line)).join("\r\n")}\r\n`;
}

/**
 * Download ICS file with sanitized filename.
 */
export function downloadICSFile(city: string, itinerary: ItineraryStep[], tripDate: Date): void {
  if (typeof document === "undefined") return;

  const ics = generateICSFile(city, itinerary, tripDate);
  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);

  const a = document.createElement("a");
  a.href = url;
  a.download = `${sanitizeDownloadFilename(city, "trip")}-trip.ics`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
