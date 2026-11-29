/-
  AUTO-GENERATED FILE — DO NOT EDIT MANUALLY.
  Source of truth: lib/state/generation-pipeline.ts, lib/state/client-session.ts, lib/state/security-policy.ts
  Regenerate with: node scripts/export_state_tables.mjs
-/

namespace TripPlannerTables

-- ============================================================
-- 1. Two-Stage Generation Pipeline
-- ============================================================

inductive PipelineState where
  | idle
  | validating
  | researchingStage1
  | structuringStage2
  | enriching
  | completed
  | failed
  | cancelled
  deriving Repr, DecidableEq, BEq

def allPipelineStates : List PipelineState := [.idle, .validating, .researchingStage1, .structuringStage2, .enriching, .completed, .failed, .cancelled]

inductive PipelineEvent where
  | start
  | validationOk
  | validationFailed
  | stage1Ok
  | stage1Empty
  | stage1Failed
  | stage2Ok
  | stage2Failed
  | enrichmentOk
  | enrichmentDegraded
  | abort
  deriving Repr, DecidableEq, BEq

def allPipelineEvents : List PipelineEvent := [.start, .validationOk, .validationFailed, .stage1Ok, .stage1Empty, .stage1Failed, .stage2Ok, .stage2Failed, .enrichmentOk, .enrichmentDegraded, .abort]

inductive PipelineErrorCode where
  | invalidJson
  | validationError
  | payloadTooLarge
  | missingApiKey
  | rateLimited
  | upstreamTimeout
  | upstreamEmpty
  | upstreamError
  | parseError
  | aborted
  | internalError
  deriving Repr, DecidableEq, BEq

def allPipelineErrorCodes : List PipelineErrorCode := [.invalidJson, .validationError, .payloadTooLarge, .missingApiKey, .rateLimited, .upstreamTimeout, .upstreamEmpty, .upstreamError, .parseError, .aborted, .internalError]

def pipelineTerminalStates : List PipelineState := [.completed, .failed, .cancelled]

def isTerminalPipelineState (s : PipelineState) : Bool :=
  pipelineTerminalStates.contains s

def pipelineTransitions : List (PipelineState × PipelineEvent × PipelineState) := [
  (.idle, .start, .validating),
  (.validating, .validationOk, .researchingStage1),
  (.validating, .validationFailed, .failed),
  (.validating, .abort, .cancelled),
  (.researchingStage1, .stage1Ok, .structuringStage2),
  (.researchingStage1, .stage1Empty, .failed),
  (.researchingStage1, .stage1Failed, .failed),
  (.researchingStage1, .abort, .cancelled),
  (.structuringStage2, .stage2Ok, .enriching),
  (.structuringStage2, .stage2Failed, .failed),
  (.structuringStage2, .abort, .cancelled),
  (.enriching, .enrichmentOk, .completed),
  (.enriching, .enrichmentDegraded, .completed),
  (.enriching, .abort, .cancelled)
]

def transitionPipeline (s : PipelineState) (e : PipelineEvent) : Option PipelineState :=
  match pipelineTransitions.find? (fun entry => entry.1 == s && entry.2.1 == e) with
  | some entry => some entry.2.2
  | none => none

def stageBudgetValidating : Nat := 1000
def stageBudgetStage1 : Nat := 30000
def stageBudgetStage2 : Nat := 20000
def stageBudgetEnriching : Nat := 8000
def stageBudgetTotal : Nat := 60000

def errorClassificationTable : List (PipelineErrorCode × Nat × Bool) := [
  (.invalidJson, 400, false),
  (.validationError, 400, false),
  (.payloadTooLarge, 413, false),
  (.missingApiKey, 500, false),
  (.rateLimited, 429, true),
  (.upstreamTimeout, 504, true),
  (.upstreamEmpty, 502, true),
  (.upstreamError, 502, true),
  (.parseError, 502, true),
  (.aborted, 499, false),
  (.internalError, 500, false)
]

