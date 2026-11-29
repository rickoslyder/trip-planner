/**
 * Canonical Client Trip Session & Chat Turn state machines.
 * Single Source of Truth for React UI transitions AND Lean 4 formal proofs.
 */

export const CLIENT_VIEW_STATES = ["setup", "loading", "itinerary"] as const;
export type ClientViewState = (typeof CLIENT_VIEW_STATES)[number];

export const CLIENT_SESSION_EVENTS = [
  "submit_generate",
  "generate_success",
  "generate_failure",
  "generate_cancelled",
  "load_saved_trip",
  "import_shared_trip",
  "reset",
] as const;
export type ClientSessionEvent = (typeof CLIENT_SESSION_EVENTS)[number];

export interface ClientSessionTransition {
  readonly from: ClientViewState;
  readonly event: ClientSessionEvent;
  readonly to: ClientViewState;
  readonly supersedesInflight: boolean;
  readonly requiresCurrentRequest: boolean;
}

export const CLIENT_SESSION_TRANSITIONS: readonly ClientSessionTransition[] = [
  {
    from: "setup",
    event: "submit_generate",
    to: "loading",
    supersedesInflight: true,
    requiresCurrentRequest: false,
  },
  {
    from: "setup",
    event: "load_saved_trip",
    to: "itinerary",
    supersedesInflight: true,
    requiresCurrentRequest: false,
  },
  {
    from: "setup",
    event: "import_shared_trip",
    to: "itinerary",
    supersedesInflight: true,
    requiresCurrentRequest: false,
  },
  {
    from: "setup",
    event: "reset",
    to: "setup",
    supersedesInflight: true,
    requiresCurrentRequest: false,
  },

  {
    from: "loading",
    event: "submit_generate",
    to: "loading",
    supersedesInflight: true,
    requiresCurrentRequest: false,
  },
  {
    from: "loading",
    event: "generate_success",
    to: "itinerary",
    supersedesInflight: false,
    requiresCurrentRequest: true,
  },
  {
    from: "loading",
    event: "generate_failure",
    to: "setup",
    supersedesInflight: false,
    requiresCurrentRequest: true,
  },
  {
    from: "loading",
    event: "generate_cancelled",
    to: "setup",
    supersedesInflight: false,
    requiresCurrentRequest: true,
  },
  {
    from: "loading",
    event: "load_saved_trip",
    to: "itinerary",
    supersedesInflight: true,
    requiresCurrentRequest: false,
  },
  {
    from: "loading",
    event: "import_shared_trip",
    to: "itinerary",
    supersedesInflight: true,
    requiresCurrentRequest: false,
  },
  {
    from: "loading",
    event: "reset",
    to: "setup",
    supersedesInflight: true,
    requiresCurrentRequest: false,
  },

  {
    from: "itinerary",
    event: "submit_generate",
    to: "loading",
    supersedesInflight: true,
    requiresCurrentRequest: false,
  },
  {
    from: "itinerary",
    event: "load_saved_trip",
    to: "itinerary",
    supersedesInflight: true,
    requiresCurrentRequest: false,
  },
  {
    from: "itinerary",
    event: "import_shared_trip",
    to: "itinerary",
    supersedesInflight: true,
    requiresCurrentRequest: false,
  },
  {
    from: "itinerary",
    event: "reset",
    to: "setup",
    supersedesInflight: true,
    requiresCurrentRequest: false,
  },
] as const;

export interface ClientSessionState {
  readonly view: ClientViewState;
  readonly activeRequestId: number;
  readonly tripVersion: number;
}

export const INITIAL_CLIENT_SESSION: ClientSessionState = {
  view: "setup",
  activeRequestId: 0,
  tripVersion: 0,
};

export function findClientSessionTransition(
  from: ClientViewState,
  event: ClientSessionEvent
): ClientSessionTransition | null {
  for (const rule of CLIENT_SESSION_TRANSITIONS) {
    if (rule.from === from && rule.event === event) {
      return rule;
    }
  }
  return null;
}

export function reduceClientSession(
  state: ClientSessionState,
  event: ClientSessionEvent,
  requestId?: number
): { readonly next: ClientSessionState; readonly applied: boolean } {
  const rule = findClientSessionTransition(state.view, event);
  if (!rule) {
    return { next: state, applied: false };
  }

  if (rule.requiresCurrentRequest && requestId !== state.activeRequestId) {
    return { next: state, applied: false };
  }

  const nextRequestId = rule.supersedesInflight
    ? state.activeRequestId + 1
    : state.activeRequestId;
  const advancesTripVersion =
    event === "generate_success" ||
    event === "load_saved_trip" ||
    event === "import_shared_trip" ||
    event === "reset";

  return {
    next: {
      view: rule.to,
      activeRequestId: nextRequestId,
      tripVersion: advancesTripVersion ? state.tripVersion + 1 : state.tripVersion,
    },
    applied: true,
  };
}

export const CHAT_TURN_STATES = ["idle", "sending", "error"] as const;
export type ChatTurnState = (typeof CHAT_TURN_STATES)[number];

export const CHAT_TURN_EVENTS = [
  "send",
  "receive_ok",
  "receive_error",
  "abort",
  "reset",
] as const;
export type ChatTurnEvent = (typeof CHAT_TURN_EVENTS)[number];

export interface ChatTurnTransition {
  readonly from: ChatTurnState;
  readonly event: ChatTurnEvent;
  readonly to: ChatTurnState;
}

export const CHAT_TURN_TRANSITIONS: readonly ChatTurnTransition[] = [
  { from: "idle", event: "send", to: "sending" },
  { from: "idle", event: "reset", to: "idle" },

  { from: "sending", event: "receive_ok", to: "idle" },
  { from: "sending", event: "receive_error", to: "error" },
  { from: "sending", event: "abort", to: "idle" },
  { from: "sending", event: "reset", to: "idle" },

  { from: "error", event: "send", to: "sending" },
  { from: "error", event: "reset", to: "idle" },
] as const;

export function transitionChatTurn(
  current: ChatTurnState,
  event: ChatTurnEvent
): ChatTurnState | null {
  for (const rule of CHAT_TURN_TRANSITIONS) {
    if (rule.from === current && rule.event === event) {
      return rule.to;
    }
  }
  return null;
}

export function computeNextChecklistId(items: readonly { readonly id: number }[]): number {
  let maxId = 0;
  for (const item of items) {
    if (Number.isInteger(item.id) && item.id > maxId) {
      maxId = item.id;
    }
  }
  return maxId + 1;
}
