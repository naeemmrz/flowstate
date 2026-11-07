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
  type GateDoc,
  gatesForSample,
  newId,
  populationPath,
  registerBundlePart,
  type StepDoc,
  type StepKind,
  toEngineGates,
  useWorkspace,
  type WorkspaceDoc,
} from '@flowstate/state'
import { useEffect } from 'react'
import { create } from 'zustand'
import { hashInputs, loadRun, peekRun, restoreRun, type StoredRun, saveRun } from './resultCache'
import { runMemory, shapeOfRequest } from './runMemory'
import { registerEngineReset, setRunBytes, useRuntime } from './runtime'
import { type StepResult, setSteps, useSteps } from './stepsStore'
import { replayOrder } from './waiting'

export { type StepProgress, type StepResult, type StepStatus, useSteps } from './stepsStore'

interface Materialised {
  sampleIds: string[]
  columns: string[]
  kind: StepKind
  /** Inherited columns: the step they belong to. */
  replaced?: string
}
/** Steps currently materialised in the engine, so undo/redo and reloads can reconcile. */
const materialised = new Map<string, Materialised>()
/**
 * Columns of a re-run's previous run, left in the engine (same names) until the new run overwrites
 * them, so gates and plots on them keep working meanwhile. Keyed by the new step id.
 */
const inherited = new Map<string, Materialised>()
/** Columns of a re-run's previous run while the re-run is being cancelled (it may come back). */
const parked = new Map<string, Materialised>()
/** Previous runs of the re-runs in progress. */
const rerunning = new Set<string>()
/** History key shared by every change of one user action (a re-run spans two steps). */
const keyFor = new Map<string, string>()
let queue: Promise<void> = Promise.resolve()
/** Abort handles of running analysis steps. */
const controllers = new Map<string, AbortController>()
const versions = new WeakMap<Engine, Promise<string>>()
/** Steps started in this session (anything else in the document came from a reload). */
const startedHere = new Set<string>()
/** Undo labels of the user actions (run, re-run, merge) still computing, by history key. */
const busy = new Map<string, string>()

/**
 * Label of an analysis action still computing, else null. Undo and redo wait for it: undoing half
 * of a re-run or merge would leave its gates out of step with the runs.
 */
export function busyOperation(): string | null {
  const last = [...busy.values()].at(-1)
  if (last) return last
  // runs restarted after a reload
  const { doc } = useWorkspace.getState()
  const { status } = useSteps.getState()
  const id = doc.stepOrder.find((i) => status[i] === 'running' && doc.steps[i]?.kind === 'analysis')
  return id ? `Run ${doc.steps[id]?.name ?? ''}`.trim() : null
}

export interface AnalysisSpec {
  kind: AnalysisKind
  name: string
  inputs: { sampleId: string; population: string | null; params?: Dim[] | undefined }[]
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
      ...(i.params ? { params: i.params } : {}),
      gates: toEngineGates(gatesForSample(doc, i.sampleId)),
    })),
  }
}

/** History key so a step's own bookkeeping (parameter lists) undoes together with the step. */
const stepKey = (id: string, op: 'add' | 'remove' = 'add') => keyFor.get(id) ?? `step:${op}:${id}`

/** Parameter lists compared by content, ignoring order (an undo can restore columns in another order). */
const paramsKey = (ps: ParamInfo[]) =>
  JSON.stringify(
    ps
      .map(({ index: _, ...p }) => p)
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  )

/**
 * Bring the samples' parameter lists in line with the engine. The change amends the history entry of
 * the step that caused it; after an undo or redo the document already holds the right list.
 */
async function refreshParams(engine: Engine, sampleIds: string[], key: string): Promise<void> {
  for (const id of sampleIds) {
    const eid = useRuntime.getState().engineIds[id]
    if (!eid) continue
    // the sample's data changed: counts, plots and tables cached on its version are stale (the
    // parameter list may be unchanged, e.g. columns restored after a reload)
    useRuntime.setState((s) => ({
      compVersion: { ...s.compVersion, [id]: (s.compVersion[id] ?? 0) + 1 },
    }))
    const params: ParamInfo[] = await engine.listParams(eid)
    const cur = useWorkspace.getState().doc.samples[id]?.params ?? []
    if (paramsKey(cur) !== paramsKey(params)) {
      useWorkspace
        .getState()
        .dispatch({ type: 'setSampleParams', sampleId: id, params }, key, { amend: true })
    }
  }
}

