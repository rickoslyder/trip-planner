import Lake
open Lake DSL

package «TripPlannerTables» where
  leanOptions := #[
    ⟨`autoImplicit, false⟩
  ]

@[default_target]
lean_lib «TripPlannerTables» where
  roots := #[`TripPlannerTables, `AxiomAudit]