def classifyError (c : PipelineErrorCode) : Option (Nat × Bool) :=
  match errorClassificationTable.find? (fun entry => entry.1 == c) with
  | some entry => some entry.2
  | none => none

-- ============================================================
-- 2. Client Trip Session & Chat Turn State Machines
-- ============================================================

inductive ClientViewState where
  | setup
  | loading
  | itinerary
  deriving Repr, DecidableEq, BEq

def allClientViewStates : List ClientViewState := [.setup, .loading, .itinerary]

inductive ClientSessionEvent where
  | submitGenerate
  | generateSuccess
  | generateFailure
  | generateCancelled
  | loadSavedTrip
  | importSharedTrip
  | reset
  deriving Repr, DecidableEq, BEq

def allClientSessionEvents : List ClientSessionEvent := [.submitGenerate, .generateSuccess, .generateFailure, .generateCancelled, .loadSavedTrip, .importSharedTrip, .reset]

structure ClientTransitionRule where
  fromState : ClientViewState
  event : ClientSessionEvent
  toState : ClientViewState
  supersedesInflight : Bool
  requiresCurrentRequest : Bool
  deriving Repr, DecidableEq, BEq

def clientSessionTransitions : List ClientTransitionRule := [
  { fromState := .setup, event := .submitGenerate, toState := .loading, supersedesInflight := true, requiresCurrentRequest := false },
  { fromState := .setup, event := .loadSavedTrip, toState := .itinerary, supersedesInflight := true, requiresCurrentRequest := false },
  { fromState := .setup, event := .importSharedTrip, toState := .itinerary, supersedesInflight := true, requiresCurrentRequest := false },
  { fromState := .setup, event := .reset, toState := .setup, supersedesInflight := true, requiresCurrentRequest := false },
  { fromState := .loading, event := .submitGenerate, toState := .loading, supersedesInflight := true, requiresCurrentRequest := false },
  { fromState := .loading, event := .generateSuccess, toState := .itinerary, supersedesInflight := false, requiresCurrentRequest := true },
  { fromState := .loading, event := .generateFailure, toState := .setup, supersedesInflight := false, requiresCurrentRequest := true },
  { fromState := .loading, event := .generateCancelled, toState := .setup, supersedesInflight := false, requiresCurrentRequest := true },
  { fromState := .loading, event := .loadSavedTrip, toState := .itinerary, supersedesInflight := true, requiresCurrentRequest := false },
  { fromState := .loading, event := .importSharedTrip, toState := .itinerary, supersedesInflight := true, requiresCurrentRequest := false },
  { fromState := .loading, event := .reset, toState := .setup, supersedesInflight := true, requiresCurrentRequest := false },
  { fromState := .itinerary, event := .submitGenerate, toState := .loading, supersedesInflight := true, requiresCurrentRequest := false },
  { fromState := .itinerary, event := .loadSavedTrip, toState := .itinerary, supersedesInflight := true, requiresCurrentRequest := false },
  { fromState := .itinerary, event := .importSharedTrip, toState := .itinerary, supersedesInflight := true, requiresCurrentRequest := false },
  { fromState := .itinerary, event := .reset, toState := .setup, supersedesInflight := true, requiresCurrentRequest := false }
]

def lookupClientTransition (s : ClientViewState) (e : ClientSessionEvent) : Option ClientTransitionRule :=
  clientSessionTransitions.find? (fun r => r.fromState == s && r.event == e)

inductive ChatTurnState where
  | idle
  | sending
  | error
  deriving Repr, DecidableEq, BEq

def allChatTurnStates : List ChatTurnState := [.idle, .sending, .error]

inductive ChatTurnEvent where
  | send
  | receiveOk
  | receiveError
  | abort
  | reset
  deriving Repr, DecidableEq, BEq

def allChatTurnEvents : List ChatTurnEvent := [.send, .receiveOk, .receiveError, .abort, .reset]

