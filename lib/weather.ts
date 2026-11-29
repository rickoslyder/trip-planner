/**
 * Weather utilities using Open-Meteo API (free, no API key required)
 * routed through Layer-0 HTTP guard + strict Zod response validation.
 */

import { z } from "zod";
import { fetchExternalJson } from "@/lib/primitives/http";
import { EXTERNAL_FETCH_HOST_GROUPS } from "@/lib/state/security-policy";
import type { WeatherData } from "@/types";

const GEOCODING_ALLOWED_HOSTS = EXTERNAL_FETCH_HOST_GROUPS.openMeteoGeocoding;
const FORECAST_ALLOWED_HOSTS = EXTERNAL_FETCH_HOST_GROUPS.openMeteoForecast;
const WEATHER_TIMEOUT_MS = 8000;
const WEATHER_MAX_BYTES = 128 * 1024;

export interface GeocodingResult {
  latitude: number;
  longitude: number;
  name: string;
  country: string;
  timezone: string;
}

const GeocodingResponseSchema = z.object({
  results: z
    .array(
      z.object({
        latitude: z.number().finite(),
        longitude: z.number().finite(),
        name: z.string(),
        country: z.string().default(""),
        timezone: z.string().default(""),
      })
    )
    .optional(),
});

const OpenMeteoResponseSchema = z.object({
  current: z.object({
    temperature_2m: z.number().finite(),
    relative_humidity_2m: z.number().finite(),
    weather_code: z.number().int(),
    wind_speed_10m: z.number().finite(),
  }),
  daily: z.object({
    time: z.array(z.string()),
    temperature_2m_max: z.array(z.number().finite()),
    temperature_2m_min: z.array(z.number().finite()),
    weather_code: z.array(z.number().int()),
  }),
});

// Weather code to condition mapping
const WEATHER_CODES: Record<number, { condition: string; icon: string }> = {
  0: { condition: "Clear sky", icon: "sun" },
  1: { condition: "Mainly clear", icon: "sun" },
  2: { condition: "Partly cloudy", icon: "cloud-sun" },
  3: { condition: "Overcast", icon: "cloud" },
  45: { condition: "Foggy", icon: "cloud-fog" },
  48: { condition: "Rime fog", icon: "cloud-fog" },
  51: { condition: "Light drizzle", icon: "cloud-drizzle" },
  53: { condition: "Drizzle", icon: "cloud-drizzle" },
  55: { condition: "Heavy drizzle", icon: "cloud-drizzle" },
  61: { condition: "Light rain", icon: "cloud-rain" },
  63: { condition: "Rain", icon: "cloud-rain" },
  65: { condition: "Heavy rain", icon: "cloud-rain" },
  71: { condition: "Light snow", icon: "snowflake" },
  73: { condition: "Snow", icon: "snowflake" },
  75: { condition: "Heavy snow", icon: "snowflake" },
  80: { condition: "Rain showers", icon: "cloud-rain" },
  81: { condition: "Rain showers", icon: "cloud-rain" },
  82: { condition: "Heavy showers", icon: "cloud-rain" },
  95: { condition: "Thunderstorm", icon: "cloud-lightning" },
  96: { condition: "Thunderstorm with hail", icon: "cloud-lightning" },
  99: { condition: "Thunderstorm with hail", icon: "cloud-lightning" },
};

/**
 * Get coordinates for a city using Open-Meteo Geocoding API.
 */
