import type { AnalysisResult } from '@flowstate/engine'
import { type StepDoc, useWorkspace } from '@flowstate/state'
import { useMemo } from 'react'
import { useRuntime } from '../../runtime'
import { type StepStatus, useSteps } from '../../runtime/steps'
import { type RunColumns, runColumns, stepKind } from './lib'

export interface Run {
  step: StepDoc
  status: StepStatus | 'pending'
  error: string | null
  result: AnalysisResult | null
  columns: RunColumns | null
}

/** Analysis steps of the document, newest first, joined with their live status and result. */
export function useRuns(): Run[] {
  const steps = useWorkspace((s) => s.doc.steps)
  const order = useWorkspace((s) => s.doc.stepOrder)
  const status = useSteps((s) => s.status)
  const results = useSteps((s) => s.results)
  const errors = useSteps((s) => s.errors)
  return useMemo(() => {
    const out: Run[] = []
    for (const id of [...order].reverse()) {
      const step = steps[id]
      if (step?.kind !== 'analysis') continue
      const r = results[id]
      const result = r?.kind === 'analysis' ? r.value : null
      const kind = stepKind(step)
      out.push({
        step,
        status: status[id] ?? 'pending',
        error: errors[id] ?? null,
        result,
        columns: result && kind ? runColumns(step.name, kind, result) : null,
      })
    }
    return out
  }, [steps, order, status, results, errors])
}

/** Inverse of the runtime's doc-id -> engine-id map. */
export function useDocIdsByEngineId(): Record<string, string> {
  const ids = useRuntime((s) => s.engineIds)
  return useMemo(
    () => Object.fromEntries(Object.entries(ids).map(([doc, eng]) => [eng, doc])),
    [ids],
  )
}
