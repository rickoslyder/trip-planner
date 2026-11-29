import TripPlannerTables.Generated

namespace TripPlannerTables

/-!
  Machine-checked behavioral invariants over the live-exported runtime tables
  from `lib/state/generation-pipeline.ts`, `lib/state/client-session.ts`, and
  `lib/state/security-policy.ts`.

  Every theorem below is proved purely by kernel reduction (`decide`), with
  zero `sorry`, zero `axiom`, and zero `native_decide`.
-/

/-- Helper: check that a list has no duplicate keys under BEq. -/
def hasNoDuplicateKeys {α : Type} [BEq α] : List α → Bool
  | [] => true
  | x :: xs => !(xs.contains x) && hasNoDuplicateKeys xs

/-- Helper: execute a finite trace of pipeline events from a starting state. -/
def runPipelineTrace : PipelineState → List PipelineEvent → Option PipelineState
  | s, [] => some s
  | s, e :: es =>
    match transitionPipeline s e with
    | some next => runPipelineTrace next es
    | none => none

-- ============================================================
-- Inductive Enum Completeness Lemmas (every constructor covered)
-- ============================================================

theorem allPipelineStates_complete : ∀ x : PipelineState, x ∈ allPipelineStates := by
  intro x; cases x <;> simp [allPipelineStates]

theorem allPipelineEvents_complete : ∀ x : PipelineEvent, x ∈ allPipelineEvents := by
  intro x; cases x <;> simp [allPipelineEvents]

theorem allPipelineErrorCodes_complete : ∀ x : PipelineErrorCode, x ∈ allPipelineErrorCodes := by
  intro x; cases x <;> simp [allPipelineErrorCodes]

theorem allClientViewStates_complete : ∀ x : ClientViewState, x ∈ allClientViewStates := by
  intro x; cases x <;> simp [allClientViewStates]

theorem allClientSessionEvents_complete : ∀ x : ClientSessionEvent, x ∈ allClientSessionEvents := by
  intro x; cases x <;> simp [allClientSessionEvents]

theorem allChatTurnStates_complete : ∀ x : ChatTurnState, x ∈ allChatTurnStates := by
  intro x; cases x <;> simp [allChatTurnStates]

theorem allChatTurnEvents_complete : ∀ x : ChatTurnEvent, x ∈ allChatTurnEvents := by
  intro x; cases x <;> simp [allChatTurnEvents]

theorem allUrlSchemes_complete : ∀ x : UrlScheme, x ∈ allUrlSchemes := by
  intro x; cases x <;> simp [allUrlSchemes]

theorem allShareCodecTags_complete : ∀ x : ShareCodecTag, x ∈ allShareCodecTags := by
  intro x; cases x <;> simp [allShareCodecTags]

theorem allTripStyles_complete : ∀ x : TripStyle, x ∈ allTripStyles := by
  intro x; cases x <;> simp [allTripStyles]

/-- 1. Pipeline transition table is deterministic: no duplicate `(from, event)` keys. -/
theorem pipeline_transitions_deterministic :
    hasNoDuplicateKeys (pipelineTransitions.map (fun t => (t.1, t.2.1))) = true := by
  decide

/-- 2. Every terminal pipeline state (`completed`, `failed`, `cancelled`) is strictly absorbing. -/
theorem pipeline_terminal_states_absorbing :
    (pipelineTerminalStates.all (fun s =>
      allPipelineEvents.all (fun e => (transitionPipeline s e).isNone))) = true := by
  decide

/-- 3. No single transition can jump into `completed` except from `enriching`. -/
theorem pipeline_only_enriching_reaches_completed :
    (pipelineTransitions.all (fun t =>
      !(t.2.2 == .completed) || t.1 == .enriching)) = true := by
  decide

/-- 4. Cannot skip Stage 1 (`validating` never reaches `structuringStage2` or `enriching`)
       and cannot skip Stage 2 (`researchingStage1` never reaches `enriching`). -/
