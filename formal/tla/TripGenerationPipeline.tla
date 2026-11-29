------------------------ MODULE TripGenerationPipeline ------------------------
EXTENDS Naturals, FiniteSets

(*
  Models the two-stage grounded itinerary generation pipeline coupled with
  client-side request supersession (LatestRequestGuard + AbortController).

  Protocol safety invariants:
  - TypeOK: all variables remain within well-typed domains.
  - NoStaleResponseOverwrite: a superseded request can never overwrite a newer
    committed itinerary or clobber a reset/loading client session.
  - NoPartialStageCommit: no itinerary can be committed to the UI unless Stage 1
    succeeded non-empty AND Stage 2 structured/validated the itinerary.
  - BoundedSingleInflight: at most one generation pipeline runs in-flight at a time.
*)

CONSTANTS
  MaxRequests,
  EnforceRequestGuard,
  RequireStage2Structured,
  AbortOnSupersede

VARIABLES
  clientView,
  latestReqId,
  committedReqId,
  committedStage,
  reqState,
  reqStage1NonEmpty,
  reqStructured,
  responseDelivered

vars == <<clientView, latestReqId, committedReqId, committedStage,
          reqState, reqStage1NonEmpty, reqStructured, responseDelivered>>

ReqIds == 1..MaxRequests
PipelineStates == {"unused", "validating", "stage1", "stage2", "enriching",
                   "completed", "failed", "cancelled"}
ActiveStates == {"validating", "stage1", "stage2", "enriching"}
CommittedStages == {"none", "stage1_only", "structured", "enriched"}

ActiveReqs == { r \in ReqIds : reqState[r] \in ActiveStates }

TypeOK ==
  /\ clientView \in {"setup", "loading", "itinerary"}
  /\ latestReqId \in 0..MaxRequests
  /\ committedReqId \in 0..MaxRequests
  /\ committedStage \in CommittedStages
  /\ reqState \in [ReqIds -> PipelineStates]
  /\ reqStage1NonEmpty \in [ReqIds -> BOOLEAN]
  /\ reqStructured \in [ReqIds -> BOOLEAN]
  /\ responseDelivered \in [ReqIds -> BOOLEAN]

Init ==
  /\ clientView = "setup"
  /\ latestReqId = 0
  /\ committedReqId = 0
  /\ committedStage = "none"
  /\ reqState = [r \in ReqIds |-> "unused"]
  /\ reqStage1NonEmpty = [r \in ReqIds |-> FALSE]
  /\ reqStructured = [r \in ReqIds |-> FALSE]
  /\ responseDelivered = [r \in ReqIds |-> FALSE]

(* Client submits a new generation request; supersedes prior active work. *)
SubmitGenerate ==
  /\ latestReqId < MaxRequests
  /\ LET nextId == latestReqId + 1 IN
     /\ latestReqId' = nextId
     /\ clientView' = "loading"
     /\ committedReqId' = 0
     /\ committedStage' = "none"
     /\ reqState' = [r \in ReqIds |->
          IF r = nextId THEN "validating"
          ELSE IF AbortOnSupersede /\ r \in ActiveReqs THEN "cancelled"
          ELSE reqState[r]]
     /\ UNCHANGED <<reqStage1NonEmpty, reqStructured, responseDelivered>>

(* Server validation step succeeds -> Stage 1 grounding research *)
ValidationPass(r) ==
  /\ reqState[r] = "validating"
  /\ reqState' = [reqState EXCEPT ![r] = "stage1"]
  /\ UNCHANGED <<clientView, latestReqId, committedReqId, committedStage,
                 reqStage1NonEmpty, reqStructured, responseDelivered>>

(* Server validation step fails *)
ValidationFail(r) ==
  /\ reqState[r] = "validating"
  /\ reqState' = [reqState EXCEPT ![r] = "failed"]
  /\ UNCHANGED <<clientView, latestReqId, committedReqId, committedStage,
                 reqStage1NonEmpty, reqStructured, responseDelivered>>

(* Stage 1 returns non-empty grounded text -> Stage 2 JSON structuring *)
Stage1Success(r) ==
  /\ reqState[r] = "stage1"
  /\ reqState' = [reqState EXCEPT ![r] = "stage2"]
  /\ reqStage1NonEmpty' = [reqStage1NonEmpty EXCEPT ![r] = TRUE]
  /\ UNCHANGED <<clientView, latestReqId, committedReqId, committedStage,
                 reqStructured, responseDelivered>>

