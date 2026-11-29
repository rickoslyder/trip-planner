/**
 * Currency conversion utilities.
 * Uses free exchangerate-api.com endpoint via Layer-0 HTTP guard + Zod validation.
 */

import { z } from "zod";
import { fetchExternalJson } from "@/lib/primitives/http";
import { EXTERNAL_FETCH_HOST_GROUPS } from "@/lib/state/security-policy";
import type { CurrencyInfo } from "@/types";

const EXCHANGE_RATE_ALLOWED_HOSTS = EXTERNAL_FETCH_HOST_GROUPS.exchangeRate;
const EXCHANGE_RATE_TIMEOUT_MS = 8000;
const EXCHANGE_RATE_MAX_BYTES = 128 * 1024;

// Common currencies with their info
export const CURRENCIES: Record<string, { symbol: string; name: string }> = {
  USD: { symbol: "$", name: "US Dollar" },
  EUR: { symbol: "\u20AC", name: "Euro" },
  GBP: { symbol: "\u00A3", name: "British Pound" },
  JPY: { symbol: "\u00A5", name: "Japanese Yen" },
  AUD: { symbol: "A$", name: "Australian Dollar" },
  CAD: { symbol: "C$", name: "Canadian Dollar" },
  CHF: { symbol: "CHF", name: "Swiss Franc" },
  CNY: { symbol: "\u00A5", name: "Chinese Yuan" },
  INR: { symbol: "\u20B9", name: "Indian Rupee" },
  MXN: { symbol: "$", name: "Mexican Peso" },
  BRL: { symbol: "R$", name: "Brazilian Real" },
  KRW: { symbol: "\u20A9", name: "South Korean Won" },
  SGD: { symbol: "S$", name: "Singapore Dollar" },
  HKD: { symbol: "HK$", name: "Hong Kong Dollar" },
  THB: { symbol: "\u0E3F", name: "Thai Baht" },
  PHP: { symbol: "\u20B1", name: "Philippine Peso" },
  IDR: { symbol: "Rp", name: "Indonesian Rupiah" },
  MYR: { symbol: "RM", name: "Malaysian Ringgit" },
  VND: { symbol: "\u20AB", name: "Vietnamese Dong" },
  NZD: { symbol: "NZ$", name: "New Zealand Dollar" },
  AED: { symbol: "\u062F.\u0625", name: "UAE Dirham" },
  SAR: { symbol: "\uFDFC", name: "Saudi Riyal" },
  ZAR: { symbol: "R", name: "South African Rand" },
  SEK: { symbol: "kr", name: "Swedish Krona" },
  NOK: { symbol: "kr", name: "Norwegian Krone" },
  DKK: { symbol: "kr", name: "Danish Krone" },
  PLN: { symbol: "z\u0142", name: "Polish Zloty" },
  CZK: { symbol: "K\u010D", name: "Czech Koruna" },
  HUF: { symbol: "Ft", name: "Hungarian Forint" },
  TRY: { symbol: "\u20BA", name: "Turkish Lira" },
  ILS: { symbol: "\u20AA", name: "Israeli Shekel" },
  EGP: { symbol: "\u00A3", name: "Egyptian Pound" },
  MAD: { symbol: "DH", name: "Moroccan Dirham" },
  ARS: { symbol: "$", name: "Argentine Peso" },
  CLP: { symbol: "$", name: "Chilean Peso" },
  COP: { symbol: "$", name: "Colombian Peso" },
  PEN: { symbol: "S/", name: "Peruvian Sol" },
  PYG: { symbol: "\u20B2", name: "Paraguayan Guarani" },
  UYU: { symbol: "$U", name: "Uruguayan Peso" },
};

// City to currency code mapping (common destinations)
export const CITY_CURRENCIES: Record<string, string> = {
  // Americas
  "new york": "USD", "los angeles": "USD", "miami": "USD", "chicago": "USD", "las vegas": "USD",
  "san francisco": "USD", "seattle": "USD", "boston": "USD", "washington": "USD", "hawaii": "USD",
  "toronto": "CAD", "vancouver": "CAD", "montreal": "CAD",
  "mexico city": "MXN", "cancun": "MXN", "guadalajara": "MXN",
  "sao paulo": "BRL", "rio de janeiro": "BRL",
  "buenos aires": "ARS", "lima": "PEN", "bogota": "COP", "santiago": "CLP",
  "asuncion": "PYG", "montevideo": "UYU",

  // Europe
  "paris": "EUR", "rome": "EUR", "barcelona": "EUR", "madrid": "EUR", "amsterdam": "EUR",
  "berlin": "EUR", "munich": "EUR", "vienna": "EUR", "prague": "CZK", "budapest": "HUF",
  "athens": "EUR", "lisbon": "EUR", "dublin": "EUR", "brussels": "EUR", "milan": "EUR",
  "florence": "EUR", "venice": "EUR", "nice": "EUR", "marseille": "EUR",
  "london": "GBP", "edinburgh": "GBP", "manchester": "GBP",
  "zurich": "CHF", "geneva": "CHF",
  "stockholm": "SEK", "copenhagen": "DKK", "oslo": "NOK", "helsinki": "EUR",
  "warsaw": "PLN", "krakow": "PLN",
  "istanbul": "TRY",

  // Asia
  "tokyo": "JPY", "osaka": "JPY", "kyoto": "JPY",
  "seoul": "KRW", "busan": "KRW",
  "beijing": "CNY", "shanghai": "CNY", "hong kong": "HKD",
  "singapore": "SGD",
  "bangkok": "THB", "phuket": "THB", "chiang mai": "THB",
  "kuala lumpur": "MYR",
  "bali": "IDR", "jakarta": "IDR",
  "manila": "PHP",
  "ho chi minh": "VND", "hanoi": "VND",
  "mumbai": "INR", "delhi": "INR", "goa": "INR",
  "tel aviv": "ILS", "jerusalem": "ILS",
  "dubai": "AED", "abu dhabi": "AED",

  // Oceania
  "sydney": "AUD", "melbourne": "AUD", "brisbane": "AUD", "perth": "AUD",
  "auckland": "NZD", "queenstown": "NZD",

  // Africa
  "cape town": "ZAR", "johannesburg": "ZAR",
  "cairo": "EGP", "marrakech": "MAD",
};