theorem pipeline_no_stage_skipping :
    (pipelineTransitions.all (fun t =>
      (!(t.1 == .validating) || (t.2.2 != .structuringStage2 && t.2.2 != .enriching && t.2.2 != .completed)) &&
      (!(t.1 == .researchingStage1) || (t.2.2 != .enriching && t.2.2 != .completed)))) = true := by
  decide

/-- 5. Empty Stage 1 output from `researchingStage1` strictly fails (never structures or completes). -/
theorem pipeline_stage1_empty_always_fails :
    transitionPipeline .researchingStage1 .stage1Empty = some .failed := by
  decide

/-- 6. Degraded image enrichment still reaches `completed` gracefully (never crashes trip delivery). -/
theorem pipeline_enrichment_degraded_completes :
    transitionPipeline .enriching .enrichmentDegraded = some .completed := by
  decide

/-- 7. Every active (non-idle, non-terminal) pipeline state handles `abort` -> `cancelled`. -/
theorem pipeline_abort_from_every_active_state :
    (allPipelineStates.all (fun s =>
      if s == .idle || isTerminalPipelineState s then
        (transitionPipeline s .abort).isNone
      else
        transitionPipeline s .abort == some .cancelled)) = true := by
  decide

/-- 8. Canonical happy path executes end-to-end from `idle` to `completed`. -/
theorem pipeline_happy_path_reaches_completed :
    runPipelineTrace .idle [.start, .validationOk, .stage1Ok, .stage2Ok, .enrichmentOk] = some .completed := by
  decide

/-- 9. Degraded enrichment path also reaches `completed` cleanly from `idle`. -/
theorem pipeline_degraded_path_reaches_completed :
    runPipelineTrace .idle [.start, .validationOk, .stage1Ok, .stage2Ok, .enrichmentDegraded] = some .completed := by
  decide

/-- 10. All individual stage timeout budgets are strictly positive and sum within `stageBudgetTotal`. -/
theorem pipeline_stage_budgets_within_total :
    (stageBudgetValidating > 0 &&
     stageBudgetStage1 > 0 &&
     stageBudgetStage2 > 0 &&
     stageBudgetEnriching > 0 &&
     stageBudgetValidating + stageBudgetStage1 + stageBudgetStage2 + stageBudgetEnriching <= stageBudgetTotal) = true := by
  decide

/-- 11. Error classification table is total over all `PipelineErrorCode`s with valid 4xx/5xx HTTP codes
        and no duplicate error codes. -/
theorem error_classification_total_and_valid_http :
    (hasNoDuplicateKeys (errorClassificationTable.map (fun r => r.1)) &&
     allPipelineErrorCodes.all (fun c =>
       match classifyError c with
       | some (status, _) => status >= 400 && status <= 599
       | none => false)) = true := by
  decide

/-- 12. Client 400/413 errors are strictly non-retryable, while rate-limit (429) and timeout (504) are retryable. -/
theorem error_classification_retryability_sound :
    (errorClassificationTable.all (fun r =>
      let status := r.2.1
      let retryable := r.2.2
      if status == 400 || status == 413 || status == 499 then !retryable else true) &&
     classifyError .rateLimited == some (429, true) &&
     classifyError .upstreamTimeout == some (504, true) &&
     classifyError .payloadTooLarge == some (413, false)) = true := by
  decide

/-- 13. Client session transition table is deterministic: no duplicate `(fromState, event)` keys. -/
theorem client_session_transitions_deterministic :
    hasNoDuplicateKeys (clientSessionTransitions.map (fun r => (r.fromState, r.event))) = true := by
  decide

/-- 14. Async generation outcomes (`generateSuccess`, `generateFailure`, `generateCancelled`) ONLY apply
        in `loading` AND strictly require `requiresCurrentRequest = true` (preventing stale overwrites). -/
