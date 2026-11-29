"use client";

import { useState, useEffect } from "react";
import { Cloud, CloudOff, Sun, CloudRain, Snowflake, CloudLightning, CloudFog, Wind, Droplets, Clock } from "lucide-react";
import { formatForecastWeekday } from "@/lib/primitives/safe-json";
import { getLocalTime, getTimeDifference } from "@/lib/weather";
import type { WeatherData } from "@/types";

export type WeatherWidgetStatus = "loading" | "ready" | "unavailable";

interface Props {
  weather: WeatherData | null;
  status?: WeatherWidgetStatus;
  city: string;
  timezone: string | null;
}

const WEATHER_ICONS: Record<string, React.ReactNode> = {
  sun: <Sun className="w-8 h-8 text-yellow-500" />,
  cloud: <Cloud className="w-8 h-8 text-slate-400" />,
  "cloud-sun": <Sun className="w-8 h-8 text-yellow-400" />,
  "cloud-rain": <CloudRain className="w-8 h-8 text-blue-500" />,
  "cloud-drizzle": <CloudRain className="w-8 h-8 text-blue-400" />,
  snowflake: <Snowflake className="w-8 h-8 text-cyan-400" />,
  "cloud-lightning": <CloudLightning className="w-8 h-8 text-purple-500" />,
  "cloud-fog": <CloudFog className="w-8 h-8 text-slate-400" />,
};

export default function WeatherWidget({ weather, status = "loading", city, timezone }: Props) {
  const [clockState, setClockState] = useState<{
    timezone: string | null;
    localTime: string;
    timeDiff: string;
  }>({ timezone: null, localTime: "", timeDiff: "" });

  useEffect(() => {
    if (!timezone) {
      return;
    }

    const updateTime = () => {
      setClockState({
        timezone,
        localTime: getLocalTime(timezone),
        timeDiff: getTimeDifference(timezone),
      });
    };

    updateTime();
    const interval = setInterval(updateTime, 60_000);

    return () => clearInterval(interval);
  }, [timezone]);

  const localTime = timezone && clockState.timezone === timezone ? clockState.localTime : "";
  const timeDiff = timezone && clockState.timezone === timezone ? clockState.timeDiff : "";

  if (!weather) {
    if (status === "unavailable") {
      return (
        <div className="bg-slate-100 border border-slate-200 rounded-2xl p-4 text-slate-600 mb-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <CloudOff className="w-5 h-5 text-slate-400 shrink-0" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-700 truncate">
                Weather unavailable for {city}
              </p>
              <p className="text-[11px] text-slate-500">
                Live forecast could not be loaded right now.
              </p>
            </div>
          </div>
          {localTime && (
            <div className="text-right shrink-0">
              <div className="flex items-center justify-end gap-1 text-slate-600 text-xs">
                <Clock className="w-3 h-3" />
                <span>{localTime}</span>
              </div>
              {timeDiff && <p className="text-slate-400 text-[10px]">{timeDiff}</p>}
            </div>
          )}
        </div>
      );
    }

    return (
      <div className="bg-gradient-to-br from-blue-500 to-blue-600 rounded-2xl p-4 text-white mb-4 animate-pulse">
        <div className="h-20 bg-white/20 rounded"></div>
      </div>
    );
  }

  const icon = Object.hasOwn(WEATHER_ICONS, weather.icon)
    ? WEATHER_ICONS[weather.icon]
    : <Cloud className="w-8 h-8 text-white" />;

  return (
    <div className="bg-gradient-to-br from-blue-500 to-indigo-600 rounded-2xl p-4 text-white mb-4 shadow-lg">
      {/* Current Weather */}
      <div className="flex items-start justify-between mb-4">
        <div>
          <div className="flex items-center gap-3 mb-1">
            {icon}
            <span className="text-4xl font-bold">{weather.temperature}°C</span>
          </div>
          <p className="text-blue-100 text-sm">{weather.condition}</p>
        </div>
        <div className="text-right">
          {localTime && (
            <div className="flex items-center gap-1 text-blue-100 text-xs mb-1">
              <Clock className="w-3 h-3" />
              <span>{localTime}</span>
            </div>
          )}
          {timeDiff && (
            <p className="text-blue-200 text-[10px]">{timeDiff}</p>
          )}
        </div>
      </div>

      {/* City Name */}
      <div className="flex items-center justify-between mb-3 pb-3 border-b border-white/20">
        <span className="text-sm font-medium">{city}</span>
        <div className="flex items-center gap-3 text-[10px] text-blue-100">
          <span className="flex items-center gap-1">
            <Droplets className="w-3 h-3" />
            {weather.humidity}%
          </span>
          <span className="flex items-center gap-1">
            <Wind className="w-3 h-3" />
            {weather.windSpeed} km/h
          </span>
        </div>
      </div>

      {/* 5-Day Forecast */}
      <div className="grid grid-cols-5 gap-2">
        {weather.forecast.map((day, index) => {
          const dayName = formatForecastWeekday(day.date);
          return (
            <div key={index} className="text-center">
              <p className="text-[10px] text-blue-200 mb-1">{dayName}</p>
              <p className="text-xs font-bold">{day.high}°</p>
              <p className="text-[10px] text-blue-200">{day.low}°</p>
            </div>
          );
        })}
      </div>
    </div>
  );
}