const ExchangeRateResponseSchema = z.object({
  rates: z.record(
    z.string(),
    z.number().refine((n) => Number.isFinite(n) && n > 0, {
      message: "Exchange rate must be positive and finite",
    })
  ),
});

let cachedRates: Record<string, number> | null = null;
let cacheTimestamp = 0;
const CACHE_DURATION = 3_600_000; // 1 hour

/**
 * Reset in-memory exchange-rate cache (useful for deterministic testing).
 */
export function clearCurrencyCache(): void {
  cachedRates = null;
  cacheTimestamp = 0;
}

/**
 * Fetch exchange rates (cached for 1 hour) through Layer-0 HTTP guard.
 */
async function fetchRates(signal?: AbortSignal): Promise<Record<string, number>> {
  const now = Date.now();
  if (cachedRates && now - cacheTimestamp < CACHE_DURATION) {
    return cachedRates;
  }

  const result = await fetchExternalJson("https://api.exchangerate-api.com/v4/latest/USD", {
    allowedHosts: EXCHANGE_RATE_ALLOWED_HOSTS,
    timeoutMs: EXCHANGE_RATE_TIMEOUT_MS,
    maxBytes: EXCHANGE_RATE_MAX_BYTES,
    signal,
  });

  if (!result.ok) {
    return cachedRates ?? {};
  }

  const parsed = ExchangeRateResponseSchema.safeParse(result.data);
  if (!parsed.success) {
    return cachedRates ?? {};
  }

  cachedRates = parsed.data.rates;
  cacheTimestamp = now;
  return cachedRates;
}

function ownRecordGet<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/**
 * Get currency code for a city.
 */
export function getCurrencyForCity(city: string): string {
  const normalizedCity = city.toLowerCase().trim();
  const exact = ownRecordGet(CITY_CURRENCIES, normalizedCity);
  if (exact) {
    return exact;
  }
  // Support "Tokyo, Japan" formatted inputs from autocomplete
  const primarySegment = normalizedCity.split(",")[0]?.trim() ?? "";
  return ownRecordGet(CITY_CURRENCIES, primarySegment) ?? "USD";
}

/**
 * Get currency info for a city.
 */
export async function getCurrencyInfo(
  city: string,
  signal?: AbortSignal
): Promise<CurrencyInfo | null> {
  const code = getCurrencyForCity(city);
  const currencyData = ownRecordGet(CURRENCIES, code);

  if (!currencyData) return null;

  const rates = await fetchRates(signal);
  const rawRate = ownRecordGet(rates, code);
  const rate = typeof rawRate === "number" && Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 1;

  return {
    code,
    symbol: currencyData.symbol,
    name: currencyData.name,
    rate,
  };
}

/**
 * Convert amount between currencies safely.
 */
export async function convertCurrency(
  amount: number,
  fromCurrency: string,
  toCurrency: string,
  signal?: AbortSignal
): Promise<number> {
  if (!Number.isFinite(amount) || amount < 0) {
    return 0;
  }
  const rates = await fetchRates(signal);
  const rawFrom = ownRecordGet(rates, fromCurrency);
  const rawTo = ownRecordGet(rates, toCurrency);
  const fromRate = typeof rawFrom === "number" && Number.isFinite(rawFrom) && rawFrom > 0 ? rawFrom : 1;
  const toRate = typeof rawTo === "number" && Number.isFinite(rawTo) && rawTo > 0 ? rawTo : 1;

  const usdAmount = amount / fromRate;
  return usdAmount * toRate;
}

/**
 * Format currency amount.
 */
export function formatCurrency(amount: number, currencyCode: string): string {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const currency = ownRecordGet(CURRENCIES, currencyCode);
  const zeroDecimals = currencyCode === "JPY" || currencyCode === "KRW";
  const formatted = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: zeroDecimals ? 0 : 2,
    maximumFractionDigits: zeroDecimals ? 0 : 2,
  }).format(safeAmount);

  return `${currency?.symbol || ""}${formatted}`;
}
