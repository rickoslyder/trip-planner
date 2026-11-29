"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { Rocket, Undo, Hotel, MapPin, MessageCircle } from "lucide-react";
import SetupForm from "@/components/SetupForm";
import ItineraryView from "@/components/ItineraryView";
import ChatModal from "@/components/ChatModal";
import WeatherWidget, { type WeatherWidgetStatus } from "@/components/WeatherWidget";
import CurrencyWidget from "@/components/CurrencyWidget";
import EmergencyInfo from "@/components/EmergencyInfo";
import TripActions from "@/components/TripActions";
import SavedTripsModal from "@/components/SavedTripsModal";
import { useToast } from "@/components/Toast";
import { getCurrencyInfo } from "@/lib/currency";
import { getGoogleMapsSearchLink } from "@/lib/deeplinks";
import { getEmergencyInfo } from "@/lib/emergency";
import { generateItinerary } from "@/lib/gemini";
import { createLatestRequestGuard } from "@/lib/primitives/request-guard";
import {
  buildCleanUrlWithoutTripParam,
  copyToClipboard,
  extractSharedTripFromLocation,
} from "@/lib/share";
import {
  computeNextChecklistId,
  INITIAL_CLIENT_SESSION,
  reduceClientSession,
  type ClientSessionEvent,
  type ClientSessionState,
} from "@/lib/state/client-session";
import { DOMAIN_BOUNDS } from "@/lib/state/security-policy";
import {
  clearCurrentTrip,
  deleteTrip,
  getSavedTrips,
  loadCurrentTrip,
  saveCurrentTripSafe,
  saveTripSafe,
  type StorageWriteResult,
} from "@/lib/storage";
import { fetchWeatherAndTimezone } from "@/lib/weather";
import type {
  ItineraryStep,
  ChecklistItem,
  TripStyle,
  WeatherData,
  CurrencyInfo,
  EmergencyInfo as EmergencyInfoType,
  SavedTrip,
} from "@/types";

const INITIAL_CHECKLIST: ChecklistItem[] = [
  { id: 1, text: "Cash & Local Currency", done: false },
  { id: 2, text: "Offline Maps Download", done: false },
  { id: 3, text: "Sim Card / Roaming", done: false },
];

const LOADING_MESSAGES = [
  "Searching for locations...",
  "Verifying addresses...",
  "Finding the best spots...",
  "Planning your route...",
  "Fetching weather data...",
  "Almost ready...",
];