export async function getCoordinates(
  city: string,
  signal?: AbortSignal
): Promise<GeocodingResult | null> {
  const trimmed = city.trim().slice(0, 120);
  if (!trimmed) return null;

  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(trimmed)}&count=1&language=en&format=json`;
  const result = await fetchExternalJson(url, {
    allowedHosts: GEOCODING_ALLOWED_HOSTS,
    timeoutMs: WEATHER_TIMEOUT_MS,
    maxBytes: WEATHER_MAX_BYTES,
    signal,
  });

  if (!result.ok) {
    return null;
  }

  const parsed = GeocodingResponseSchema.safeParse(result.data);
  if (!parsed.success || !parsed.data.results || parsed.data.results.length === 0) {
    return null;
  }

  const first = parsed.data.results[0];
  return {
    latitude: first.latitude,
    longitude: first.longitude,
    name: first.name,
    country: first.country,
    timezone: first.timezone,
  };
}

async function fetchForecastByCoords(
  coords: GeocodingResult,
  signal?: AbortSignal
): Promise<WeatherData | null> {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(String(coords.latitude))}&longitude=${encodeURIComponent(String(coords.longitude))}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,weather_code&timezone=auto&forecast_days=5`;
  const result = await fetchExternalJson(url, {
    allowedHosts: FORECAST_ALLOWED_HOSTS,
    timeoutMs: WEATHER_TIMEOUT_MS,
    maxBytes: WEATHER_MAX_BYTES,
    signal,
  });

  if (!result.ok) {
    return null;
  }

  const parsed = OpenMeteoResponseSchema.safeParse(result.data);
  if (!parsed.success) {
    return null;
  }

  const data = parsed.data;
  const currentCode = data.current.weather_code;
  const weatherInfo = Object.hasOwn(WEATHER_CODES, currentCode)
    ? WEATHER_CODES[currentCode]
    : {
        condition: "Unknown",
        icon: "cloud",
      };

  const count = Math.min(
    5,
    data.daily.time.length,
    data.daily.temperature_2m_max.length,
    data.daily.temperature_2m_min.length,
    data.daily.weather_code.length
  );

  const forecast: WeatherData["forecast"] = [];
  for (let i = 0; i < count; i++) {
    const dailyCode = data.daily.weather_code[i];
    const dailyInfo = Object.hasOwn(WEATHER_CODES, dailyCode)
      ? WEATHER_CODES[dailyCode]
      : undefined;
    forecast.push({
      date: data.daily.time[i],
      high: Math.round(data.daily.temperature_2m_max[i]),
      low: Math.round(data.daily.temperature_2m_min[i]),
      condition: dailyInfo?.condition || "Unknown",
    });
  }

  return {
    temperature: Math.round(data.current.temperature_2m),
    condition: weatherInfo.condition,
    icon: weatherInfo.icon,
    humidity: data.current.relative_humidity_2m,
    windSpeed: Math.round(data.current.wind_speed_10m),
    forecast,
  };
}

/**
 * Fetch both weather data and timezone with a single geocoding round-trip.
 */
export async function fetchWeatherAndTimezone(
  city: string,
  signal?: AbortSignal
): Promise<{ readonly weather: WeatherData | null; readonly timezone: string | null }> {
  const coords = await getCoordinates(city, signal);
  if (!coords) {
    return { weather: null, timezone: null };
  }

  const weather = await fetchForecastByCoords(coords, signal);
  return {
    weather,
    timezone: coords.timezone || null,
  };
}

/**
 * Fetch weather data for a city.
 */
export async function fetchWeather(
  city: string,
  signal?: AbortSignal
): Promise<WeatherData | null> {
  const { weather } = await fetchWeatherAndTimezone(city, signal);
  return weather;
}

/**
 * Get timezone for a city.
 */
export async function getTimezone(city: string, signal?: AbortSignal): Promise<string | null> {
  const coords = await getCoordinates(city, signal);
  return coords?.timezone || null;
}

/**
 * Get current time in a timezone.
 */
export function getLocalTime(timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(new Date());
  } catch {
    return "";
  }
}

/**
 * Get time difference from local timezone.
 */
export function getTimeDifference(timezone: string): string {
  try {
    const now = new Date();
    const localOffset = now.getTimezoneOffset();
    const targetTime = new Date(now.toLocaleString("en-US", { timeZone: timezone }));
    if (Number.isNaN(targetTime.getTime())) {
      return "";
    }
    const targetOffset = (now.getTime() - targetTime.getTime()) / 60000 + localOffset;

    const hours = Math.round(targetOffset / 60);
    if (hours === 0) return "Same time";
    return hours > 0 ? `${hours}h behind` : `${Math.abs(hours)}h ahead`;
  } catch {
    return "";
  }
}
