----------------------- MODULE ClientSessionAndStorage -----------------------
EXTENDS Naturals, Sequences

(*
  Models client-side persistence (`localStorage` saved-trips list + schema validation
  gating + oldest-other-trip quota eviction + separate `STORAGE_VERSION_KEY` write +
  corrupt-entry quarantine), untrusted share-URL import validation, and chat turn
  ordering with single-inflight exclusivity.

  Protocol safety invariants:
  - TypeOK: all variables remain within well-typed domains.
  - ChatSingleInflightExclusive: at most one chat request is in-flight at a time
    and active in-flight work implies chatState = "sending".
  - NoCorruptTripCommitted: an untrusted/corrupt share link can never become the
    active committed trip.
  - StorageAlwaysValidAndMonotonic: app writes never persist unvalidated entries
    and reported storageVersion never exceeds persisted STORAGE_VERSION_KEY.
  - UpdatedTripPreservedOnQuotaEviction: updating an older trip under tight quota
    never evicts the very trip reported as updated.
*)

CONSTANTS
  MaxVersion,
  MaxChatTurns,
  EnforceChatMutex,
  ValidateSharePayload,
  EnforceStorageValidation,
  EnforceVersionAtomicity,
  ProtectUpdatedTrip

VARIABLES
  storedEntries,
  persistedVersion,
  reportedVersion,
  externalCorruption,
  quarantinedCount,
  lastWriteStatus,
  lastUpdatedTrip,
  activeTrip,
  lastImportStatus,
  chatState,
  chatInflightCount,
  chatSeq

vars == <<storedEntries, persistedVersion, reportedVersion, externalCorruption,
          quarantinedCount, lastWriteStatus, lastUpdatedTrip, activeTrip,
          lastImportStatus, chatState, chatInflightCount, chatSeq>>

TripEntries == {"t1", "t2", "bad"}
StoredSeqs == {<<>>, <<"t1">>, <<"t2">>, <<"t2", "t1">>, <<"bad">>}
WriteStatuses == {"idle", "saved", "updated", "rejected_invalid", "saved_version_unchanged"}
UpdatedTrips == {"none", "t1", "t2"}
ActiveTrips == {"none", "local", "shared_valid", "shared_corrupt"}
ImportStatuses == {"none", "imported", "rejected"}
ChatStates == {"idle", "sending", "error"}

Max(a, b) == IF a >= b THEN a ELSE b

TypeOK ==
  /\ storedEntries \in StoredSeqs
  /\ persistedVersion \in 0..MaxVersion
  /\ reportedVersion \in 0..MaxVersion
  /\ externalCorruption \in BOOLEAN
  /\ quarantinedCount \in 0..2
  /\ lastWriteStatus \in WriteStatuses
  /\ lastUpdatedTrip \in UpdatedTrips
  /\ activeTrip \in ActiveTrips
  /\ lastImportStatus \in ImportStatuses
  /\ chatState \in ChatStates
  /\ chatInflightCount \in 0..2
  /\ chatSeq \in 0..MaxChatTurns

Init ==
  /\ storedEntries = <<>>
  /\ persistedVersion = 0
  /\ reportedVersion = 0
  /\ externalCorruption = FALSE
  /\ quarantinedCount = 0
  /\ lastWriteStatus = "idle"
  /\ lastUpdatedTrip = "none"
  /\ activeTrip = "none"
  /\ lastImportStatus = "none"
  /\ chatState = "idle"
  /\ chatInflightCount = 0
  /\ chatSeq = 0

(* Save a schema-valid trip locally; prepends newer "t2" ahead of older "t1" *)
SaveValidTrip ==
  /\ ~externalCorruption
  /\ storedEntries \in {<<>>, <<"t1">>}
  /\ persistedVersion < MaxVersion
  /\ storedEntries' = IF storedEntries = <<>> THEN <<"t1">> ELSE <<"t2", "t1">>
  /\ persistedVersion' = persistedVersion + 1
  /\ reportedVersion' = Max(reportedVersion, persistedVersion + 1)
  /\ lastWriteStatus' = "saved"
  /\ activeTrip' = "local"
  /\ UNCHANGED <<externalCorruption, quarantinedCount, lastUpdatedTrip,
                 lastImportStatus, chatState, chatInflightCount, chatSeq>>

(* Attempt to save an invalid/oversized trip:
   Fixed rejects before write (observable rejected_invalid status);
   Buggy persists "bad" directly to STORAGE_KEY and falsely reports saved. *)
