import type {
  AnalysisKind,
  AnalysisResult,
  BeadNormResult,
  DebarcodeRequest,
  DebarcodeResult,
  Engine,
  QcReport,
} from '@flowstate/engine'
import type { Dim, ParamInfo } from '@flowstate/schemas'
import {
  gatesForSample,
  newId,
  type StepDoc,
  type StepKind,
  toEngineGates,
  useWorkspace,
} from '@flowstate/state'
import { useEffect } from 'react'
import { create } from 'zustand'
import { registerEngineReset, useRuntime } from './runtime'

export type StepStatus = 'pending' | 'running' | 'ready' | 'error'

/** Result payloads by step kind, recomputed on replay (also persisted in `StepDoc.summary` for quick display). */
export type StepResult =
  | { kind: 'analysis'; value: AnalysisResult }
  | { kind: 'qc'; value: { name: string; report: QcReport }[] }
  | { kind: 'bead'; value: { sampleId: string; result: BeadNormResult }[] }
  | { kind: 'debarcode'; value: { sampleId: string; result: DebarcodeResult }[] }
  | { kind: 'gauss'; value: { sampleId: string; n_keep: number }[] }

interface StepsState {
  status: Record<string, StepStatus>
  results: Record<string, StepResult>
  errors: Record<string, string>
}
export const useSteps = create<StepsState>(() => ({ status: {}, results: {}, errors: {} }))
const setSteps = useSteps.setState

/** Steps currently materialised in the engine, so undo/redo and reloads can reconcile. */
const materialised = new Map<string, { sampleIds: string[]; columns: string[]; kind: StepKind }>()
let queue: Promise<void> = Promise.resolve()

export interface AnalysisSpec {
  kind: AnalysisKind
  name: string
  inputs: { sampleId: string; population: string | null }[]
  params: Dim[]
  maxEventsPerSample: number | null
  seed: number
  options: Record<string, unknown>
}

function engineIdOf(docId: string): string {
  const eid = useRuntime.getState().engineIds[docId]
  if (!eid) throw new Error('A sample is not loaded in the engine yet')
  return eid
}

/** Request stored in the document: gates are snapshotted so replay reproduces the same events. */
function analysisRequest(spec: AnalysisSpec): Record<string, unknown> {
  const doc = useWorkspace.getState().doc
  return {
    kind: spec.kind,
    name: spec.name,
    params: spec.params,
    max_events_per_sample: spec.maxEventsPerSample,
    seed: spec.seed,
    options: spec.options,
    inputs: spec.inputs.map((i) => ({
      sample: i.sampleId,
      population: i.population,
      gates: toEngineGates(gatesForSample(doc, i.sampleId)),
    })),
  }
}

async function refreshParams(engine: Engine, sampleIds: string[]): Promise<void> {
  const ws = useWorkspace.getState()
  for (const id of sampleIds) {
    const eid = useRuntime.getState().engineIds[id]
    if (!eid) continue
    const params: ParamInfo[] = await engine.listParams(eid)
    const cur = ws.doc.samples[id]?.params ?? []
    if (JSON.stringify(cur.map((p) => p.name)) !== JSON.stringify(params.map((p) => p.name))) {
      useWorkspace.getState().dispatch({ type: 'setSampleParams', sampleId: id, params })
    }
  }
}

interface Req {
  sample?: string
  inputs?: { sample: string; gates: unknown[]; population: string | null }[]
  [k: string]: unknown
}

/** Execute one step in the engine, mapping document sample ids to engine ids. */
async function exec(engine: Engine, step: StepDoc): Promise<StepResult> {
  const req = step.request as Req
  switch (step.kind) {
    case 'analysis': {
      const r = await engine.runAnalysis({
        ...(req as Record<string, unknown>),
        inputs: (req.inputs ?? []).map((i) => ({
          ...i,
          sample: engineIdOf(i.sample),
        })),
      } as never)
      return { kind: 'analysis', value: r }
    }
    case 'qc': {
      const out = []
      for (const id of step.sampleIds) {
        const r = await engine.runQc({
          sample: engineIdOf(id),
          name: step.name,
          ...(req.params ? { params: req.params as Record<string, unknown> } : {}),
        })
        out.push({ name: r.name, report: r.report })
      }
      return { kind: 'qc', value: out }
    }
    case 'bead': {
      const out = []
      for (const id of step.sampleIds) {
        out.push({
          sampleId: id,
          result: await engine.beadNormalize(
            engineIdOf(id),
            req.config as Record<string, unknown> | undefined,
          ),
        })
      }
      return { kind: 'bead', value: out }
    }
    case 'debarcode': {
      const out = []
      for (const id of step.sampleIds) {
        out.push({
          sampleId: id,
          result: await engine.debarcode({
            ...(req as unknown as DebarcodeRequest),
            sample: engineIdOf(id),
          }),
        })
      }
      return { kind: 'debarcode', value: out }
    }
    case 'gauss': {
      const out = []
      for (const id of step.sampleIds) {
        const r = await engine.gaussianFilter(engineIdOf(id), {
          ...(req.filter ? { filter: req.filter as Record<string, unknown> } : {}),
          ...(typeof req.n_mad === 'number' ? { n_mad: req.n_mad } : {}),
        })
        out.push({ sampleId: id, n_keep: r.n_keep })
      }
      return { kind: 'gauss', value: out }
    }
  }
}

