import type { Engine } from '@flowstate/engine'
import {
  DEFAULT_GROUP_ID,
  gatesForSample,
  loadFcs,
  newId,
  saveFcs,
  toEngineGates,
  useWorkspace,
} from '@flowstate/state'
import { useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { preferredTransforms } from '../shell/settings'

export type SampleStatus = 'loading' | 'ready' | 'missing' | 'error'

interface RuntimeState {
  engine: Engine | null
  /** doc sample id -> engine sample id (engine ids are session-scoped). */
  engineIds: Record<string, string>
  status: Record<string, SampleStatus>
  errors: Record<string, string>
  /** Bumped whenever the compensation applied to a sample changes; data hooks key on it. */
  compVersion: Record<string, number>
  importing: number
}

export const useRuntime = create<RuntimeState>(() => ({
  engine: null,
  engineIds: {},
  status: {},
  errors: {},
  compVersion: {},
  importing: 0,
}))

const set = useRuntime.setState
const get = useRuntime.getState

export function setRuntimeEngine(engine: Engine | null) {
  onEngineReset?.()
  set({ engine, engineIds: {}, status: {}, errors: {}, compVersion: {} })
  appliedComp.clear()
  inflight.clear()
}

let onEngineReset: (() => void) | null = null
export function registerEngineReset(f: () => void) {
  onEngineReset = f
}

const appliedComp = new Map<string, string>()
const inflight = new Map<string, Promise<void>>()

const patch = (id: string, status: SampleStatus, error?: string) =>
  set((s) => {
    const errors = { ...s.errors }
    if (error) errors[id] = error
    else delete errors[id]
    return { status: { ...s.status, [id]: status }, errors }
  })

/** Import FCS files: keep the bytes in the project store, decode in the engine, add to the document. */
export async function importFiles(
  files: Iterable<File>,
  groupId: string = DEFAULT_GROUP_ID,
): Promise<{ added: string[]; failed: { name: string; message: string }[] }> {
  const { engine } = get()
  const added: string[] = []
  const failed: { name: string; message: string }[] = []
  if (!engine) return { added, failed: [{ name: '', message: 'Engine is not ready yet' }] }
  set((s) => ({ importing: s.importing + 1 }))
  try {
    for (const file of files) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const id = newId()
        await saveFcs(id, bytes)
        const info = await engine.loadFcs(file.name, bytes)
        const ws = useWorkspace.getState()
        let compId: string | null = null
        if (info.spillover) {
          compId = newId()
          ws.dispatch({
            type: 'addCompensation',
            comp: {
              id: compId,
              name: `${file.name.replace(/\.fcs$/i, '')} (acquisition)`,
              spec: info.spillover,
              origin: 'acquisition',
            },
          })
        }
        ws.dispatch({
          type: 'addSample',
          sample: {
            id,
            name: file.name.replace(/\.(fcs|lmd)$/i, ''),
            nEvents: info.n_events,
            params: info.params,
            keywords: info.keywords,
            spillover: info.spillover,
            fcsKey: id,
            groupId,
            compensationId: compId,
            transforms: preferredTransforms(info.params),
            tags: {},
          },
        })
        set((s) => ({
          engineIds: { ...s.engineIds, [id]: info.id },
          status: { ...s.status, [id]: 'ready' },
        }))
        await syncCompensation(id)
        added.push(id)
      } catch (e) {
        failed.push({ name: file.name, message: e instanceof Error ? e.message : String(e) })
      }
    }
  } finally {
    set((s) => ({ importing: s.importing - 1 }))
  }
  return { added, failed }
}

/** Make sure a document sample exists in the engine (after a reload its bytes come from the project store). */
export function ensureLoaded(sampleId: string): Promise<void> {
  const { engine, engineIds } = get()
  if (!engine || engineIds[sampleId]) return Promise.resolve()
  const existing = inflight.get(sampleId)
  if (existing) return existing
  const doc = useWorkspace.getState().doc
  const sample = doc.samples[sampleId]
  if (!sample) return Promise.resolve()
  patch(sampleId, 'loading')
  const p = (async () => {
    try {
      const bytes = await loadFcs(sample.fcsKey)
      if (!bytes)
        return patch(
          sampleId,
          'missing',
          'The FCS data for this sample is not in the project store',
        )
      const info = await engine.loadFcs(sample.name, bytes)
      set((s) => ({ engineIds: { ...s.engineIds, [sampleId]: info.id } }))
      patch(sampleId, 'ready')
      await syncCompensation(sampleId)
    } catch (e) {
      patch(sampleId, 'error', e instanceof Error ? e.message : String(e))
    } finally {
      inflight.delete(sampleId)
    }
  })()
  inflight.set(sampleId, p)
  return p
}