SaveInvalidTripAttempt ==
  /\ ~externalCorruption
  /\ activeTrip /= "none"
  /\ lastWriteStatus /= "rejected_invalid"
  /\ IF EnforceStorageValidation
     THEN /\ lastWriteStatus' = "rejected_invalid"
          /\ UNCHANGED <<storedEntries, persistedVersion, reportedVersion,
                         externalCorruption, quarantinedCount, lastUpdatedTrip,
                         activeTrip, lastImportStatus, chatState, chatInflightCount, chatSeq>>
     ELSE /\ storedEntries' = <<"bad">>
          /\ lastWriteStatus' = "saved"
          /\ lastUpdatedTrip' = "none"
          /\ UNCHANGED <<persistedVersion, reportedVersion, externalCorruption,
                         quarantinedCount, activeTrip, lastImportStatus,
                         chatState, chatInflightCount, chatSeq>>

(* Update oldest trip "t1" in <<"t2", "t1">> when quota fits only 1 trip:
   Fixed evicts the OTHER oldest entry ("t2") and preserves "t1";
   Buggy evicts tail ("t1") while returning "t1" as successfully updated. *)
UpdateOldestTripUnderTightQuota ==
  /\ ~externalCorruption
  /\ storedEntries = <<"t2", "t1">>
  /\ persistedVersion < MaxVersion
  /\ IF ProtectUpdatedTrip
     THEN /\ storedEntries' = <<"t1">>
          /\ lastUpdatedTrip' = "t1"
          /\ lastWriteStatus' = "updated"
          /\ persistedVersion' = persistedVersion + 1
          /\ reportedVersion' = Max(reportedVersion, persistedVersion + 1)
     ELSE /\ storedEntries' = SubSeq(storedEntries, 1, Len(storedEntries) - 1)
          /\ lastUpdatedTrip' = "t1"
          /\ lastWriteStatus' = "updated"
          /\ persistedVersion' = persistedVersion + 1
          /\ reportedVersion' = Max(reportedVersion, persistedVersion + 1)
  /\ UNCHANGED <<externalCorruption, quarantinedCount, activeTrip,
                 lastImportStatus, chatState, chatInflightCount, chatSeq>>

(* Two-key write where STORAGE_KEY succeeds but STORAGE_VERSION_KEY hits quota:
   Fixed returns persistedVersion (no unpersisted increment);
   Buggy returns persistedVersion + 1 despite version-key write failure, causing regression. *)
SaveWithVersionKeyQuotaFailure ==
  /\ ~externalCorruption
  /\ storedEntries \in {<<>>, <<"t1">>}
  /\ persistedVersion < MaxVersion
  /\ lastWriteStatus /= "saved_version_unchanged"
  /\ storedEntries' = IF storedEntries = <<>> THEN <<"t1">> ELSE <<"t2", "t1">>
  /\ activeTrip' = "local"
  /\ persistedVersion' = persistedVersion
  /\ IF EnforceVersionAtomicity
     THEN /\ reportedVersion' = reportedVersion
          /\ lastWriteStatus' = "saved_version_unchanged"
     ELSE /\ reportedVersion' = persistedVersion + 1
          /\ lastWriteStatus' = "saved"
  /\ UNCHANGED <<externalCorruption, quarantinedCount, lastUpdatedTrip,
                 lastImportStatus, chatState, chatInflightCount, chatSeq>>

(* Another tab or external edit corrupts raw localStorage *)
ExternalTabCorruptsStorage ==
  /\ ~externalCorruption
  /\ Len(storedEntries) > 0
  /\ quarantinedCount < 2
  /\ storedEntries' = <<"bad">>
  /\ externalCorruption' = TRUE
  /\ lastUpdatedTrip' = "none"
  /\ UNCHANGED <<persistedVersion, reportedVersion, quarantinedCount,
                 lastWriteStatus, activeTrip, lastImportStatus,
                 chatState, chatInflightCount, chatSeq>>

(* getSavedTrips() detects corrupt data, moves it to quarantine key, and heals STORAGE_KEY *)
ReadAndQuarantineCorruptStorage ==
  /\ externalCorruption = TRUE
  /\ storedEntries = <<"bad">>
  /\ quarantinedCount < 2
  /\ storedEntries' = <<>>
  /\ externalCorruption' = FALSE
  /\ quarantinedCount' = quarantinedCount + 1
  /\ UNCHANGED <<persistedVersion, reportedVersion, lastWriteStatus,
                 lastUpdatedTrip, activeTrip, lastImportStatus,
                 chatState, chatInflightCount, chatSeq>>

