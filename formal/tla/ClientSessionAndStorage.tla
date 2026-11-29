----------------------- MODULE ClientSessionAndStorage -----------------------
EXTENDS Naturals

(*
  Models client-side persistence (`localStorage` + quota recovery + corrupt-entry
  quarantine), untrusted share-URL import vs local state, and chat turn ordering
  with single-inflight exclusivity.

  Protocol safety invariants:
  - TypeOK: all variables remain within well-typed domains.
  - ChatSingleInflightExclusive: at most one chat request is in-flight at a time
    and active in-flight work implies chatState = "sending".
  - NoCorruptTripCommitted: an untrusted/corrupt share link can never become the
    active committed trip.
  - StorageAlwaysValidAndMonotonic: persisted storage never enters a corrupted
    live state and storageVersion never regresses below lastObservedVersion.
*)

CONSTANTS
  MaxVersion,
  MaxChatTurns,
  EnforceChatMutex,
  ValidateSharePayload,
  EnforceStorageAtomicity

VARIABLES
  storageVersion,
  lastObservedVersion,
  persistedTripValid,
  quarantinedCount,
  activeTripSource,
  activeTripValid,
  chatState,
  chatInflightCount,
  chatSeq

vars == <<storageVersion, lastObservedVersion, persistedTripValid,
          quarantinedCount, activeTripSource, activeTripValid,
          chatState, chatInflightCount, chatSeq>>

TripSources == {"none", "local", "shared_valid", "shared_corrupt"}
ChatStates == {"idle", "sending", "error"}

TypeOK ==
  /\ storageVersion \in 0..MaxVersion
  /\ lastObservedVersion \in 0..MaxVersion
  /\ persistedTripValid \in BOOLEAN
  /\ quarantinedCount \in 0..2
  /\ activeTripSource \in TripSources
  /\ activeTripValid \in BOOLEAN
  /\ chatState \in ChatStates
  /\ chatInflightCount \in 0..2
  /\ chatSeq \in 0..MaxChatTurns

Init ==
  /\ storageVersion = 0
  /\ lastObservedVersion = 0
  /\ persistedTripValid = TRUE
  /\ quarantinedCount = 0
  /\ activeTripSource = "none"
  /\ activeTripValid = TRUE
  /\ chatState = "idle"
  /\ chatInflightCount = 0
  /\ chatSeq = 0

(* Save a valid trip locally with monotonic version bump *)
SaveTripSuccess ==
  /\ storageVersion < MaxVersion
  /\ storageVersion' = storageVersion + 1
  /\ lastObservedVersion' = IF storageVersion + 1 > lastObservedVersion
                            THEN storageVersion + 1
                            ELSE lastObservedVersion
  /\ persistedTripValid' = TRUE
  /\ activeTripSource' = "local"
  /\ activeTripValid' = TRUE
  /\ UNCHANGED <<quarantinedCount, chatState, chatInflightCount, chatSeq>>

(* QuotaExceededError during save: fixed preserves valid prior state; buggy corrupts live key *)
SaveTripQuotaExceeded ==
  /\ activeTripSource /= "none"
  /\ IF EnforceStorageAtomicity
     THEN UNCHANGED <<storageVersion, lastObservedVersion, persistedTripValid,
                      quarantinedCount, activeTripSource, activeTripValid,
                      chatState, chatInflightCount, chatSeq>>
     ELSE /\ persistedTripValid' = FALSE
          /\ UNCHANGED <<storageVersion, lastObservedVersion, quarantinedCount,
                         activeTripSource, activeTripValid, chatState,
                         chatInflightCount, chatSeq>>

(* Quarantine recovery when an external/tab write corrupts localStorage *)
QuarantineCorruptEntry ==
  /\ quarantinedCount < 2
  /\ quarantinedCount' = quarantinedCount + 1
  /\ persistedTripValid' = TRUE
  /\ UNCHANGED <<storageVersion, lastObservedVersion, activeTripSource,
                 activeTripValid, chatState, chatInflightCount, chatSeq>>

(* Import a schema-valid v1 share URL *)
ImportValidShareLink ==
  /\ activeTripSource' = "shared_valid"
  /\ activeTripValid' = TRUE
  /\ chatState' = "idle"
  /\ chatInflightCount' = 0
  /\ UNCHANGED <<storageVersion, lastObservedVersion, persistedTripValid,
                 quarantinedCount, chatSeq>>

(* Receive a malformed or malicious share URL (e.g. javascript: imageUrl / bad schema) *)
ImportMaliciousShareLink ==
  /\ IF ValidateSharePayload
     THEN UNCHANGED vars
     ELSE /\ activeTripSource' = "shared_corrupt"
          /\ activeTripValid' = FALSE
          /\ UNCHANGED <<storageVersion, lastObservedVersion, persistedTripValid,
                         quarantinedCount, chatState, chatInflightCount, chatSeq>>

(* User sends a chat message *)
ChatSend ==
  /\ activeTripSource /= "none"
  /\ chatSeq < MaxChatTurns
  /\ IF EnforceChatMutex
     THEN /\ chatState \in {"idle", "error"}
          /\ chatInflightCount = 0
          /\ chatState' = "sending"
          /\ chatInflightCount' = 1
     ELSE /\ chatInflightCount < 2
          /\ chatState' = "sending"
          /\ chatInflightCount' = chatInflightCount + 1
  /\ UNCHANGED <<storageVersion, lastObservedVersion, persistedTripValid,
                 quarantinedCount, activeTripSource, activeTripValid, chatSeq>>

(* Chat assistant reply arrives *)
ChatReceiveOk ==
  /\ chatInflightCount > 0
  /\ chatSeq < MaxChatTurns
  /\ chatInflightCount' = chatInflightCount - 1
  /\ chatSeq' = chatSeq + 1
  /\ chatState' = IF chatInflightCount = 1 THEN "idle" ELSE "sending"
  /\ UNCHANGED <<storageVersion, lastObservedVersion, persistedTripValid,
                 quarantinedCount, activeTripSource, activeTripValid>>

(* Chat request fails with network/upstream error *)
ChatReceiveError ==
  /\ chatInflightCount > 0
  /\ chatInflightCount' = chatInflightCount - 1
  /\ chatState' = IF chatInflightCount = 1 THEN "error" ELSE "sending"
  /\ UNCHANGED <<storageVersion, lastObservedVersion, persistedTripValid,
                 quarantinedCount, activeTripSource, activeTripValid, chatSeq>>

(* User closes/aborts chat session *)
ChatAbort ==
  /\ chatState /= "idle" \/ chatInflightCount > 0
  /\ chatState' = "idle"
  /\ chatInflightCount' = 0
  /\ UNCHANGED <<storageVersion, lastObservedVersion, persistedTripValid,
                 quarantinedCount, activeTripSource, activeTripValid, chatSeq>>

Next ==
  \/ SaveTripSuccess
  \/ SaveTripQuotaExceeded
  \/ QuarantineCorruptEntry
  \/ ImportValidShareLink
  \/ ImportMaliciousShareLink
  \/ ChatSend
  \/ ChatReceiveOk
  \/ ChatReceiveError
  \/ ChatAbort

Spec == Init /\ [][Next]_vars

(* Real safety invariants *)

ChatSingleInflightExclusive ==
  chatInflightCount <= 1 /\ (chatInflightCount = 1 => chatState = "sending")

NoCorruptTripCommitted ==
  activeTripSource /= "none" => activeTripValid = TRUE

StorageAlwaysValidAndMonotonic ==
  persistedTripValid = TRUE /\ storageVersion >= lastObservedVersion

=============================================================================
