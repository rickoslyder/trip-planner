import type { CanonicalTripStyle } from "@/lib/state/security-policy";

export type TripStyle = CanonicalTripStyle;

export interface Coordinate {
  lat: number;
  lng: number;
}

export interface ItineraryStep {
  id: number;
  time: string;
  title: string;
  description: string;
  image_keyword: string;
  address: string;
  coordinates?: Coordinate;
  stops: string[];
  color: string;
  imageUrl?: string;
  notes?: string;
  travelTimeFromPrevious?: string;
}

export interface ChecklistItem {
  id: number;
  text: string;
  done: boolean;
}

// Full trip state for save/load
export interface SavedTrip {
  id: string;
  city: string;
  basecamp: string;
  style: TripStyle;
  itinerary: ItineraryStep[];
  checklist: ChecklistItem[];
  createdAt: string;
  updatedAt: string;
}

export interface CurrentTripState {
  city: string;
  basecamp: string;
  style: TripStyle;
  itinerary: ItineraryStep[];
  checklist: ChecklistItem[];
  savedAt?: string;
}

export interface SharedTripV1 {
  v: "v1";
  city: string;
  basecamp: string;
  style: TripStyle;
  itinerary: ItineraryStep[];
  checklist: ChecklistItem[];
}

// Weather data
export interface WeatherData {
  temperature: number;
  condition: string;
  icon: string;
  humidity: number;
  windSpeed: number;
  forecast: {
    date: string;
    high: number;
    low: number;
    condition: string;
  }[];
}

// Currency data
export interface CurrencyInfo {
  code: string;
  symbol: string;
  name: string;
  rate: number; // Rate vs USD
}

// Emergency info
export interface EmergencyInfo {
  country: string;
  police: string;
  ambulance: string;
  fire: string;
  embassy?: string;
  emergencyNumber: string; // Universal emergency number
}

// API Request/Response types
export interface GenerateRequest {
  city: string;
  basecamp: string;
  style: TripStyle;
  customStyle?: string;
}

export interface GenerateResponse {
  success: boolean;
  data?: ItineraryStep[];
  error?: string;
  code?: string;
}

export type ChatHistoryRole = "user" | "model";

export interface ChatHistoryTurn {
  role: ChatHistoryRole;
  parts: { text: string }[];
}

export interface ChatRequest {
  city: string;
  basecamp: string;
  message: string;
  history: ChatHistoryTurn[];
  itinerary?: ItineraryStep[];
}

export interface ChatResponse {
  success: boolean;
  message?: string;
  error?: string;
  code?: string;
}

export interface ChatMessage {
  role: "user" | "ai";
  text: string;
}