(* Import a schema-valid v1 share URL *)
ImportValidShareLink ==
  /\ (activeTrip /= "shared_valid" \/ lastImportStatus /= "imported" \/ chatInflightCount > 0)
  /\ activeTrip' = "shared_valid"
  /\ lastImportStatus' = "imported"
  /\ chatState' = "idle"
  /\ chatInflightCount' = 0
  /\ UNCHANGED <<storedEntries, persistedVersion, reportedVersion, externalCorruption,
                 quarantinedCount, lastWriteStatus, lastUpdatedTrip, chatSeq>>

(* Receive a malformed or malicious share URL:
   Fixed rejects with observable error status and preserves activeTrip;
   Buggy commits shared_corrupt directly as activeTrip. *)
ImportMaliciousShareLink ==
  /\ lastImportStatus /= "rejected"
  /\ IF ValidateSharePayload
     THEN /\ lastImportStatus' = "rejected"
          /\ UNCHANGED <<storedEntries, persistedVersion, reportedVersion, externalCorruption,
                         quarantinedCount, lastWriteStatus, lastUpdatedTrip, activeTrip,
                         chatState, chatInflightCount, chatSeq>>
     ELSE /\ activeTrip' = "shared_corrupt"
          /\ lastImportStatus' = "imported"
          /\ UNCHANGED <<storedEntries, persistedVersion, reportedVersion, externalCorruption,
                         quarantinedCount, lastWriteStatus, lastUpdatedTrip,
                         chatState, chatInflightCount, chatSeq>>

(* User sends a chat message *)
ChatSend ==
  /\ activeTrip /= "none"
  /\ chatSeq < MaxChatTurns
  /\ IF EnforceChatMutex
     THEN /\ chatState \in {"idle", "error"}
          /\ chatInflightCount = 0
          /\ chatState' = "sending"
          /\ chatInflightCount' = 1
     ELSE /\ chatInflightCount < 2
          /\ chatState' = "sending"
          /\ chatInflightCount' = chatInflightCount + 1
  /\ UNCHANGED <<storedEntries, persistedVersion, reportedVersion, externalCorruption,
                 quarantinedCount, lastWriteStatus, lastUpdatedTrip, activeTrip,
                 lastImportStatus, chatSeq>>

(* Chat assistant reply arrives *)
ChatReceiveOk ==
  /\ chatInflightCount > 0
  /\ chatSeq < MaxChatTurns
  /\ chatInflightCount' = chatInflightCount - 1
  /\ chatSeq' = chatSeq + 1
  /\ chatState' = IF chatInflightCount = 1 THEN "idle" ELSE "sending"
  /\ UNCHANGED <<storedEntries, persistedVersion, reportedVersion, externalCorruption,
                 quarantinedCount, lastWriteStatus, lastUpdatedTrip, activeTrip,
                 lastImportStatus>>

(* Chat request fails with network/upstream error *)
ChatReceiveError ==
  /\ chatInflightCount > 0
  /\ chatInflightCount' = chatInflightCount - 1
  /\ chatState' = IF chatInflightCount = 1 THEN "error" ELSE "sending"
  /\ UNCHANGED <<storedEntries, persistedVersion, reportedVersion, externalCorruption,
                 quarantinedCount, lastWriteStatus, lastUpdatedTrip, activeTrip,
                 lastImportStatus, chatSeq>>

(* User closes/aborts chat session *)
ChatAbort ==
  /\ chatState /= "idle" \/ chatInflightCount > 0
  /\ chatState' = "idle"
  /\ chatInflightCount' = 0
  /\ UNCHANGED <<storedEntries, persistedVersion, reportedVersion, externalCorruption,
                 quarantinedCount, lastWriteStatus, lastUpdatedTrip, activeTrip,
                 lastImportStatus, chatSeq>>

Next ==
  \/ SaveValidTrip
  \/ SaveInvalidTripAttempt
  \/ UpdateOldestTripUnderTightQuota
  \/ SaveWithVersionKeyQuotaFailure
  \/ ExternalTabCorruptsStorage
  \/ ReadAndQuarantineCorruptStorage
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
  activeTrip /= "shared_corrupt"

StorageAlwaysValidAndMonotonic ==
  /\ reportedVersion <= persistedVersion
  /\ (~externalCorruption => \A i \in 1..Len(storedEntries) : storedEntries[i] /= "bad")

UpdatedTripPreservedOnQuotaEviction ==
  lastUpdatedTrip /= "none" => \E i \in 1..Len(storedEntries) : storedEntries[i] = lastUpdatedTrip

=============================================================================