export default function Home() {
  const { toast } = useToast();
  const [session, setSession] = useState<ClientSessionState>(INITIAL_CLIENT_SESSION);
  const sessionRef = useRef<ClientSessionState>(INITIAL_CLIENT_SESSION);
  const [data, setData] = useState<ItineraryStep[]>([]);
  const [city, setCity] = useState("");
  const [basecamp, setBasecamp] = useState("");
  const [tripStyle, setTripStyle] = useState<TripStyle>("culture");
  const [chatOpen, setChatOpen] = useState(false);
  const [chatKey, setChatKey] = useState(0);
  const [checklist, setChecklist] = useState<ChecklistItem[]>(INITIAL_CHECKLIST);
  const [loadingMessage, setLoadingMessage] = useState(LOADING_MESSAGES[0]);

  // Widget state
  const [weather, setWeather] = useState<WeatherData | null>(null);
  const [weatherStatus, setWeatherStatus] = useState<WeatherWidgetStatus>("loading");
  const [timezone, setTimezone] = useState<string | null>(null);
  const [currencyInfo, setCurrencyInfo] = useState<CurrencyInfo | null>(null);
  const [emergencyInfo, setEmergencyInfo] = useState<EmergencyInfoType | null>(null);

  // Saved trips & checklist counter
  const [savedTrips, setSavedTrips] = useState<SavedTrip[]>([]);
  const [savedTripsOpen, setSavedTripsOpen] = useState(false);
  const nextChecklistIdRef = useRef(computeNextChecklistId(INITIAL_CHECKLIST));

  // Dedicated request-race guards for generation & destination enrichment
  const generationGuardRef = useRef(createLatestRequestGuard());
  const enrichmentGuardRef = useRef(createLatestRequestGuard());

  const view = session.view;

  const dispatchSession = useCallback(
    (event: ClientSessionEvent, requestId?: number): { applied: boolean; next: ClientSessionState } => {
      const outcome = reduceClientSession(sessionRef.current, event, requestId);
      if (outcome.applied) {
        sessionRef.current = outcome.next;
        setSession(outcome.next);
      }
      return outcome;
    },
    []
  );

  // Declared before mount effect to avoid react-hooks/immutability TDZ warnings
  const fetchTripData = useCallback(async (cityName: string) => {
    const token = enrichmentGuardRef.current.begin();

    // Clear stale widgets immediately when city changes
    setWeather(null);
    setWeatherStatus("loading");
    setTimezone(null);
    setCurrencyInfo(null);
    setEmergencyInfo(getEmergencyInfo(cityName));

    const [weatherAndTz, currency] = await Promise.all([
      fetchWeatherAndTimezone(cityName, token.signal),
      getCurrencyInfo(cityName, token.signal),
    ]);

    if (!token.isCurrent()) {
      return;
    }

    setWeather(weatherAndTz.weather);
    setWeatherStatus(weatherAndTz.weather ? "ready" : "unavailable");
    setTimezone(weatherAndTz.timezone);
    setCurrencyInfo(currency);
  }, []);

  // Abort all in-flight work on unmount
  useEffect(() => {
    const genGuard = generationGuardRef.current;
    const enrichGuard = enrichmentGuardRef.current;
    return () => {
      genGuard.cancel();
      enrichGuard.cancel();
    };
  }, []);

  // Hydrate saved trips, check for shared URL import, or restore current trip
  useEffect(() => {
    let mounted = true;

    const hydrateClientState = () => {
      if (!mounted) return;
      setSavedTrips(getSavedTrips());

      if (typeof window !== "undefined") {
        const sharedResult = extractSharedTripFromLocation(
          window.location.search,
          window.location.hash
        );
        if (sharedResult !== null) {
          try {
            const cleanUrl = buildCleanUrlWithoutTripParam(
              window.location.pathname,
              window.location.search,
              window.location.hash
            );
            window.history.replaceState(null, "", cleanUrl);
          } catch {
            // Ignore history API restrictions in sandboxed environments
          }
          if (sharedResult.ok) {
            const imported = sharedResult.trip;
            generationGuardRef.current.cancel();
            setCity(imported.city);
            setBasecamp(imported.basecamp);
            setTripStyle(imported.style);
            setData(imported.itinerary);
            const importedChecklist =
              imported.checklist.length > 0 ? imported.checklist : INITIAL_CHECKLIST;
            setChecklist(importedChecklist);
            nextChecklistIdRef.current = computeNextChecklistId(importedChecklist);
            dispatchSession("import_shared_trip");
            toast.success(`Imported shared ${imported.city} trip!`);
            void fetchTripData(imported.city);
            return;
          }
          toast.error("Shared trip link was invalid or corrupted");
        }
      }

      const current = loadCurrentTrip();
      if (current && current.itinerary.length > 0) {
        setCity(current.city);
        setBasecamp(current.basecamp);
        setTripStyle(current.style);
        setData(current.itinerary);
        const restoredChecklist =
          current.checklist.length > 0 ? current.checklist : INITIAL_CHECKLIST;
        setChecklist(restoredChecklist);
        nextChecklistIdRef.current = computeNextChecklistId(restoredChecklist);
        dispatchSession("load_saved_trip");
        void fetchTripData(current.city);
      }
    };

    queueMicrotask(hydrateClientState);
    return () => {
      mounted = false;
    };
  }, [dispatchSession, fetchTripData, toast]);

  // Auto-save current trip on changes
  useEffect(() => {
    if (view === "itinerary" && data.length > 0) {
      saveCurrentTripSafe(city, basecamp, tripStyle, data, checklist);
    }
  }, [view, city, basecamp, tripStyle, data, checklist]);

  // Cycle through loading messages
  useEffect(() => {
    if (view !== "loading") return;

    let index = 0;
    const interval = setInterval(() => {
      index = (index + 1) % LOADING_MESSAGES.length;
      setLoadingMessage(LOADING_MESSAGES[index]);
    }, 2000);

    return () => clearInterval(interval);
  }, [view]);

  const handleGenerate = async (
    c: string,
    b: string,
    style: TripStyle,
    customStyle?: string
  ) => {
    const token = generationGuardRef.current.begin();
    const { next } = dispatchSession("submit_generate");
    const sessionRequestId = next.activeRequestId;

    setCity(c);
    setBasecamp(b);
    setTripStyle(style);
    setLoadingMessage(LOADING_MESSAGES[0]);

    try {
      void fetchTripData(c);

      const result = await generateItinerary(c, b, style, customStyle, {
        signal: token.signal,
      });

      if (!token.isCurrent()) {
        return;
      }

      const applied = dispatchSession("generate_success", sessionRequestId).applied;
      if (!applied) {
        return;
      }

      setData(result);
      setChatKey((prev) => prev + 1);
      toast.success("Itinerary generated!");
    } catch (error) {
      if (!token.isCurrent()) {
        return;
      }
      if (error instanceof Error && error.name === "AbortError") {
        dispatchSession("generate_cancelled", sessionRequestId);
        return;
      }
      toast.error(error instanceof Error ? error.message : "Failed to generate trip");
      dispatchSession("generate_failure", sessionRequestId);
    }
  };

  const reset = () => {
    generationGuardRef.current.cancel();
    enrichmentGuardRef.current.cancel();
    dispatchSession("reset");
    setData([]);
    setChatOpen(false);
    setChatKey((prev) => prev + 1);
    setChecklist(INITIAL_CHECKLIST);
    nextChecklistIdRef.current = computeNextChecklistId(INITIAL_CHECKLIST);
    setWeather(null);
    setWeatherStatus("loading");
    setTimezone(null);
    setCurrencyInfo(null);
    setEmergencyInfo(null);
    clearCurrentTrip();
  };

  // Checklist handlers
  const toggleCheck = (id: number) => {
    setChecklist((prev) =>
      prev.map((item) => (item.id === id ? { ...item, done: !item.done } : item))
    );
  };

  const addChecklistItem = (text: string) => {
    const normalized = text.trim().slice(0, DOMAIN_BOUNDS.maxChecklistTextLength);
    if (!normalized) return;
    if (checklist.length >= DOMAIN_BOUNDS.maxChecklistItems) {
      toast.error(`Checklist limit reached (max ${DOMAIN_BOUNDS.maxChecklistItems} items)`);
      return;
    }
    const assignedId = nextChecklistIdRef.current;
    nextChecklistIdRef.current += 1;
    setChecklist((prev) =>
      prev.length >= DOMAIN_BOUNDS.maxChecklistItems
        ? prev
        : [...prev, { id: assignedId, text: normalized, done: false }]
    );
  };

  const removeChecklistItem = (id: number) => {
    setChecklist((prev) => prev.filter((item) => item.id !== id));
  };

  const resetChecklist = () => {
    setChecklist(INITIAL_CHECKLIST);
    nextChecklistIdRef.current = computeNextChecklistId(INITIAL_CHECKLIST);
  };

  // Stop handlers
  const updateStopNote = (stopId: number, note: string) => {
    const boundedNote = note.slice(0, DOMAIN_BOUNDS.maxNotesLength);
    setData((prev) =>
      prev.map((stop) => (stop.id === stopId ? { ...stop, notes: boundedNote } : stop))
    );
  };

  const reorderStop = (stopId: number, direction: "up" | "down") => {
    setData((prev) => {
      const index = prev.findIndex((stop) => stop.id === stopId);
      if (index === -1) return prev;

      const newIndex = direction === "up" ? index - 1 : index + 1;
      if (newIndex < 0 || newIndex >= prev.length) return prev;

      const newData = [...prev];
      [newData[index], newData[newIndex]] = [newData[newIndex], newData[index]];
      return newData;
    });
  };

  // Save trip handlers
  const handleSaveTrip = (): StorageWriteResult => {
    const { write } = saveTripSafe(city, basecamp, tripStyle, data, checklist);
    setSavedTrips(getSavedTrips());
    return write;
  };

  const handleLoadTrip = (trip: SavedTrip) => {
    generationGuardRef.current.cancel();
    dispatchSession("load_saved_trip");
    setCity(trip.city);
    setBasecamp(trip.basecamp);
    setTripStyle(trip.style);
    setData(trip.itinerary);
    const loadedChecklist = trip.checklist.length > 0 ? trip.checklist : INITIAL_CHECKLIST;
    setChecklist(loadedChecklist);
    nextChecklistIdRef.current = computeNextChecklistId(loadedChecklist);
    setChatKey((prev) => prev + 1);
    void fetchTripData(trip.city);
  };

  const handleDeleteTrip = (tripId: string) => {
    const deleted = deleteTrip(tripId);
    setSavedTrips(getSavedTrips());
    if (!deleted) {
      toast.error("Could not delete saved trip");
    }
  };

  const copyAddress = async (text: string) => {
    const copied = await copyToClipboard(text);
    if (copied) {
      toast.success("Address copied!");
    } else {
      toast.error("Failed to copy address");
    }
  };

  return (
    <div className="max-w-md mx-auto bg-white min-h-screen shadow-2xl relative overflow-hidden flex flex-col">
      {/* Header */}
      {view !== "setup" && view !== "loading" && (
        <header className="sticky top-0 z-40 bg-white/90 backdrop-blur border-b border-slate-200/50 px-5 py-4 flex justify-between items-center">
          <div>
            <h1 className="text-lg font-bold text-slate-900 flex items-center gap-2">
              {city} <span className="text-blue-700">Trip</span>
            </h1>
            <p className="text-xs font-medium text-slate-500 uppercase tracking-wider">
              AI Generated
            </p>
          </div>
          <div className="flex items-center gap-2">
            <TripActions
              city={city}
              basecamp={basecamp}
              tripStyle={tripStyle}
              itinerary={data}
              checklist={checklist}
              onSaveTrip={handleSaveTrip}
              onOpenSavedTrips={() => setSavedTripsOpen(true)}
              hasSavedTrips={savedTrips.length > 0}
            />
            <button
              onClick={reset}
              className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-600 hover:bg-slate-200"
            >
              <Undo size={14} />
            </button>
          </div>
        </header>
      )}

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto relative scroll-smooth bg-slate-50">
        {view === "setup" && (
          <>
            <SetupForm onGenerate={handleGenerate} />
            {savedTrips.length > 0 && (
              <div className="px-6 pb-6">
                <button
                  onClick={() => setSavedTripsOpen(true)}
                  className="w-full py-3 text-sm text-slate-500 hover:text-slate-700 border border-dashed border-slate-300 rounded-xl hover:border-slate-400 transition"
                >
                  View {savedTrips.length} saved trip{savedTrips.length > 1 ? "s" : ""}
                </button>
              </div>
            )}
          </>
        )}
        {view === "loading" && (
          <div className="h-full min-h-screen flex flex-col items-center justify-center bg-white p-8 text-center">
            <div className="relative w-24 h-24 mb-8">
              <div className="absolute inset-0 border-4 border-slate-100 rounded-full"></div>
              <div className="absolute inset-0 border-4 border-blue-700 border-t-transparent rounded-full animate-spin"></div>
              <Rocket className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-blue-700 w-6 h-6" />
            </div>
            <h2 className="text-xl font-bold text-slate-900 mb-2">
              Generating your trip...
            </h2>
            <p className="text-slate-500 text-sm animate-pulse">{loadingMessage}</p>
          </div>
        )}
        {view === "itinerary" && (
          <div className="px-4 pt-4">
            {/* Weather Widget */}
            <WeatherWidget
              weather={weather}
              status={weatherStatus}
              city={city}
              timezone={timezone}
            />

            {/* Currency Widget */}
            <CurrencyWidget currencyInfo={currencyInfo} />

            {/* Emergency Info */}
            <EmergencyInfo emergencyInfo={emergencyInfo} />

            {/* Itinerary */}
            <ItineraryView
              data={data}
              checklist={checklist}
              onToggleCheck={toggleCheck}
              onAddChecklistItem={addChecklistItem}
              onRemoveChecklistItem={removeChecklistItem}
              onResetChecklist={resetChecklist}
              onUpdateNote={updateStopNote}
              onReorderStop={reorderStop}
            />
          </div>
        )}
      </main>

      {/* Chat Button */}
      {view === "itinerary" && (
        <button
          onClick={() => setChatOpen(true)}
          className="fixed bottom-24 right-4 bg-gradient-to-r from-indigo-600 to-purple-600 text-white w-14 h-14 rounded-full shadow-2xl z-50 flex items-center justify-center hover:scale-110 active:scale-95 transition-all duration-300 border-4 border-white/20"
        >
          <MessageCircle size={24} />
        </button>
      )}

      {/* Chat Modal */}
      <ChatModal
        key={chatKey}
        city={city}
        basecamp={basecamp}
        itinerary={data}
        isOpen={chatOpen}
        onClose={() => setChatOpen(false)}
      />

      {/* Saved Trips Modal */}
      <SavedTripsModal
        trips={savedTrips}
        isOpen={savedTripsOpen}
        onClose={() => setSavedTripsOpen(false)}
        onLoadTrip={handleLoadTrip}
        onDeleteTrip={handleDeleteTrip}
      />

      {/* Base Camp Dock */}
      {view === "itinerary" && (
        <div className="fixed bottom-0 left-0 right-0 z-40 max-w-md mx-auto">
          <div className="bg-white/90 backdrop-blur border-t border-slate-200 rounded-t-2xl shadow-[0_-5px_20px_rgba(0,0,0,0.05)]">
            <div className="p-4 pb-8 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-slate-900 text-white flex items-center justify-center shadow-md">
                  <Hotel size={16} />
                </div>
                <div>
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                    Base Camp
                  </p>
                  <p className="text-sm font-bold text-slate-800 truncate max-w-[150px]">
                    {basecamp}
                  </p>
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => void copyAddress(basecamp)}
                  className="h-10 px-4 rounded-xl bg-slate-100 text-slate-700 font-semibold text-xs border border-slate-200 hover:bg-slate-200 transition"
                >
                  Copy
                </button>
                <a
                  href={getGoogleMapsSearchLink(basecamp)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="h-10 w-10 flex items-center justify-center rounded-xl bg-blue-700 text-white font-bold shadow-lg hover:bg-blue-800 transition"
                >
                  <MapPin size={16} />
                </a>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
