"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { DollarSign, RefreshCw } from "lucide-react";
import { formatCurrency, convertCurrency, CURRENCIES } from "@/lib/currency";
import { createLatestRequestGuard } from "@/lib/primitives/request-guard";
import type { CurrencyInfo } from "@/types";

interface Props {
  currencyInfo: CurrencyInfo | null;
  userCurrency?: string;
}

const QUICK_AMOUNTS = [10, 50, 100, 500];

export default function CurrencyWidget({ currencyInfo, userCurrency = "USD" }: Props) {
  const [customAmount, setCustomAmount] = useState<string>("");
  const [conversionState, setConversionState] = useState<{
    currencyCode: string | null;
    result: string;
  }>({ currencyCode: null, result: "" });
  const [loadingCurrencyCode, setLoadingCurrencyCode] = useState<string | null>(null);
  const requestGuardRef = useRef(createLatestRequestGuard());

  const loading = currencyInfo !== null && loadingCurrencyCode === currencyInfo.code;

  const conversions = useMemo(() => {
    if (!currencyInfo) return [];
    return QUICK_AMOUNTS.map((amount) => amount * currencyInfo.rate);
  }, [currencyInfo]);

  // Cancel any in-flight conversion and reset loading spinner when currency switches or unmounts
  useEffect(() => {
    const guard = requestGuardRef.current;
    return () => {
      guard.cancel();
      setLoadingCurrencyCode(null);
    };
  }, [currencyInfo?.code, userCurrency]);

  const handleCustomConvert = async () => {
    if (!customAmount || !currencyInfo) return;

    const amount = Number.parseFloat(customAmount);
    if (!Number.isFinite(amount) || amount < 0) return;

    const token = requestGuardRef.current.begin();
    const targetCode = currencyInfo.code;
    setLoadingCurrencyCode(targetCode);
    try {
      const result = await convertCurrency(amount, userCurrency, targetCode, token.signal);
      if (!token.isCurrent()) {
        return;
      }
      setConversionState({
        currencyCode: targetCode,
        result: formatCurrency(result, targetCode),
      });
    } catch {
      // Errors are swallowed gracefully on stale/network failure
    } finally {
      if (token.isCurrent()) {
        setLoadingCurrencyCode(null);
      }
    }
  };

  if (!currencyInfo) {
    return null;
  }

  const userCurrencySymbol = Object.hasOwn(CURRENCIES, userCurrency)
    ? CURRENCIES[userCurrency].symbol
    : "$";
  const customResult =
    conversionState.currencyCode === currencyInfo.code ? conversionState.result : "";

  return (
    <div className="bg-white rounded-2xl p-4 shadow-sm border border-slate-100 mb-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-slate-800 font-bold text-sm flex items-center gap-2">
          <DollarSign className="w-4 h-4 text-green-600" />
          Currency
        </h3>
        <span className="text-xs text-slate-500">
          {currencyInfo.code} ({currencyInfo.symbol})
        </span>
      </div>

      {/* Exchange Rate */}
      <div className="bg-slate-50 rounded-xl p-3 mb-3">
        <p className="text-center text-sm text-slate-600">
          <span className="font-bold">{userCurrencySymbol}1 {userCurrency}</span>
          {" = "}
          <span className="font-bold text-green-600">
            {formatCurrency(currencyInfo.rate, currencyInfo.code)}
          </span>
        </p>
      </div>

      {/* Quick Conversions */}
      <div className="grid grid-cols-4 gap-2 mb-3">
        {QUICK_AMOUNTS.map((amount, index) => (
          <div key={amount} className="text-center">
            <p className="text-[10px] text-slate-400 mb-0.5">
              {userCurrencySymbol}{amount}
            </p>
            <p className="text-xs font-bold text-slate-700">
              {currencyInfo.symbol}{Math.round(conversions[index] || 0).toLocaleString()}
            </p>
          </div>
        ))}
      </div>

      {/* Custom Conversion */}
      <div className="flex gap-2">
        <div className="relative flex-1">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm">
            {userCurrencySymbol}
          </span>
          <input
            type="number"
            min="0"
            step="any"
            value={customAmount}
            onChange={(e) => setCustomAmount(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                void handleCustomConvert();
              }
            }}
            placeholder="Amount"
            className="w-full pl-7 pr-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-green-500"
          />
        </div>
        <button
          onClick={() => void handleCustomConvert()}
          disabled={loading || !customAmount}
          className="px-3 py-2 bg-green-600 text-white rounded-lg disabled:opacity-50 hover:bg-green-700 transition"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      {customResult && (
        <p className="text-center mt-2 text-sm font-bold text-green-600">
          = {customResult}
        </p>
      )}
    </div>
  );
}
