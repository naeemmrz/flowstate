import type { CompSpec, Gate, TransformSpec } from '@flowstate/schemas'

/** The engine's `WspImport` (crates/wsp/src/model.rs) with the fields this app reads, strictly typed. */
export interface ImportedGate {
  gate: Gate
  /** Population path as FlowJo shows it, e.g. `Time/Singlets/CD3+`. */
  path: string
  owning_group: string | null
  expected_count: number | null
}
export interface ImportedSample {
  name: string
  sample_id: string
  uri: string | null
  keywords: Record<string, string>
  groups: string[]
  compensation: (CompSpec & { name: string }) | null
  transforms: Record<string, TransformSpec>
  gates: ImportedGate[]
  expected_total: number | null
  counts: Record<string, number>
}
export interface ImportedWorkspace {
  format: string
  workspace_name: string
  flowjo_version: string | null
  samples: ImportedSample[]
  groups: { name: string; samples: string[] }[]
  warnings: string[]
  /**
   * Gates on Time are already in raw ticks (a FlowJo workspace, or FlowState's own Gating-ML).
   * Absent or false for other Gating-ML writers, which give Time in seconds.
   */
  time_in_ticks?: boolean
}
