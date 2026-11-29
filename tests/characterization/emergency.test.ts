import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getCountryFromCity, getEmergencyInfo } from "@/lib/emergency";

describe("lib/emergency characterization", () => {
  it("resolves known city to country emergency numbers", () => {
    const jp = getEmergencyInfo("Tokyo");
    assert.ok(jp);
    assert.equal(jp.country, "Japan");
    assert.equal(jp.police, "110");
    assert.equal(jp.ambulance, "119");

    const fr = getEmergencyInfo("  Paris  ");
    assert.ok(fr);
    assert.equal(fr.country, "France");
    assert.equal(fr.emergencyNumber, "112");
  });

  it("resolves country names directly and falls back to 112 for unknown destinations", () => {
    const au = getEmergencyInfo("Australia");
    assert.ok(au);
    assert.equal(au.emergencyNumber, "000");

    const unknown = getEmergencyInfo("Atlantis");
    assert.ok(unknown);
    assert.equal(unknown.country, "Unknown");
    assert.equal(unknown.emergencyNumber, "112");
  });

  it("maps cities to capitalized country names", () => {
    assert.equal(getCountryFromCity("Rome"), "Italy");
    assert.equal(getCountryFromCity("Nowhere"), "Unknown");
  });
});
