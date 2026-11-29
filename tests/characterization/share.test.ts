import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  generateICSFile,
  generatePDFHTML,
  generateShareText,
  getGoogleCalendarLink,
} from "@/lib/share";
import type { ChecklistItem, ItineraryStep } from "@/types";

const sampleItinerary: ItineraryStep[] = [
  {
    id: 1,
    time: "9:00 AM",
    title: "Louvre Museum",
    description: "World famous art museum.",
    image_keyword: "paris louvre",
    address: "Rue de Rivoli, 75001 Paris",
    stops: ["Tuileries Garden"],
    color: "blue",
    notes: "Book tickets ahead",
  },
  {
    id: 2,
    time: "2:30 PM",
    title: "Eiffel Tower",
    description: "Iconic iron lattice tower.",
    image_keyword: "paris eiffel tower",
    address: "Champ de Mars, 75007 Paris",
    stops: [],
    color: "orange",
  },
];

const sampleChecklist: ChecklistItem[] = [
  { id: 1, text: "Passport", done: true },
  { id: 2, text: "Power adapter", done: false },
];

describe("lib/share characterization", () => {
  it("generates formatted share text with itinerary and checklist", () => {
    const text = generateShareText("Paris", "Hotel Le Marais", sampleItinerary, sampleChecklist);
    assert.match(text, /Paris Trip Itinerary/);
    assert.match(text, /Base Camp: Hotel Le Marais/);
    assert.match(text, /1\. 9:00 AM - Louvre Museum/);
    assert.match(text, /Notes: Book tickets ahead/);
    assert.match(text, /Passport/);
    assert.match(text, /Power adapter/);
  });

  it("generates printable HTML containing trip details", () => {
    const html = generatePDFHTML("Paris", "Hotel Le Marais", sampleItinerary, sampleChecklist);
    assert.match(html, /<!DOCTYPE html>/);
    assert.match(html, /Louvre Museum/);
    assert.match(html, /Hotel Le Marais/);
    assert.match(html, /Travel Checklist/);
  });

  it("generates Google Calendar link and ICS calendar payload", () => {
    const tripDate = new Date("2026-06-15T00:00:00Z");
    const calUrl = new URL(getGoogleCalendarLink(sampleItinerary[0], tripDate, "Paris"));
    assert.equal(calUrl.origin, "https://calendar.google.com");
    assert.equal(calUrl.searchParams.get("action"), "TEMPLATE");
    assert.equal(calUrl.searchParams.get("text"), "Louvre Museum - Paris Trip");

    const ics = generateICSFile("Paris", sampleItinerary, tripDate);
    assert.match(ics, /BEGIN:VCALENDAR/);
    assert.match(ics, /BEGIN:VEVENT/);
    assert.match(ics, /SUMMARY:Louvre Museum/);
    assert.match(ics, /SUMMARY:Eiffel Tower/);
    assert.match(ics, /END:VCALENDAR/);
  });
});
