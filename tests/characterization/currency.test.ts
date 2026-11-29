import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  convertCurrency,
  formatCurrency,
  getCurrencyForCity,
  getCurrencyInfo,
} from "@/lib/currency";
import { jsonResponse, withMockFetch } from "@/tests/helpers/mocks";

describe("lib/currency characterization", () => {
  it("resolves city currency codes with USD fallback", () => {
    assert.equal(getCurrencyForCity("Tokyo"), "JPY");
    assert.equal(getCurrencyForCity("  paris "), "EUR");
    assert.equal(getCurrencyForCity("London"), "GBP");
    assert.equal(getCurrencyForCity("Unknown City XYZ"), "USD");
  });

  it("formats zero-decimal and two-decimal currencies", () => {
    assert.equal(formatCurrency(1500, "JPY"), "¥1,500");
    assert.equal(formatCurrency(12.5, "USD"), "$12.50");
    assert.equal(formatCurrency(100, "EUR"), "€100.00");
  });

  it("fetches rates and converts currency using mocked upstream", async () => {
    await withMockFetch(
      async () =>
        jsonResponse({
          rates: { USD: 1, JPY: 150, EUR: 0.9 },
        }),
      async () => {
        const info = await getCurrencyInfo("Tokyo");
        assert.ok(info);
        assert.equal(info.code, "JPY");
        assert.equal(info.rate, 150);

        const converted = await convertCurrency(10, "USD", "JPY");
        assert.equal(converted, 1500);
      }
    );
  });
});
