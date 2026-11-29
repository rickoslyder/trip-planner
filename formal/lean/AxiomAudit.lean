import Lean
import TripPlannerTables

/-!
  Programmatic Axiom Audit.
  Scans EVERY declaration across all `TripPlannerTables*` modules in the compiled
  environment (`modName.getRoot == `TripPlannerTables`):
  1. Rejects any user-declared `axiom` or `opaque` inside `TripPlannerTables*`.
  2. Runs `Lean.collectAxioms` on EVERY non-internal `theorem` / `lemma` AND
     EVERY non-internal `def` (`ConstantInfo.defnInfo`) in `TripPlannerTables*`,
     failing elaboration if ANY declaration depends on `sorryAx`, `Lean.ofReduceBool`,
     `Lean.trustCompiler`, or any non-standard axiom outside
     `{propext, Classical.choice, Quot.sound}`.
  3. Verifies at least 30 user theorems (20 behavioral + 10 enum completeness)
     and definitions were audited (no vacuous pass).
-/

open Lean

private def isProjectModule (modName : Name) : Bool :=
  modName.getRoot == `TripPlannerTables

private def isCompilerSpecialization (n : Name) : Bool :=
  let s := n.toString
  n.isInternal || (s.splitOn "._spec_").length > 1 || (s.splitOn "._at.").length > 1

private def standardAxioms : List Name :=
  [``propext, ``Classical.choice, ``Quot.sound]

#eval show CoreM Unit from do
  let env ← getEnv
  let modNames := env.header.moduleNames
  let modData := env.header.moduleData

  let mut totalTheoremCount : Nat := 0
  let mut userTheoremCount : Nat := 0
  let mut totalDefCount : Nat := 0
  let mut usedAxiomSet : List Name := []
  let mut axiomDecls : List Name := []
  let mut opaqueDecls : List Name := []
  let mut violations : List String := []

  for idx in [:modNames.size] do
    let modName := modNames[idx]!
    if isProjectModule modName then
      let data := modData[idx]!
      for constName in data.constNames do
        match env.find? constName with
        | some (ConstantInfo.axiomInfo _) =>
          if !isCompilerSpecialization constName then
            axiomDecls := constName :: axiomDecls
        | some (ConstantInfo.opaqueInfo _) =>
          if !isCompilerSpecialization constName then
            opaqueDecls := constName :: opaqueDecls
        | some (ConstantInfo.thmInfo _) =>
          if !isCompilerSpecialization constName then
            totalTheoremCount := totalTheoremCount + 1
            let isAutoEqLemma := (constName.toString.splitOn ".eq_").length > 1
            if modName == `TripPlannerTables.Theorems && !isAutoEqLemma then
              userTheoremCount := userTheoremCount + 1
            let usedAxioms ← collectAxioms constName
            for ax in usedAxioms do
              if !usedAxiomSet.contains ax then
                usedAxiomSet := ax :: usedAxiomSet
              if !standardAxioms.contains ax then
                violations := s!"Theorem `{constName}` uses disallowed axiom `{ax}`" :: violations
        | some (ConstantInfo.defnInfo _) =>
          if !isCompilerSpecialization constName then
            totalDefCount := totalDefCount + 1
            let usedAxioms ← collectAxioms constName
            for ax in usedAxioms do
              if !usedAxiomSet.contains ax then
                usedAxiomSet := ax :: usedAxiomSet
              if !standardAxioms.contains ax then
                violations := s!"Definition `{constName}` uses disallowed axiom `{ax}`" :: violations
        | _ => pure ()

  if !axiomDecls.isEmpty then
    throwError s!"AxiomAudit FAILED: custom axioms declared in TripPlannerTables: {axiomDecls}"

  if !opaqueDecls.isEmpty then
    throwError s!"AxiomAudit FAILED: custom opaque declarations in TripPlannerTables: {opaqueDecls}"

  if !violations.isEmpty then
    throwError s!"AxiomAudit FAILED:\n{String.intercalate "\n" violations}"

  if userTheoremCount < 30 then
    throwError s!"AxiomAudit FAILED: expected at least 30 theorems in TripPlannerTables.Theorems, found {userTheoremCount}"

  if totalDefCount == 0 then
    throwError "AxiomAudit FAILED: expected non-zero definitions audited in TripPlannerTables"

  IO.println s!"AxiomAudit PASSED: audited {userTheoremCount} user theorems ({totalTheoremCount} total theorems, {totalDefCount} definitions) across TripPlannerTables*; axioms used: {usedAxiomSet}."