/**
 * Inherited columns whose new run did not finish: back to their own run when it is in the document
 * again (cancel, undo), kept aside while a re-run may still bring it back, else dropped.
 */
async function release(m: Materialised, newId: string, pending: Pending): Promise<void> {
  const engine = useRuntime.getState().engine
  const { replaced, ...own } = m
  if (replaced && useWorkspace.getState().doc.steps[replaced] && !materialised.has(replaced)) {
    materialised.set(replaced, own)
    return
  }
  if (replaced && rerunning.has(replaced)) {
    parked.set(replaced, own)
    return
  }
  if (engine) await dropColumns(engine, own).catch(() => {})
  for (const id of own.sampleIds) pending.set(id, stepKey(newId, 'remove'))
}

async function dropColumns(engine: Engine, m: Materialised, names = m.columns): Promise<void> {
  for (const id of m.sampleIds) {
    const eid = useRuntime.getState().engineIds[id]
    if (!eid) continue
    if (m.kind === 'bead') await engine.restoreColumns(eid)
    await engine.dropColumns(eid, names)
  }
}

interface Req {
  sample?: string
  inputs?: {
    sample: string
    gates: unknown[]
    population: string | null
    params?: unknown[]
  }[]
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
  if (engine.kind === 'wasm') {
    const shape = shapeOfRequest(req, (id) => useWorkspace.getState().doc.samples[id]?.nEvents ?? 0)
    if (shape) setRunBytes(step.id, runMemory(shape).total)
  }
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
    setRunBytes(step.id, null)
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

/** Samples whose parameter lists need a refresh at the end of a reconcile pass, with the history key. */
type Pending = Map<string, string>

async function materialise(step: StepDoc, pending: Pending): Promise<void> {
  const engine = useRuntime.getState().engine
  if (!engine) return
  setSteps((s) => ({ status: { ...s.status, [step.id]: 'running' } }))
  try {
    const result = await exec(engine, step)
    const columns = columnsOf(step.kind, step, result)
    const prev = inherited.get(step.id)
    if (prev) {
      inherited.delete(step.id)
      const stale = prev.columns.filter((c) => !columns.includes(c))
      if (stale.length) await dropColumns(engine, prev, stale)
      for (const id of prev.sampleIds) pending.set(id, stepKey(step.id))
    }
    materialised.set(step.id, { sampleIds: step.sampleIds, columns, kind: step.kind })
    for (const id of step.sampleIds) pending.delete(id)
    await refreshParams(engine, step.sampleIds, stepKey(step.id))
    setSteps((s) => ({
      status: { ...s.status, [step.id]: 'ready' },
      results: { ...s.results, [step.id]: result },
    }))
    dropProgress(step.id)
  } catch (e) {
    dropProgress(step.id)
    const prev = inherited.get(step.id)
    if (prev) {
      inherited.delete(step.id)
      await release(prev, step.id, pending)
    }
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

/** Drop a step's columns; parameter lists are refreshed at the end of the pass (see `reconcile`). */
async function dematerialise(stepId: string, pending: Pending): Promise<void> {
  const engine = useRuntime.getState().engine
  const m = materialised.get(stepId)
  if (!engine || !m) return
  materialised.delete(stepId)
  await dropColumns(engine, m)
  for (const id of m.sampleIds) pending.set(id, stepKey(stepId, 'remove'))
  setSteps((s) => {
    const { [stepId]: _a, ...status } = s.status
    const { [stepId]: _b, ...results } = s.results
    return { status, results }
  })
}

export interface RunStepOptions {
  /** History key to share with other changes of the same action (see `rerunAnalysis`). */
  key?: string
  /** Undo label; default `Run <name>`. */
  label?: string
  /** Step this one replaces: its columns stay in the engine until the new step overwrites them. */
  replaces?: string
  /** Id of the new step (default: a fresh one). */
  id?: string
  /** Recorded run time (default: the wall time of this run). */
  durationMs?: number
}

/** Run a new step: record it in the document (undoable) and execute it. Resolves with the step id once done. */
export async function runStep(
  kind: StepKind,
  name: string,
  sampleIds: string[],
  request: Record<string, unknown>,
  onStep?: (id: string) => void,
  opts: RunStepOptions = {},
): Promise<string> {
  const step: StepDoc = {
    id: opts.id ?? newId(),
    kind,
    name,
    sampleIds,
    request,
    columns: [],
    summary: null,
    createdAt: Date.now(),
  }
  startedHere.add(step.id)
  if (opts.key) keyFor.set(step.id, opts.key)
  const prev = opts.replaces ? materialised.get(opts.replaces) : undefined
  if (opts.replaces && prev) {
    materialised.delete(opts.replaces)
    inherited.set(step.id, { ...prev, replaced: opts.replaces })
  }
  const label = opts.label ?? `Run ${name}`
  const op = opts.key ?? step.id
  busy.set(op, label)
  useWorkspace.getState().dispatch({ type: 'addStep', step }, stepKey(step.id), { label })
  onStep?.(step.id)
  try {
    await stepsIdle()
  } finally {
    // a re-run (shared key) stays busy until its gates are settled
    if (!opts.key) busy.delete(op)
  }
  const err = useSteps.getState().errors[step.id]
  if (!useWorkspace.getState().doc.steps[step.id]) throw new Error(err ?? 'Run cancelled.')
  if (useSteps.getState().status[step.id] === 'error') throw new Error(err ?? 'Step failed')
  const result = useSteps.getState().results[step.id]
  if (result) {
    const summary = (useWorkspace.getState().doc.steps[step.id]?.summary ?? {}) as Record<
      string,
      unknown
    >
    useWorkspace.getState().dispatch(
      {
        type: 'updateStep',
        id: step.id,
        columns: materialised.get(step.id)?.columns ?? [],
        summary: { ...summary, durationMs: opts.durationMs ?? Date.now() - step.createdAt },
      },
      stepKey(step.id),
      { amend: true },
    )
  }
  return step.id
}

/** Wall time of a step's run as recorded when it finished (kept across undo and reload). */
export const stepDuration = (step: StepDoc | undefined): number | undefined => {
  const d = (step?.summary as { durationMs?: unknown } | null)?.durationMs
  return typeof d === 'number' ? d : undefined
}

/** Record and run an analysis; `onStep` receives the step id at once (for progress and cancel). */
export const runAnalysis = (
  spec: AnalysisSpec,
  onStep?: (id: string) => void,
  opts?: RunStepOptions,
) =>
  runStep(
    'analysis',
    spec.name,
    [...new Set(spec.inputs.map((i) => i.sampleId))],
    analysisRequest(spec),
    onStep,
    opts,
  )

export function removeStep(stepId: string, verb = 'Delete'): void {
  controllers.get(stepId)?.abort()
  const name = useWorkspace.getState().doc.steps[stepId]?.name
  useWorkspace.getState().dispatch({ type: 'removeStep', id: stepId }, stepKey(stepId, 'remove'), {
    label: name ? `${verb} run ${name}` : `${verb} analysis`,
  })
}

export interface RunDependents {
  /** Derived parameters the run writes. */
  columns: string[]
  /** Gates made from the run or drawn on its parameters (their sub-gates go with them). */
  gates: { groupId: string; id: string; path: string }[]
  /** Sub-gates removed along with `gates`. */
  nested: number
  /** The sub-gates themselves, in gate order. */
  nestedGates: { groupId: string; id: string; path: string }[]
}

/** Parameters and gates that depend on a run: the gates are bound by run id or use its columns. */
export function runDependents(doc: WorkspaceDoc, stepId: string): RunDependents {
  const step = doc.steps[stepId]
  if (!step) return { columns: [], gates: [], nested: 0, nestedGates: [] }
  const columns = [...new Set(step.columns)]
  const cols = new Set(columns)
  const gates: RunDependents['gates'] = []
  const nestedGates: RunDependents['nestedGates'] = []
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
      const row = () => ({ groupId: gid, id, path: populationPath(g.gates, id) })
      if (under.has(id)) nestedGates.push(row())
      else if (hit.has(id)) gates.push(row())
    }
  }
  return { columns, gates, nested: nestedGates.length, nestedGates }
}

/** Delete a run with its dependent gates in one undo step. */
export function deleteRun(stepId: string): void {
  controllers.get(stepId)?.abort()
  const ws = useWorkspace.getState()
  const key = stepKey(stepId, 'remove')
  const label = `Delete run ${ws.doc.steps[stepId]?.name ?? ''}`.trim()
  for (const g of runDependents(ws.doc, stepId).gates)
    ws.dispatch({ type: 'removeGate', groupId: g.groupId, gateId: g.id }, key, { label })
  useWorkspace.getState().dispatch({ type: 'removeStep', id: stepId }, key, { label })
}

/** Centre of a range gate on `column` (the cluster id of a cluster gate), else null. */
function rangeCentre(g: GateDoc, column: string): number | null {
  const d = g.dims[0]
  if (g.dims.length !== 1 || d?.param !== column || g.shape.kind !== 'range') return null
  const [lo, hi] = g.shape.x
  return lo === null || hi === null ? null : (lo + hi) / 2
}

/**
 * Re-run an analysis as one undo step: the previous run is replaced, gates on its clusters and
 * parameters are kept when they still exist afterwards (a run with the same settings and seed gives
 * the same clusters), the rest are deleted. If the new run fails or is cancelled the previous run
 * and its gates come back.
 */
export interface RerunOptions {
  /** Cluster ids whose gates go at once, in the same undo step (the merged-away clusters). */
  dropClusters?: number[]
  /** Keep the previous run's recorded time (a merge is the same run, relabelled). */
  keepTime?: boolean
}

export async function rerunAnalysis(
  oldId: string,
  spec: AnalysisSpec,
  onStep?: (id: string) => void,
  undoLabel?: string,
  ro: RerunOptions = {},
): Promise<string> {
  const ws = useWorkspace.getState()
  const old = ws.doc.steps[oldId]
  if (!old) throw new Error('This run no longer exists.')
  const key = `rerun:${newId()}`
  const label = undoLabel ?? `Re-run ${old.name}`
  busy.set(key, label)
  rerunning.add(oldId)
  try {
    return await rerun(old, spec, key, label, onStep, ro)
  } finally {
    busy.delete(key)
    rerunning.delete(oldId)
    unpark(oldId)
  }
}

/** Columns parked for a cancelled re-run: its previous run keeps them if it is back, else they go. */
function unpark(oldId: string): void {
  const m = parked.get(oldId)
  if (!m) return
  parked.delete(oldId)
  if (useWorkspace.getState().doc.steps[oldId] && !materialised.has(oldId)) {
    materialised.set(oldId, m)
    return
  }
  const engine = useRuntime.getState().engine
  if (engine)
    void dropColumns(engine, m)
      .then(() => refreshParams(engine, m.sampleIds, stepKey(oldId, 'remove')))
      .catch(() => {})
}

async function rerun(
  old: StepDoc,
  spec: AnalysisSpec,
  key: string,
  label: string,
  onStep: ((id: string) => void) | undefined,
  ro: RerunOptions,
): Promise<string> {
  const oldId = old.id
  const ws = useWorkspace.getState()
  const dep = runDependents(ws.doc, oldId)
  const request = analysisRequest(spec)
  const nextId = newId()
  controllers.get(oldId)?.abort()
  keyFor.set(oldId, key)
  ws.dispatch({ type: 'removeStep', id: oldId }, key, { label })
  // Gates are re-bound (and merged-away cluster gates dropped) in the same step as the swap, so a
  // reload while computing leaves no gate pointing at the old run; cancel or failure undoes it all.
  const drop = new Set(ro.dropClusters ?? [])
  for (const d of dep.gates) {
    const gate = ws.doc.groups[d.groupId]?.gates[d.id]
    if (!gate) continue
    const c = rangeCentre(gate, spec.name)
    const cmd =
      c !== null && drop.has(Math.round(c))
        ? ({ type: 'removeGate', groupId: d.groupId, gateId: d.id } as const)
        : gate.stepId === oldId
          ? ({
              type: 'updateGate',
              groupId: d.groupId,
              gateId: d.id,
              patch: { stepId: nextId },
            } as const)
          : null
    if (cmd) useWorkspace.getState().dispatch(cmd, key, { label })
  }
  const time = ro.keepTime ? stepDuration(old) : undefined
  let id: string
  try {
    id = await runStep(
      'analysis',
      spec.name,
      [...new Set(spec.inputs.map((i) => i.sampleId))],
      request,
      onStep,
      {
        key,
        label,
        replaces: oldId,
        id: nextId,
        ...(time !== undefined ? { durationMs: time } : {}),
      },
    )
  } catch (e) {
    // put the previous run (and its gates) back, without leaving a redo of the failed run
    const w = useWorkspace.getState()
    const dropRedo = () =>
      useWorkspace.setState((s) => ({
        history: {
          past: s.history.past,
          future: s.history.future.filter((f) => f.coalesce !== key),
        },
      }))
    if (w.history.past.at(-1)?.coalesce === key) {
      w.undo()
      dropRedo()
      // before the reconciler sees the previous run back, so it is not computed again
      unpark(oldId)
    } else if (w.doc.steps[oldId]) {
      // already undone (the previous run and its gates are back): only the stale redo goes
      dropRedo()
    } else {
      // other changes came after: the gates would point at missing parameters, so they go
      for (const d of dep.gates.filter((g) => w.doc.groups[g.groupId]?.gates[g.id]))
        w.dispatch({ type: 'removeGate', groupId: d.groupId, gateId: d.id }, `${key}:gates`, {
          label,
        })
    }
    throw e
  }
  const doc = useWorkspace.getState().doc
  const columns = new Set(doc.steps[id]?.columns ?? [])
  const oldCols = new Set(dep.columns)
  const res = useSteps.getState().results[id]
  const clusters = res?.kind === 'analysis' ? res.value.clusters : undefined
  const n = clusters?.n ?? 0
  // a cluster still exists when its id is in range and it holds events (merged-away ids are empty)
  const exists = (c: number) =>
    Number.isInteger(c) && c >= 1 && c <= n && (clusters?.counts[c - 1] ?? 1) > 0
  const amend = useWorkspace.getState().history.past.at(-1)?.coalesce === key
  const dispatch = (cmd: Parameters<typeof ws.dispatch>[0]) =>
    useWorkspace.getState().dispatch(cmd, amend ? key : `${key}:gates`, {
      label,
      ...(amend ? { amend: true } : {}),
    })
  for (const d of dep.gates) {
    const gate = doc.groups[d.groupId]?.gates[d.id]
    if (!gate) continue
    const lost = gate.dims.some((x) => oldCols.has(x.param) && !columns.has(x.param))
    const c = rangeCentre(gate, spec.name)
    const gone = c !== null && columns.has(spec.name) && !exists(c)
    if (lost || gone) dispatch({ type: 'removeGate', groupId: d.groupId, gateId: d.id })
    else if (gate.stepId === oldId)
      dispatch({ type: 'updateGate', groupId: d.groupId, gateId: d.id, patch: { stepId: id } })
  }
  return id
}

/** Stop a running or queued analysis: the fit worker is stopped and the run leaves the document. */
export function cancelStep(stepId: string): void {
  removeStep(stepId, 'Cancel')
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

/**
 * Test hook: while `flowstate.test.holdRuns` is set in sessionStorage (it survives a reload in the
 * same tab), recorded runs wait before they are computed, so the pending state can be observed.
 */
async function testHold(): Promise<void> {
  const held = () => {
    try {
      return globalThis.sessionStorage?.getItem('flowstate.test.holdRuns') === '1'
    } catch {
      return false
    }
  }
  while (held()) await new Promise((r) => setTimeout(r, 100))
}

function reconcile(): void {
  // a run that left the document (undone) stops computing now, not after the queue
  const now = useWorkspace.getState().doc
  for (const [id, c] of controllers) if (!now.steps[id]) c.abort()
  queue = queue.then(async () => {
    const doc = useWorkspace.getState().doc
    const { engineIds, engine } = useRuntime.getState()
    if (!engine) return
    const pending: Pending = new Map()
    // steps that left the document (removed or undone) lose their columns
    for (const id of [...materialised.keys()]) {
      if (!doc.steps[id]) await dematerialise(id, pending)
    }
    for (const [id, m] of [...inherited]) {
      if (doc.steps[id]) continue
      inherited.delete(id)
      await release(m, id, pending)
    }
    // steps in the document run in order once all their samples are loaded
    if (replayOrder(doc).some((id) => !materialised.has(id))) await testHold()
    for (const id of replayOrder(doc)) {
      const step = doc.steps[id]
      if (!step || materialised.has(id)) continue
      const status = useSteps.getState().status[id]
      if (status === 'error' && !materialised.has(id)) continue
      if (!step.sampleIds.every((s) => engineIds[s])) continue
      await materialise(step, pending)
    }
    // one refresh after all drops and adds, so an undone re-run does not churn the parameter lists
    for (const [sample, key] of pending) await refreshParams(engine, [sample], key)
  })
}

/** Reconcile the engine with the document's steps now (non-React callers and tests). */
export const syncSteps = (): void => reconcile()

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
export function resetSteps(keepFailed = false): void {
  materialised.clear()
  inherited.clear()
  parked.clear()
  const { status, errors } = useSteps.getState()
  // a run that crashed the engine must not replay by itself (it would crash it again)
  const failed = Object.keys(status).filter((id) => keepFailed && status[id] === 'error')
  for (const c of controllers.values()) c.abort()
  setSteps({
    status: Object.fromEntries(failed.map((id) => [id, 'error' as const])),
    results: {},
    errors: Object.fromEntries(failed.flatMap((id) => (errors[id] ? [[id, errors[id]]] : []))),
    progress: {},
    restarted: {},
  })
}

registerEngineReset(resetSteps)

/** A step's result and derived columns, now in the engine or else from the result cache. */
async function runForFile(step: StepDoc): Promise<StoredRun | null> {
  const engine = useRuntime.getState().engine
  const m = materialised.get(step.id)
  const res = useSteps.getState().results[step.id]
  if (engine && m && res?.kind === 'analysis' && useSteps.getState().status[step.id] === 'ready') {
    try {
      const hash = await analysisInputHash(engine, step)
      const samples = []
      for (const id of step.sampleIds) {
        const columns = await engine.getColumns(engineIdOf(id), m.columns)
        samples.push({ sampleId: id, nEvents: columns[0]?.length ?? 0, columns })
      }
      return { hash, result: res.value, names: m.columns, samples }
    } catch {
      // fall back to the cache
    }
  }
  return peekRun(step.id)
}

const f32Bytes = (a: Float32Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength)

/**
 * Analysis results saved in the project file (`runs/<step>.json` + `runs/<step>/<i>.f32`, the
 * derived columns of the step's i-th sample, float32 one after another), so opening it does not
 * recompute them. A result whose inputs changed is recomputed as usual (see `execAnalysis`).
 */
registerBundlePart({
  prefix: 'runs/',
  async write(doc) {
    const out: Record<string, Uint8Array> = {}
    for (const id of doc.stepOrder) {
      const step = doc.steps[id]
      if (step?.kind !== 'analysis') continue
      const run = await runForFile(step)
      if (!run || run.samples.some((s) => s.columns.length !== run.names.length)) continue
      const samples = run.samples.map((s) => ({ sampleId: s.sampleId, nEvents: s.nEvents }))
      const meta = { v: 1, hash: run.hash, result: run.result, names: run.names, samples }
      out[`${id}.json`] = new TextEncoder().encode(JSON.stringify(meta))
      run.samples.forEach((s, i) => {
        const all = new Float32Array(s.nEvents * run.names.length)
        s.columns.forEach((c, k) => {
          all.set(c.subarray(0, s.nEvents), k * s.nEvents)
        })
        out[`${id}/${i}.f32`] = f32Bytes(all)
      })
    }
    return out
  },
  async store(files, doc) {
    for (const [path, data] of Object.entries(files)) {
      if (!path.endsWith('.json') || path.includes('/')) continue
      const id = path.slice(0, -5)
      if (doc.steps[id]?.kind !== 'analysis') continue
      try {
        const meta = JSON.parse(new TextDecoder().decode(data)) as Omit<StoredRun, 'samples'> & {
          v: number
          samples: { sampleId: string; nEvents: number }[]
        }
        if (meta.v !== 1 || !Array.isArray(meta.names) || !Array.isArray(meta.samples)) continue
        const samples = meta.samples.map((s, i) => {
          const raw = files[`${id}/${i}.f32`]
          const n = s.nEvents
          if (!raw || doc.samples[s.sampleId]?.nEvents !== n) throw new Error('mismatch')
          if (raw.byteLength !== n * meta.names.length * 4) throw new Error('size')
          const all = new Float32Array(raw.slice().buffer)
          return {
            sampleId: s.sampleId,
            nEvents: n,
            columns: meta.names.map((_, k) => all.slice(k * n, (k + 1) * n)),
          }
        })
        restoreRun(id, { hash: meta.hash, result: meta.result, names: meta.names, samples })
      } catch {
        // damaged or stale: the run is recomputed on open
      }
    }
  },
})
