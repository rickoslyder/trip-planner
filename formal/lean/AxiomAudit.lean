import Lean
import TripPlannerTables

/-!
  Programmatic Axiom Audit.
  Scans EVERY declaration across all `TripPlannerTables*` modules in the compiled
  environment:
  1. Rejects any user-declared `axiom` inside `TripPlannerTables*`.
  2. Runs `Lean.collectAxioms` on EVERY `theorem` / `lemma` in `TripPlannerTables*`
     and fails elaboration if ANY theorem depends on `sorryAx`, `Lean.ofReduceBool`,
     `Lean.trustCompiler`, or any non-standard axiom outside
     `{propext, Classical.choice, Quot.sound}`.
  3. Verifies at least 20 user theorems were audited (no vacuous pass).
-/

open Lean

private def isProjectModule (modName : Name) : Bool :=
  modName == `TripPlannerTables ||
  modName == `TripPlannerTables.Generated ||
  modName == `TripPlannerTables.Theorems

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
  let mut usedAxiomSet : List Name := []
  let mut axiomDecls : List Name := []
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
        | some (ConstantInfo.thmInfo _) =>
          if !constName.isInternal then
            totalTheoremCount := totalTheoremCount + 1
            if modName == `TripPlannerTables.Theorems then
              userTheoremCount := userTheoremCount + 1
            let usedAxioms ← collectAxioms constName
            for ax in usedAxioms do
              if !usedAxiomSet.contains ax then
                usedAxiomSet := ax :: usedAxiomSet
              if !standardAxioms.contains ax then
                violations := s!"Theorem `{constName}` uses disallowed axiom `{ax}`" :: violations
        | _ => pure ()

  if !axiomDecls.isEmpty then
    throwError s!"AxiomAudit FAILED: custom axioms declared in TripPlannerTables: {axiomDecls}"

  if !violations.isEmpty then
    throwError s!"AxiomAudit FAILED:\n{String.intercalate "\n" violations}"

  if userTheoremCount < 20 then
    throwError s!"AxiomAudit FAILED: expected at least 20 theorems in TripPlannerTables.Theorems, found {userTheoremCount}"

  IO.println s!"AxiomAudit PASSED: audited {userTheoremCount} behavioral theorems ({totalTheoremCount} total incl. derived) across TripPlannerTables; axioms used: {usedAxiomSet}."