theorem client_session_async_outcomes_require_current_request :
    let asyncEvents : List ClientSessionEvent := [.generateSuccess, .generateFailure, .generateCancelled]
    (allClientViewStates.all (fun s =>
      asyncEvents.all (fun e =>
        match lookupClientTransition s e with
        | some rule => s == .loading && rule.requiresCurrentRequest == true && rule.supersedesInflight == false
        | none => s != .loading))) = true := by
  decide

/-- 15. Every user-initiated navigation/override (`submitGenerate`, `loadSavedTrip`, `importSharedTrip`, `reset`)
        is handled from every view state AND strictly supersedes in-flight work. -/
theorem client_session_user_overrides_supersede_inflight :
    let overrideEvents : List ClientSessionEvent := [.submitGenerate, .loadSavedTrip, .importSharedTrip, .reset]
    (allClientViewStates.all (fun s =>
      overrideEvents.all (fun e =>
        match lookupClientTransition s e with
        | some rule => rule.supersedesInflight == true && rule.requiresCurrentRequest == false
        | none => false))) = true := by
  decide

/-- 16. Chat turn state machine enforces strict single in-flight mutex and deterministic transitions. -/
theorem chat_turn_single_inflight_mutex :
    (hasNoDuplicateKeys (chatTurnTransitions.map (fun t => (t.1, t.2.1))) &&
     (transitionChatTurn .sending .send).isNone &&
     transitionChatTurn .idle .send == some .sending &&
     transitionChatTurn .error .send == some .sending) = true := by
  decide

/-- 17. Chat turn `reset` recovers cleanly to `idle` from every state. -/
theorem chat_turn_reset_always_recovers_to_idle :
    (allChatTurnStates.all (fun s => transitionChatTurn s .reset == some .idle)) = true := by
  decide

/-- 18. URL scheme policy is total over all schemes and strictly denies dangerous schemes
        (`javascript:`, `data:`, `vbscript:`, `file:`, `blob:`) in every context. -/
theorem url_scheme_policy_total_and_denies_dangerous_schemes :
    let dangerous : List UrlScheme := [.javascript, .data, .vbscript, .file, .blob]
    (hasNoDuplicateKeys (urlSchemePolicyTable.map (fun r => r.scheme)) &&
     allUrlSchemes.all (fun u => (lookupUrlSchemeRule u).isSome) &&
     dangerous.all (fun u =>
       match lookupUrlSchemeRule u with
       | some r => !r.allowExternalLink && !r.allowImageSrc && !r.allowExternalFetch
       | none => false)) = true := by
  decide

/-- 19. Image sources and external HTTP fetches are strictly HTTPS-only across the entire policy table. -/
theorem url_scheme_image_and_fetch_https_only :
    (urlSchemePolicyTable.all (fun r =>
      if r.allowImageSrc || r.allowExternalFetch then r.scheme == .https else true)) = true := by
  decide

/-- 20. Share codec version specs are exhaustive, bounded within API body limits, and consistent with domain bounds. -/
theorem share_codec_and_domain_bounds_consistent :
    (hasNoDuplicateKeys (shareCodecTable.map (fun r => r.tag)) &&
     allShareCodecTags.all (fun t =>
       match lookupShareCodecRule t with
       | some r =>
         r.maxDecodedBytes > 0 &&
         r.maxDecodedBytes <= r.maxEncodedChars &&
         r.maxDecodedBytes <= boundMaxApiBodyBytes &&
         r.maxStops == boundMaxStops &&
         r.maxChecklistItems == boundMaxChecklistItems
       | none => false) &&
     boundMinStops >= 1 &&
     boundMinStops <= boundTargetStops &&
     boundTargetStops <= boundMaxStops &&
     boundMaxSavedTrips > 0 &&
     boundMaxChatHistoryTurns > 0 &&
     boundMaxShareDecodedBytes <= boundMaxShareEncodedChars &&
     boundMaxShareDecodedBytes <= boundMaxApiBodyBytes &&
     boundMaxUrlLength > 0 &&
     allowedExternalHostCount > 0 &&
     allowedImageHostCount > 0 &&
     allowedDeeplinkHostCount > 0) = true := by
  decide

end TripPlannerTables