def chatTurnTransitions : List (ChatTurnState × ChatTurnEvent × ChatTurnState) := [
  (.idle, .send, .sending),
  (.idle, .reset, .idle),
  (.sending, .receiveOk, .idle),
  (.sending, .receiveError, .error),
  (.sending, .abort, .idle),
  (.sending, .reset, .idle),
  (.error, .send, .sending),
  (.error, .reset, .idle)
]

def transitionChatTurn (s : ChatTurnState) (e : ChatTurnEvent) : Option ChatTurnState :=
  match chatTurnTransitions.find? (fun entry => entry.1 == s && entry.2.1 == e) with
  | some entry => some entry.2.2
  | none => none

-- ============================================================
-- 3. Security Policy, URL Schemes, Share Codec & Domain Bounds
-- ============================================================

inductive UrlScheme where
  | https
  | http
  | javascript
  | data
  | vbscript
  | file
  | blob
  deriving Repr, DecidableEq, BEq

def allUrlSchemes : List UrlScheme := [.https, .http, .javascript, .data, .vbscript, .file, .blob]

structure UrlSchemePolicyRule where
  scheme : UrlScheme
  allowExternalLink : Bool
  allowImageSrc : Bool
  allowExternalFetch : Bool
  deriving Repr, DecidableEq, BEq

def urlSchemePolicyTable : List UrlSchemePolicyRule := [
  { scheme := .https, allowExternalLink := true, allowImageSrc := true, allowExternalFetch := true },
  { scheme := .http, allowExternalLink := true, allowImageSrc := false, allowExternalFetch := false },
  { scheme := .javascript, allowExternalLink := false, allowImageSrc := false, allowExternalFetch := false },
  { scheme := .data, allowExternalLink := false, allowImageSrc := false, allowExternalFetch := false },
  { scheme := .vbscript, allowExternalLink := false, allowImageSrc := false, allowExternalFetch := false },
  { scheme := .file, allowExternalLink := false, allowImageSrc := false, allowExternalFetch := false },
  { scheme := .blob, allowExternalLink := false, allowImageSrc := false, allowExternalFetch := false }
]

def lookupUrlSchemeRule (u : UrlScheme) : Option UrlSchemePolicyRule :=
  urlSchemePolicyTable.find? (fun r => r.scheme == u)

inductive ShareCodecTag where
  | v1
  deriving Repr, DecidableEq, BEq

def allShareCodecTags : List ShareCodecTag := [.v1]

structure ShareCodecRule where
  tag : ShareCodecTag
  supported : Bool
  maxEncodedChars : Nat
  maxDecodedBytes : Nat
  maxStops : Nat
  maxChecklistItems : Nat
  deriving Repr, DecidableEq, BEq

def shareCodecTable : List ShareCodecRule := [
  { tag := .v1, supported := true, maxEncodedChars := 24576, maxDecodedBytes := 16384, maxStops := 12, maxChecklistItems := 50 }
]

def lookupShareCodecRule (t : ShareCodecTag) : Option ShareCodecRule :=
  shareCodecTable.find? (fun r => r.tag == t)

inductive TripStyle where
  | culture
  | food
  | nature
  | custom
  deriving Repr, DecidableEq, BEq

def allTripStyles : List TripStyle := [.culture, .food, .nature, .custom]

def boundMinStops : Nat := 1
def boundMaxStops : Nat := 12
def boundTargetStops : Nat := 4
def boundMaxSavedTrips : Nat := 10
def boundMaxCityLength : Nat := 120
def boundMaxBasecampLength : Nat := 200
def boundMaxCustomStyleLength : Nat := 500
def boundMaxChatMessageLength : Nat := 2000
def boundMaxChatHistoryTurns : Nat := 30
def boundMaxChecklistItems : Nat := 50
def boundMaxApiBodyBytes : Nat := 65536
def boundMaxShareDecodedBytes : Nat := 16384
def boundMaxShareEncodedChars : Nat := 24576
def boundMaxUrlLength : Nat := 2048
def allowedExternalHostCount : Nat := 5
def allowedImageHostCount : Nat := 1
def allowedDeeplinkHostCount : Nat := 6

end TripPlannerTables