(* Stage 1 returns empty output: fixed fails cleanly; buggy skips Stage 2 to completed *)
Stage1Empty(r) ==
  /\ reqState[r] = "stage1"
  /\ IF RequireStage2Structured
     THEN reqState' = [reqState EXCEPT ![r] = "failed"]
     ELSE reqState' = [reqState EXCEPT ![r] = "completed"]
  /\ UNCHANGED <<clientView, latestReqId, committedReqId, committedStage,
                 reqStage1NonEmpty, reqStructured, responseDelivered>>

(* Stage 2 parses & Zod-validates JSON -> Stage 3 Pexels enrichment *)
Stage2Success(r) ==
  /\ reqState[r] = "stage2"
  /\ reqState' = [reqState EXCEPT ![r] = "enriching"]
  /\ reqStructured' = [reqStructured EXCEPT ![r] = TRUE]
  /\ UNCHANGED <<clientView, latestReqId, committedReqId, committedStage,
                 reqStage1NonEmpty, responseDelivered>>

(* Stage 2 fails parsing/validation *)
Stage2Fail(r) ==
  /\ reqState[r] = "stage2"
  /\ reqState' = [reqState EXCEPT ![r] = "failed"]
  /\ UNCHANGED <<clientView, latestReqId, committedReqId, committedStage,
                 reqStage1NonEmpty, reqStructured, responseDelivered>>

(* Stage 3 finishes (either full images or graceful degradation) *)
EnrichmentComplete(r) ==
  /\ reqState[r] = "enriching"
  /\ reqState' = [reqState EXCEPT ![r] = "completed"]
  /\ UNCHANGED <<clientView, latestReqId, committedReqId, committedStage,
                 reqStage1NonEmpty, reqStructured, responseDelivered>>

(* Server response arrives at client UI *)
DeliverSuccessResponse(r) ==
  /\ reqState[r] = "completed"
  /\ ~responseDelivered[r]
  /\ responseDelivered' = [responseDelivered EXCEPT ![r] = TRUE]
  /\ IF (~EnforceRequestGuard) \/ (r = latestReqId /\ clientView = "loading")
     THEN /\ clientView' = "itinerary"
          /\ committedReqId' = r
          /\ committedStage' = IF reqStructured[r] THEN "enriched" ELSE "stage1_only"
     ELSE UNCHANGED <<clientView, committedReqId, committedStage>>
  /\ UNCHANGED <<latestReqId, reqState, reqStage1NonEmpty, reqStructured>>

(* Server error arrives at client UI *)
DeliverFailureResponse(r) ==
  /\ reqState[r] = "failed"
  /\ ~responseDelivered[r]
  /\ responseDelivered' = [responseDelivered EXCEPT ![r] = TRUE]
  /\ IF (~EnforceRequestGuard) \/ (r = latestReqId /\ clientView = "loading")
     THEN /\ clientView' = "setup"
          /\ committedReqId' = 0
          /\ committedStage' = "none"
     ELSE UNCHANGED <<clientView, committedReqId, committedStage>>
  /\ UNCHANGED <<latestReqId, reqState, reqStage1NonEmpty, reqStructured>>

(* User resets session back to setup *)
ClientReset ==
  /\ clientView /= "setup"
  /\ clientView' = "setup"
  /\ committedReqId' = 0
  /\ committedStage' = "none"
  /\ reqState' = [r \in ReqIds |->
       IF AbortOnSupersede /\ r \in ActiveReqs THEN "cancelled" ELSE reqState[r]]
  /\ UNCHANGED <<latestReqId, reqStage1NonEmpty, reqStructured, responseDelivered>>

Next ==
  \/ SubmitGenerate
  \/ ClientReset
  \/ \E r \in ReqIds :
       \/ ValidationPass(r)
       \/ ValidationFail(r)
       \/ Stage1Success(r)
       \/ Stage1Empty(r)
       \/ Stage2Success(r)
       \/ Stage2Fail(r)
       \/ EnrichmentComplete(r)
       \/ DeliverSuccessResponse(r)
       \/ DeliverFailureResponse(r)

Spec == Init /\ [][Next]_vars

(* Real safety invariants *)

NoStaleResponseOverwrite ==
  committedReqId > 0 => (committedReqId = latestReqId /\ clientView = "itinerary")

NoPartialStageCommit ==
  committedReqId > 0 =>
    (committedStage \in {"structured", "enriched"}
     /\ reqStructured[committedReqId] = TRUE
     /\ reqStage1NonEmpty[committedReqId] = TRUE)

BoundedSingleInflight ==
  Cardinality(ActiveReqs) <= 1

=============================================================================
