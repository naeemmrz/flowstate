import type { AnalysisResult, BeadNormResult, DebarcodeResult, QcReport } from '@flowstate/engine'
import { create } from 'zustand'

export type StepStatus = 'pending' | 'running' | 'ready' | 'error'

/** Result payloads by step kind, recomputed on replay (also persisted in `StepDoc.summary` for quick display). */
export type StepResult =
  | { kind: 'analysis'; value: AnalysisResult; cached?: boolean }
  | { kind: 'qc'; value: { name: string; report: QcReport }[] }
  | { kind: 'bead'; value: { sampleId: string; result: BeadNormResult }[] }
  | { kind: 'debarcode'; value: { sampleId: string; result: DebarcodeResult }[] }
  | { kind: 'gauss'; value: { sampleId: string; n_keep: number }[] }

export interface StepProgress {
  /** 0..1 */
  fraction: number
  startedAt: number
}
interface StepsState {
  status: Record<string, StepStatus>
  results: Record<string, StepResult>
  errors: Record<string, string>
  /** Live progress of running analysis steps. */
  progress: Record<string, StepProgress>
  /**
   * Analysis steps computed again because the app was reloaded: 'restarted' when the run had not
   * finished, 'recomputed' when its saved result could not be reused.
   */
  restarted: Record<string, 'restarted' | 'recomputed'>
}
export const useSteps = create<StepsState>(() => ({
  status: {},
  results: {},
  errors: {},
  progress: {},
  restarted: {},
}))
export const setSteps = useSteps.setState
