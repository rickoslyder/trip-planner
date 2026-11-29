import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  fetchWeather,
  getCoordinates,
  getLocalTime,
  getTimeDifference,
  getTimezone,
} from "@/lib/weather";
import { jsonResponse, withMockFetch } from "@/tests/helpers/mocks";

describe("lib/weather characterization", () => {
  it("geocodes a city and fetches 5-day weather forecast", async () => {
    await withMockFetch(
      async (input) => {
        const url = String(input);
        if (url.includes("geocoding-api.open-meteo.com")) {
          return jsonResponse({
            results: [
              {
                latitude: 35.6895,
                longitude: 139.6917,
                name: "Tokyo",
                country: "Japan",
                timezone: "Asia/Tokyo",
              },
            ],
          });
        }
        return jsonResponse({
          current: {
            temperature_2m: 21.6,
            relative_humidity_2m: 60,
            weather_code: 0,
            wind_speed_10m: 11.4,
          },
          daily: {
            time: ["2026-06-01", "2026-06-02"],
            temperature_2m_max: [25.2, 24.1],
            temperature_2m_min: [17.4, 16.8],
            weather_code: [0, 61],
          },
        });
      },
      async () => {
        const coords = await getCoordinates("Tokyo");
        assert.ok(coords);
        assert.equal(coords.timezone, "Asia/Tokyo");

        const weather = await fetchWeather("Tokyo");
        assert.ok(weather);
        assert.equal(weather.temperature, 22);
        assert.equal(weather.condition, "Clear sky");
        assert.equal(weather.forecast.length, 2);
        assert.equal(weather.forecast[1].condition, "Light rain");

        const tz = await getTimezone("Tokyo");
        assert.equal(tz, "Asia/Tokyo");
      }
    );
  });

  it("formats local time and handles invalid timezone safely", () => {
    assert.ok(getLocalTime("UTC").length > 0);
    assert.equal(getLocalTime("Invalid/Zone_XYZ"), "");
    assert.equal(getTimeDifference("Invalid/Zone_XYZ"), "");
  });
});