function columnsOf(kind: StepKind, step: StepDoc, result: StepResult): string[] {
  switch (kind) {
    case 'analysis':
      return result.kind === 'analysis' ? [...new Set(result.value.columns.map((c) => c.name))] : []
    case 'qc':
      return [step.name]
    case 'bead':
      return ['Bead', 'BeadKeep']
    case 'debarcode':
      return ['Barcode', 'BC_separation', 'BC_mahalanobis']
    case 'gauss':
      return ['GaussOK']
  }
}

async function materialise(step: StepDoc): Promise<void> {
  const engine = useRuntime.getState().engine
  if (!engine) return
  setSteps((s) => ({ status: { ...s.status, [step.id]: 'running' } }))
  try {
    const result = await exec(engine, step)
    const columns = columnsOf(step.kind, step, result)
    materialised.set(step.id, { sampleIds: step.sampleIds, columns, kind: step.kind })
    await refreshParams(engine, step.sampleIds)
    setSteps((s) => ({
      status: { ...s.status, [step.id]: 'ready' },
      results: { ...s.results, [step.id]: result },
    }))
  } catch (e) {
    setSteps((s) => ({
      status: { ...s.status, [step.id]: 'error' },
      errors: { ...s.errors, [step.id]: e instanceof Error ? e.message : String(e) },
    }))
  }
}

async function dematerialise(stepId: string): Promise<void> {
  const engine = useRuntime.getState().engine
  const m = materialised.get(stepId)
  if (!engine || !m) return
  materialised.delete(stepId)
  for (const id of m.sampleIds) {
    const eid = useRuntime.getState().engineIds[id]
    if (!eid) continue
    if (m.kind === 'bead') await engine.restoreColumns(eid)
    const keep = m.columns
    await engine.dropColumns(eid, keep)
  }
  await refreshParams(engine, m.sampleIds)
  setSteps((s) => {
    const { [stepId]: _a, ...status } = s.status
    const { [stepId]: _b, ...results } = s.results
    return { status, results }
  })
}

/** Run a new step: record it in the document (undoable) and execute it. Resolves with the step id once done. */
export async function runStep(
  kind: StepKind,
  name: string,
  sampleIds: string[],
  request: Record<string, unknown>,
): Promise<string> {
  const step: StepDoc = {
    id: newId(),
    kind,
    name,
    sampleIds,
    request,
    columns: [],
    summary: null,
    createdAt: Date.now(),
  }
  useWorkspace.getState().dispatch({ type: 'addStep', step })
  await stepsIdle()
  const err = useSteps.getState().errors[step.id]
  if (useSteps.getState().status[step.id] === 'error') throw new Error(err ?? 'Step failed')
  const result = useSteps.getState().results[step.id]
  if (result) {
    useWorkspace.getState().dispatch({
      type: 'updateStep',
      id: step.id,
      columns: materialised.get(step.id)?.columns ?? [],
    })
  }
  return step.id
}

export const runAnalysis = (spec: AnalysisSpec) =>
  runStep(
    'analysis',
    spec.name,
    [...new Set(spec.inputs.map((i) => i.sampleId))],
    analysisRequest(spec),
  )

export function removeStep(stepId: string): void {
  useWorkspace.getState().dispatch({ type: 'removeStep', id: stepId })
}

export function stepsIdle(): Promise<void> {
  // Wait for the reconciler's queue (triggered by the doc subscription) to drain.
  return new Promise((resolve) => {
    const tick = () => {
      queue.then(() => {
        const doc = useWorkspace.getState().doc
        const pending = doc.stepOrder.some((id) => {
          const st = useSteps.getState().status[id]
          return st === undefined || st === 'running' || st === 'pending'
        })
        if (pending) setTimeout(tick, 30)
        else resolve()
      })
    }
    tick()
  })
}

function reconcile(): void {
  queue = queue.then(async () => {
    const doc = useWorkspace.getState().doc
    const { engineIds, engine } = useRuntime.getState()
    if (!engine) return
    // steps that left the document (removed or undone) lose their columns
    for (const id of [...materialised.keys()]) {
      if (!doc.steps[id]) await dematerialise(id)
    }
    // steps in the document run in order once all their samples are loaded
    for (const id of doc.stepOrder) {
      const step = doc.steps[id]
      if (!step || materialised.has(id)) continue
      const status = useSteps.getState().status[id]
      if (status === 'error' && !materialised.has(id)) continue
      if (!step.sampleIds.every((s) => engineIds[s])) continue
      await materialise(step)
    }
  })
}

/** Mount once: replays recorded steps after (re)load and reconciles on undo/redo/removal. */
export function useStepSync(): void {
  const steps = useWorkspace((s) => s.doc.steps)
  const engineIds = useRuntime((s) => s.engineIds)
  const engine = useRuntime((s) => s.engine)
  // biome-ignore lint/correctness/useExhaustiveDependencies: these are the triggers
  useEffect(() => {
    reconcile()
  }, [steps, engineIds, engine])
}

/** Engine was replaced (e.g. restarted): forget what was materialised. */
export function resetSteps(): void {
  materialised.clear()
  setSteps({ status: {}, results: {}, errors: {} })
}

registerEngineReset(resetSteps)