/** Push the document's compensation for a sample to the engine when it differs from what is applied. */
export async function syncCompensation(sampleId: string): Promise<void> {
  const { engine, engineIds } = get()
  const doc = useWorkspace.getState().doc
  const sample = doc.samples[sampleId]
  const eid = engineIds[sampleId]
  if (!engine || !sample || !eid) return
  const spec = (sample.compensationId && doc.compensations[sample.compensationId]?.spec) || null
  const key = spec ? JSON.stringify(spec) : ''
  if (appliedComp.get(sampleId) === key) return
  await engine.setCompensation(eid, spec)
  appliedComp.set(sampleId, key)
  set((s) => ({
    compVersion: { ...s.compVersion, [sampleId]: (s.compVersion[sampleId] ?? 0) + 1 },
  }))
}

export async function removeSampleFromEngine(sampleId: string): Promise<void> {
  const { engine, engineIds } = get()
  const eid = engineIds[sampleId]
  appliedComp.delete(sampleId)
  if (engine && eid) await engine.unloadSample(eid)
  set((s) => {
    const { [sampleId]: _a, ...engineIds2 } = s.engineIds
    const { [sampleId]: _b, ...status } = s.status
    return { engineIds: engineIds2, status }
  })
}

/** Mount once: loads samples that exist in the document but not yet in the engine, and keeps compensation in sync. */
export function useRuntimeSync(): void {
  const engine = useRuntime((s) => s.engine)
  const samples = useWorkspace((s) => s.doc.samples)
  const compensations = useWorkspace((s) => s.doc.compensations)
  // biome-ignore lint/correctness/useExhaustiveDependencies: compensations is the re-sync trigger
  useEffect(() => {
    if (!engine) return
    for (const id of Object.keys(samples)) {
      if (!get().engineIds[id]) void ensureLoaded(id)
      else void syncCompensation(id)
    }
  }, [engine, samples, compensations])
}

export interface CountsResult {
  total: number
  counts: Record<string, number>
}
const countCache = new Map<string, CountsResult>()

/** Population counts for one sample, recomputed (debounced) when its gates or compensation change. */
export function useGateCounts(sampleId: string | null): {
  data: CountsResult | null
  pending: boolean
  error: string | null
} {
  const engine = useRuntime((s) => s.engine)
  const eid = useRuntime((s) => (sampleId ? s.engineIds[sampleId] : undefined))
  const compV = useRuntime((s) => (sampleId ? (s.compVersion[sampleId] ?? 0) : 0))
  const doc = useWorkspace((s) => s.doc)
  const gates = sampleId ? toEngineGates(gatesForSample(doc, sampleId)) : []
  const key = `${eid}|${compV}|${JSON.stringify(gates)}`
  const [state, setState] = useState<{
    key: string
    data: CountsResult | null
    error: string | null
  }>({ key: '', data: null, error: null })
  const seq = useRef(0)

  // biome-ignore lint/correctness/useExhaustiveDependencies: key encodes gates, eid and compVersion
  useEffect(() => {
    if (!engine || !eid) return
    const hit = countCache.get(key)
    if (hit) return setState({ key, data: hit, error: null })
    const mine = ++seq.current
    const t = setTimeout(() => {
      engine
        .evaluate(eid, gates)
        .then((r) => {
          countCache.set(key, r)
          if (countCache.size > 200) countCache.delete(countCache.keys().next().value as string)
          if (mine === seq.current) setState({ key, data: r, error: null })
        })
        .catch((e) => {
          if (mine === seq.current)
            setState({ key, data: null, error: e instanceof Error ? e.message : String(e) })
        })
    }, 30)
    return () => clearTimeout(t)
  }, [engine, eid, key])

  return { data: state.data, pending: state.key !== key, error: state.error }
}
