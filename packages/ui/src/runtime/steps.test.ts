import type { Engine } from '@flowstate/engine'
import { DEFAULT_GROUP_ID, type GateDoc, type SampleDoc, useWorkspace } from '@flowstate/state'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { redoWithFeedback, undoWithFeedback } from '../shell/undo'
import { useRuntime } from './runtime'
import {
  type AnalysisSpec,
  busyOperation,
  cancelStep,
  rerunAnalysis,
  runAnalysis,
  stepDuration,
  syncSteps,
} from './steps'

const sample: SampleDoc = {
  id: 's1',
  name: 'donor1',
  nEvents: 100,
  params: [],
  keywords: {},
  spillover: null,
  fcsKey: 's1',
  groupId: DEFAULT_GROUP_ID,
  compensationId: null,
  transforms: {},
  tags: {},
}

/** Engine stub: an analysis finishes at once, or waits for `release` while `hold` is set. */
let hold = false
let release: (() => void) | null = null
const engine = {
  engineVersion: async () => 'test',
  listParams: async () => [],
  dropColumns: async () => undefined,
  restoreColumns: async () => undefined,
  setColumns: async () => undefined,
  getColumns: async () => [],
  runAnalysis: (_req: unknown, o: { signal: AbortSignal }) =>
    new Promise((resolve, reject) => {
      const done = () =>
        resolve({
          columns: [{ sample: 'e1', name: 'PG' }],
          n_used: 100,
          new_params: {},
          clusters: { n: 3, counts: [40, 30, 30], medians: [], mem: [], d: 0 },
        })
      o.signal.addEventListener('abort', () => reject(new Error('Run cancelled.')))
      if (hold) release = done
      else done()
    }),
} as unknown as Engine

const spec = (merge?: number[][]): AnalysisSpec => ({
  kind: 'kmeans',
  name: 'PG',
  inputs: [{ sampleId: 's1', population: null }],
  params: [],
  maxEventsPerSample: null,
  seed: 1,
  options: merge ? { merge } : {},
})

const gates = () => useWorkspace.getState().doc.groups[DEFAULT_GROUP_ID]?.gates ?? {}
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10))
}

const unsub = useWorkspace.subscribe((s, p) => {
  if (s.doc.steps !== p.doc.steps) syncSteps()
})
afterAll(unsub)

/** A finished run "PG" with one range gate per cluster bound to it. */
async function setup(): Promise<string> {
  hold = false
  release = null
  useWorkspace.getState().reset()
  useWorkspace.getState().dispatch({ type: 'addSample', sample })
  useRuntime.setState({ engine, engineIds: { s1: 'e1' } })
  const id = await runAnalysis(spec())
  const add: GateDoc[] = [1, 2, 3].map((c) => ({
    id: `g${c}`,
    name: `PG · Cluster ${c}`,
    parent: null,
    dims: [{ param: 'PG', transform: { type: 'linear' } }],
    shape: { kind: 'range', x: [c - 0.5, c + 0.5] },
    stepId: id,
  }))
  useWorkspace.getState().dispatch({ type: 'addGates', groupId: DEFAULT_GROUP_ID, gates: add })
  return id
}

describe('undo while a merge is computing', () => {
  beforeEach(() => {
    hold = false
  })

  it('is refused with a message; cancel puts the run and every gate back', async () => {
    const oldId = await setup()
    hold = true
    let newId = ''
    const label = 'Merge clusters 1, 2 of PG'
    const p = rerunAnalysis(oldId, spec([[1, 2]]), (sid) => (newId = sid), label, {
      dropClusters: [2],
    })
    await until(() => release !== null)
    expect(busyOperation()).toBe(label)
    const past = useWorkspace.getState().history.past.length
    expect(await undoWithFeedback(() => true)).toMatch(/^Wait for “Merge clusters 1, 2 of PG”/)
    expect(redoWithFeedback()).toMatch(/^Wait for/)
    expect(useWorkspace.getState().history.past.length).toBe(past)
    cancelStep(newId)
    await expect(p).rejects.toThrow()
    const ws = useWorkspace.getState()
    expect(ws.doc.steps[oldId]).toBeDefined()
    expect(Object.keys(gates()).sort()).toEqual(['g1', 'g2', 'g3'])
    expect(Object.values(gates()).every((g) => g.stepId === oldId)).toBe(true)
    // no stray "Merge…" entries left to undo or redo
    expect(ws.history.past.some((e) => e.label === label)).toBe(false)
    expect(ws.history.future.some((e) => e.label === label)).toBe(false)
    expect(busyOperation()).toBeNull()
  })

  it('an undo that slips through cancels the merge cleanly (no lost gates, no duplicate step)', async () => {
    const oldId = await setup()
    hold = true
    const label = 'Merge clusters 1, 2 of PG'
    const p = rerunAnalysis(oldId, spec([[1, 2]]), undefined, label, { dropClusters: [2] })
    await until(() => release !== null)
    // straight to the store, as an undo issued from anywhere else would
    useWorkspace.getState().undo()
    await expect(p).rejects.toThrow()
    hold = false
    await until(() => busyOperation() === null)
    const ws = useWorkspace.getState()
    expect(ws.doc.steps[oldId]).toBeDefined()
    expect(Object.keys(gates()).sort()).toEqual(['g1', 'g2', 'g3'])
    expect(ws.history.past.some((e) => e.label === label)).toBe(false)
    expect(ws.history.future.some((e) => e.label === label)).toBe(false)
  })

  it('a finished merge drops the merged-away gate, re-binds the rest and keeps the time', async () => {
    const oldId = await setup()
    const before = stepDuration(useWorkspace.getState().doc.steps[oldId])
    const label = 'Merge clusters 1, 2 of PG'
    const id = await rerunAnalysis(oldId, spec([[1, 2]]), undefined, label, {
      dropClusters: [2],
      keepTime: true,
    })
    const ws = useWorkspace.getState()
    expect(Object.keys(gates()).sort()).toEqual(['g1', 'g3'])
    expect(Object.values(gates()).every((g) => g.stepId === id)).toBe(true)
    expect(stepDuration(ws.doc.steps[id])).toBe(before)
    expect(ws.history.past.filter((e) => e.label === label)).toHaveLength(1)
    // one undo brings back the split and all three gates
    expect(await undoWithFeedback(() => true)).toBe(`Undid: ${label}`)
    expect(Object.keys(gates()).sort()).toEqual(['g1', 'g2', 'g3'])
  })
})
