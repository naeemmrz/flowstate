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
  descendants,
  gatesForSample,
  newId,
  populationPath,
  type StepDoc,
  type StepKind,
  toEngineGates,
  useWorkspace,
  type WorkspaceDoc,
} from '@flowstate/state'
import { useEffect } from 'react'
import { create } from 'zustand'
import { hashInputs, loadRun, saveRun } from './resultCache'
import { registerEngineReset, useRuntime } from './runtime'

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
const setSteps = useSteps.setState

/** Steps currently materialised in the engine, so undo/redo and reloads can reconcile. */
const materialised = new Map<string, { sampleIds: string[]; columns: string[]; kind: StepKind }>()
let queue: Promise<void> = Promise.resolve()
/** Abort handles of running analysis steps. */
const controllers = new Map<string, AbortController>()
const versions = new WeakMap<Engine, Promise<string>>()
/** Steps started in this session (anything else in the document came from a reload). */
const startedHere = new Set<string>()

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

/** History key so a step's own bookkeeping (parameter lists) undoes together with the step. */
const stepKey = (id: string, op: 'add' | 'remove' = 'add') => `step:${op}:${id}`

async function refreshParams(engine: Engine, sampleIds: string[], key?: string): Promise<void> {
  const ws = useWorkspace.getState()
  for (const id of sampleIds) {
    const eid = useRuntime.getState().engineIds[id]
    if (!eid) continue
    const params: ParamInfo[] = await engine.listParams(eid)
    const cur = ws.doc.samples[id]?.params ?? []
    if (JSON.stringify(cur.map((p) => p.name)) !== JSON.stringify(params.map((p) => p.name))) {
      useWorkspace.getState().dispatch({ type: 'setSampleParams', sampleId: id, params }, key)
    }
  }
}

interface Req {
  sample?: string
  inputs?: { sample: string; gates: unknown[]; population: string | null }[]
  [k: string]: unknown
}

/**
 * Everything an analysis result depends on: its request (gates snapshotted), the samples' data and
 * compensation, earlier steps on the same samples (they can rewrite channels) and the engine version.
 */
async function analysisInputHash(engine: Engine, step: StepDoc): Promise<string> {
  const doc = useWorkspace.getState().doc
  let version = versions.get(engine)
  if (!version) {
    version = engine.engineVersion().catch(() => '?')
    versions.set(engine, version)
  }
  const samples = step.sampleIds.map((id) => {
    const s = doc.samples[id]
    return {
      fcsKey: s?.fcsKey,
      nEvents: s?.nEvents,
      comp: s?.compensationId ? (doc.compensations[s.compensationId] ?? null) : null,
    }
  })
  const before = doc.stepOrder.slice(0, Math.max(0, doc.stepOrder.indexOf(step.id)))
  const prior = before
    .map((id) => doc.steps[id])
    .filter((p) => p?.sampleIds.some((x) => step.sampleIds.includes(x)))
    .map((p) => ({ kind: p?.kind, name: p?.name, request: p?.request }))
  return hashInputs({ v: 1, engine: await version, request: step.request, samples, prior })
}

async function execAnalysis(engine: Engine, step: StepDoc): Promise<StepResult> {
  const req = step.request as Req
  const hash = await analysisInputHash(engine, step).catch(() => null)
  const hit = hash ? await loadRun(step.id, hash) : null
  if (hit) {
    const doc = useWorkspace.getState().doc
    const fits = hit.samples.every((s) => doc.samples[s.sampleId]?.nEvents === s.nEvents)
    if (fits) {
      for (const s of hit.samples)
        await engine.setColumns(engineIdOf(s.sampleId), hit.names, s.columns)
      return { kind: 'analysis', value: hit.result, cached: true }
    }
  }
  if (!startedHere.has(step.id)) {
    const how = step.columns.length === 0 ? 'restarted' : 'recomputed'
    setSteps((s) => ({ restarted: { ...s.restarted, [step.id]: how } }))
  }
  const ctrl = new AbortController()
  controllers.set(step.id, ctrl)
  const startedAt = Date.now()
  const setProgress = (fraction: number) =>
    setSteps((s) => ({ progress: { ...s.progress, [step.id]: { fraction, startedAt } } }))
  setProgress(0)
  try {
    const r = await engine.runAnalysis(
      {
        ...(req as Record<string, unknown>),
        inputs: (req.inputs ?? []).map((i) => ({
          ...i,
          sample: engineIdOf(i.sample),
        })),
      } as never,
      { signal: ctrl.signal, onProgress: setProgress },
    )
    // results are being written back: shown as "Finishing…" until the step is ready
    setProgress(1)
    if (hash) {
      const names = [...new Set(r.columns.map((c) => c.name))]
      const samples = []
      for (const id of step.sampleIds)
        samples.push({ sampleId: id, columns: await engine.getColumns(engineIdOf(id), names) })
      void saveRun(step.id, hash, r, names, samples)
    }
    return { kind: 'analysis', value: r }
  } finally {
    controllers.delete(step.id)
  }
}

const dropProgress = (id: string) =>
  setSteps((s) => {
    const { [id]: _, ...progress } = s.progress
    return { progress }
  })

/** Execute one step in the engine, mapping document sample ids to engine ids. */
async function exec(engine: Engine, step: StepDoc): Promise<StepResult> {
  const req = step.request as Req
  switch (step.kind) {
    case 'analysis':
      return execAnalysis(engine, step)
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
    await refreshParams(engine, step.sampleIds, stepKey(step.id))
    setSteps((s) => ({
      status: { ...s.status, [step.id]: 'ready' },
      results: { ...s.results, [step.id]: result },
    }))
    dropProgress(step.id)
  } catch (e) {
    dropProgress(step.id)
    const message = e instanceof Error ? e.message : String(e)
    // a cancelled step has left the document; forget its status so an undo can run it again
    const gone = !useWorkspace.getState().doc.steps[step.id]
    setSteps((s) => {
      const { [step.id]: _, ...rest } = s.status
      return {
        status: gone ? rest : { ...s.status, [step.id]: 'error' },
        errors: { ...s.errors, [step.id]: message },
      }
    })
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
  await refreshParams(engine, m.sampleIds, stepKey(stepId, 'remove'))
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
  onStep?: (id: string) => void,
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
  startedHere.add(step.id)
  useWorkspace.getState().dispatch({ type: 'addStep', step }, stepKey(step.id))
  onStep?.(step.id)
  await stepsIdle()
  const err = useSteps.getState().errors[step.id]
  if (!useWorkspace.getState().doc.steps[step.id]) throw new Error(err ?? 'Run cancelled.')
  if (useSteps.getState().status[step.id] === 'error') throw new Error(err ?? 'Step failed')
  const result = useSteps.getState().results[step.id]
  if (result) {
    useWorkspace.getState().dispatch(
      {
        type: 'updateStep',
        id: step.id,
        columns: materialised.get(step.id)?.columns ?? [],
      },
      stepKey(step.id),
    )
  }
  return step.id
}

/** Record and run an analysis; `onStep` receives the step id at once (for progress and cancel). */
export const runAnalysis = (spec: AnalysisSpec, onStep?: (id: string) => void) =>
  runStep(
    'analysis',
    spec.name,
    [...new Set(spec.inputs.map((i) => i.sampleId))],
    analysisRequest(spec),
    onStep,
  )

export function removeStep(stepId: string): void {
  controllers.get(stepId)?.abort()
  useWorkspace.getState().dispatch({ type: 'removeStep', id: stepId }, stepKey(stepId, 'remove'))
}

export interface RunDependents {
  /** Derived parameters the run writes. */
  columns: string[]
  /** Gates made from the run or drawn on its parameters (their sub-gates go with them). */
  gates: { groupId: string; id: string; path: string }[]
  /** Sub-gates removed along with `gates`. */
  nested: number
}

/** Parameters and gates that depend on a run: the gates are bound by run id or use its columns. */
export function runDependents(doc: WorkspaceDoc, stepId: string): RunDependents {
  const step = doc.steps[stepId]
  if (!step) return { columns: [], gates: [], nested: 0 }
  const columns = [...new Set(step.columns)]
  const cols = new Set(columns)
  const gates: RunDependents['gates'] = []
  let nested = 0
  for (const gid of doc.groupOrder) {
    const g = doc.groups[gid]
    if (!g) continue
    const hit = new Set(
      g.gateOrder.filter((id) => {
        const gate = g.gates[id]
        return gate && (gate.stepId === stepId || gate.dims.some((d) => cols.has(d.param)))
      }),
    )
    const under = new Set<string>()
    for (const id of hit) for (const d of descendants(g.gates, id)) under.add(d)
    for (const id of g.gateOrder) {
      if (!hit.has(id) || under.has(id)) continue
      gates.push({ groupId: gid, id, path: populationPath(g.gates, id) })
    }
    nested += [...under].length
  }
  return { columns, gates, nested }
}

/** Delete a run with its dependent gates in one undo step. */
export function deleteRun(stepId: string): void {
  controllers.get(stepId)?.abort()
  const ws = useWorkspace.getState()
  const key = stepKey(stepId, 'remove')
  for (const g of runDependents(ws.doc, stepId).gates)
    ws.dispatch({ type: 'removeGate', groupId: g.groupId, gateId: g.id }, key)
  ws.dispatch({ type: 'removeStep', id: stepId }, key)
}

/** Stop a running or queued analysis: the fit worker is stopped and the run leaves the document. */
export function cancelStep(stepId: string): void {
  removeStep(stepId)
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
  for (const c of controllers.values()) c.abort()
  setSteps({ status: {}, results: {}, errors: {}, progress: {}, restarted: {} })
}

registerEngineReset(resetSteps)
