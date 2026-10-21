import type { Engine } from '@flowstate/engine'
import {
  DEFAULT_GROUP_ID,
  fcsSource,
  gatesForSample,
  loadFcs,
  newId,
  saveFcs,
  toEngineGates,
  useWorkspace,
} from '@flowstate/state'
import { getDefaultStore } from 'jotai'
import { useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { selectedSampleAtom } from '../shell/atoms'
import { preferredTransformDefaults } from '../shell/settings'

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
  /** The file being imported, as "index of total" over every import running now. */
  importProgress: { name: string; index: number; total: number } | null
  /** Cancel asked for: imports stop after the current file. */
  importCancel: boolean
  /** Samples being (re)loaded from the project store, as "index of total", with the fraction read. */
  loading: { name: string; index: number; total: number; fraction: number } | null
}

export const useRuntime = create<RuntimeState>(() => ({
  engine: null,
  engineIds: {},
  status: {},
  errors: {},
  compVersion: {},
  importing: 0,
  importProgress: null,
  importCancel: false,
  loading: null,
}))

const set = useRuntime.setState
const get = useRuntime.getState

export function setRuntimeEngine(engine: Engine | null) {
  onEngineReset?.()
  set({ engine, engineIds: {}, status: {}, errors: {}, compVersion: {} })
  appliedComp.clear()
  failedComp.clear()
  compErrored.clear()
  inflight.clear()
}

let onEngineReset: (() => void) | null = null
export function registerEngineReset(f: () => void) {
  onEngineReset = f
}

const appliedComp = new Map<string, string>()
/** Matrices the engine refused per sample (not retried until they change). */
const failedComp = new Map<string, string>()
const compErrored = new Set<string>()
const inflight = new Map<string, Promise<void>>()

const patch = (id: string, status: SampleStatus, error?: string) =>
  set((s) => {
    const errors = { ...s.errors }
    if (error) errors[id] = error
    else delete errors[id]
    return { status: { ...s.status, [id]: status }, errors }
  })

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * Event data (events x parameters x 4 bytes) the in-browser engine can hold in total. Its wasm32
 * memory is capped at 4 GB and a sample needs about twice its data size (decoded columns plus
 * the compensated copy; the file bytes while loading). Measured: 9M x 47 (1.7 GB) loads,
 * compensates and plots at 3.5 GB; 11M x 47 only just loads.
 */
export const WASM_DATA_LIMIT = 1600e6
const MB = 1e6
const fmtMB = (n: number) => `${Math.round(n / MB).toLocaleString()} MB`
const sampleBytes = (s: { nEvents: number; params: unknown[] }) => s.nEvents * s.params.length * 4

/** Event data held by the samples loaded in the engine now (other than `except`). */
function loadedBytes(except?: string): { bytes: number; n: number } {
  const doc = useWorkspace.getState().doc
  let bytes = 0
  let n = 0
  for (const id of Object.keys(get().engineIds)) {
    const s = doc.samples[id]
    if (!s || id === except) continue
    bytes += sampleBytes(s)
    n++
  }
  return { bytes, n }
}

/** Why `need` bytes of event data cannot be loaded into the engine now, or null when they fit. */
function capacityProblem(engine: Engine, need: number, except?: string): string | null {
  if (engine.kind !== 'wasm') return null
  const loaded = loadedBytes(except)
  if (need + loaded.bytes <= WASM_DATA_LIMIT) return null
  const limit = `about ${fmtMB(WASM_DATA_LIMIT)}`
  if (need > WASM_DATA_LIMIT)
    return `this exceeds what the browser engine can hold (${limit}). Use the desktop app or a subsample.`
  return `together with the ${loaded.n} sample${loaded.n === 1 ? '' : 's'} already loaded (${fmtMB(loaded.bytes)}) this exceeds what the browser engine can hold (${limit}). Remove samples first, or use the desktop app or a subsample.`
}

/**
 * Resident memory of the browser engine per byte of event data ($TOT × $PAR × 4): the decoded
 * columns plus bounded caches (compensated detectors in use, transformed columns). Files are
 * streamed in, so their bytes are never held next to the columns. Measured on a 5M × 47 file
 * (940 MB): the tab holds about 1.3× after load and plotting; caches can add up to 1×.
 */
export const RESIDENT_FACTOR = 1.8
/** Resident memory the browser engine can use in practice (wasm32 heap within one tab). */
export const MEMORY_BUDGET = 2.5e9

export interface MemoryCheck {
  name: string
  events: number
  params: number
  /** Estimated resident bytes for this file, and for the samples already loaded. */
  estimate: number
  loaded: number
  budget: number
  /** Suggested subsample: keep every n-th event. */
  every: number
}
export type MemoryChoice = 'load' | 'subsample' | 'skip'
let memoryPrompt: ((c: MemoryCheck) => Promise<MemoryChoice>) | null = null
/** How the user is asked before loading a file that would exceed the memory budget (set by the UI). */
export function registerMemoryPrompt(f: (c: MemoryCheck) => Promise<MemoryChoice>): () => void {
  memoryPrompt = f
  return () => {
    if (memoryPrompt === f) memoryPrompt = null
  }
}

/** Estimated resident bytes of a sample in the engine. */
export const residentBytes = (events: number, params: number) =>
  events * params * 4 * RESIDENT_FACTOR

/** Every n-th event to keep (1 = all), or null when the user chose not to load the file. */
async function memoryChoice(
  engine: Engine,
  name: string,
  size: { tot: number; par: number },
): Promise<number | null> {
  if (engine.kind !== 'wasm' || !memoryPrompt) return 1
  const estimate = residentBytes(size.tot, size.par)
  const loaded = loadedBytes().bytes * RESIDENT_FACTOR
  if (estimate + loaded <= MEMORY_BUDGET) return 1
  const room = Math.max(MEMORY_BUDGET - loaded, MEMORY_BUDGET / 10)
  const every = Math.max(2, Math.ceil(estimate / room))
  const choice = await memoryPrompt({
    name,
    events: size.tot,
    params: size.par,
    estimate,
    loaded,
    budget: MEMORY_BUDGET,
    every,
  })
  return choice === 'skip' ? null : choice === 'subsample' ? every : 1
}

/*
 * Files are decoded by the engine one at a time: a second large file never streams in while the
 * first one is still held in transit, and reloads report "n of N".
 */
let loadChain: Promise<unknown> = Promise.resolve()
let loadsQueued = 0
let loadsStarted = 0
function serial<T>(job: () => Promise<T>): Promise<T> {
  const run = loadChain.then(job, job)
  loadChain = run.catch(() => undefined)
  return run
}
/** Run a reload in the queue, publishing "Loading <name> (n of N)" while it runs. */
function queuedLoad(name: string, job: (progress: (f: number) => void) => Promise<void>) {
  loadsQueued++
  return serial(async () => {
    const index = ++loadsStarted
    set({ loading: { name, index, total: loadsQueued, fraction: 0 } })
    const progress = (fraction: number) =>
      set((s) => (s.loading ? { loading: { ...s.loading, fraction } } : {}))
    try {
      await job(progress)
    } finally {
      if (loadsStarted === loadsQueued) {
        loadsQueued = 0
        loadsStarted = 0
        set({ loading: null })
      }
    }
  })
}

/** A file read piece by piece. */
const fileSource = (file: Blob) => ({
  size: file.size,
  read: async (a: number, b: number) => new Uint8Array(await file.slice(a, b).arrayBuffer()),
})

const HEAD = 64 * 1024
const ZIP = [0x50, 0x4b, 0x03, 0x04]

/** $TOT and $PAR from an FCS file's TEXT segment, reading only the start of the file. */
export async function readFcsSize(
  file: Blob,
  head?: Uint8Array,
): Promise<{ tot: number; par: number } | null> {
  const h = head ?? new Uint8Array(await file.slice(0, HEAD).arrayBuffer())
  const ascii = (a: number, b: number) => String.fromCharCode(...h.subarray(a, b))
  if (h.length < 58 || !ascii(0, 3).startsWith('FCS')) return null
  const begin = Number.parseInt(ascii(10, 18).trim(), 10)
  const end = Number.parseInt(ascii(18, 26).trim(), 10)
  if (!(begin > 0 && end > begin)) return null
  const text =
    end < h.length
      ? h.subarray(begin, end + 1)
      : new Uint8Array(await file.slice(begin, end + 1).arrayBuffer())
  const kw = parseText(text)
  const tot = Number(kw.$TOT)
  const par = Number(kw.$PAR)
  return tot >= 0 && par > 0 ? { tot, par } : null
}

/** Keyword/value pairs of a TEXT segment (first byte is the delimiter; doubled delimiters escape it). */
function parseText(text: Uint8Array): Record<string, string> {
  const delim = text[0]
  const parts: string[] = []
  let cur: number[] = []
  for (let i = 1; i < text.length; i++) {
    const c = text[i] as number
    if (c !== delim) cur.push(c)
    else if (text[i + 1] === delim && cur.length > 0) {
      cur.push(c)
      i++
    } else {
      parts.push(String.fromCharCode(...cur))
      cur = []
    }
  }
  const out: Record<string, string> = {}
  for (let i = 0; i + 1 < parts.length; i += 2)
    out[(parts[i] as string).toUpperCase()] = parts[i + 1] as string
  return out
}

/** Detector of a matrix that the frame does not have, from the engine's message. */
const missingDetector = (msg: string) =>
  /detector "([^"]*)" is not a column of the frame/.exec(msg)?.[1]

/** Engine messages a user should never see verbatim. */
function friendly(msg: string, what: string): string {
  const det = missingDetector(msg)
  return det !== undefined
    ? `${what} names a detector (${det}) that is not in this sample; showing uncompensated data`
    : msg
}

let openProjectFile: ((file: File) => Promise<boolean>) | null = null
/** How a `.flowstate` handed to the FCS import is opened (set by the project commands). */
export function registerProjectOpener(f: (file: File) => Promise<boolean>) {
  openProjectFile = f
}

/** Keys being written by an import that is still running; storage sweeps must keep them. */
export const pendingFcsKeys = new Set<string>()

/** Stop running imports after the file in progress. */
export const cancelImport = () => set({ importCancel: true })

let queued = 0
let done = 0

/** Import FCS files: decode in the engine, keep the bytes in the project store, add to the document. */
export async function importFiles(
  files: Iterable<File>,
  groupId: string = DEFAULT_GROUP_ID,
): Promise<{
  added: string[]
  failed: { name: string; message: string }[]
  warnings: { name: string; message: string }[]
  /** Projects (`.flowstate` given as FCS) that were opened instead. */
  opened: string[]
}> {
  const { engine } = get()
  const added: string[] = []
  const failed: { name: string; message: string }[] = []
  const warnings: { name: string; message: string }[] = []
  const opened: string[] = []
  if (!engine)
    return { added, failed: [{ name: '', message: 'Engine is not ready yet' }], warnings, opened }
  const list = [...files]
  // One import is one undo step (its matrices and samples together).
  const batch = `import:${newId()}`
  queued += list.length
  set((s) => ({ importing: s.importing + 1 }))
  try {
    for (const file of list) {
      done++
      if (get().importCancel) {
        failed.push({ name: file.name, message: 'Not imported: the import was cancelled' })
        continue
      }
      set({ importProgress: { name: file.name, index: done, total: queued } })
      const id = newId()
      let eid: string | null = null
      try {
        const head = new Uint8Array(await file.slice(0, HEAD).arrayBuffer())
        if (ZIP.every((b, i) => head[i] === b)) {
          if (!openProjectFile) throw new Error('Projects cannot be opened here')
          if (await openProjectFile(file)) opened.push(file.name)
          continue
        }
        const size = await readFcsSize(file, head)
        if (!size) throw new Error('Not an FCS file')
        // beyond what the engine can hold at all, refuse (below); else ask when over the budget
        const every =
          capacityProblem(engine, size.tot * size.par * 4) === null
            ? await memoryChoice(engine, file.name, size)
            : 1
        if (every === null)
          throw new Error(
            `Not imported: ${size.tot.toLocaleString()} events × ${size.par} parameters need more memory than the browser engine has room for`,
          )
        const problem = capacityProblem(engine, Math.ceil(size.tot / every) * size.par * 4)
        if (problem)
          throw new Error(
            `${fmtMB(file.size)} (${size.tot.toLocaleString()} events × ${size.par} parameters); ${problem}`,
          )
        const info = await serial(() =>
          engine.loadFcsFrom
            ? engine.loadFcsFrom(file.name, fileSource(file), { every })
            : file.arrayBuffer().then((b) => engine.loadFcs(file.name, new Uint8Array(b))),
        )
        eid = info.id
        pendingFcsKeys.add(id)
        await saveFcs(id, file)
        const names = new Set(info.params.map((p) => p.name))
        const unknown = info.spillover?.detectors.find((d) => !names.has(d))
        const spillover = unknown === undefined ? info.spillover : null
        if (unknown !== undefined) {
          const msg = `Spillover matrix names a detector (${unknown}) that is not in the file; imported without compensation`
          warnings.push({ name: file.name, message: msg })
        }
        const ws = useWorkspace.getState()
        let compId: string | null = null
        if (spillover) {
          compId = newId()
          ws.dispatch(
            {
              type: 'addCompensation',
              comp: {
                id: compId,
                name: `${file.name.replace(/\.fcs$/i, '')} (acquisition)`,
                spec: spillover,
                origin: 'acquisition',
              },
            },
            batch,
          )
        }
        ws.dispatch(
          {
            type: 'addSample',
            transformDefaults: preferredTransformDefaults(ws.doc.transformDefaults, info.params),
            sample: {
              id,
              name: file.name.replace(/\.(fcs|lmd)$/i, ''),
              nEvents: info.n_events,
              params: info.params,
              keywords: info.keywords,
              spillover,
              fcsKey: id,
              groupId,
              compensationId: compId,
              transforms: {},
              tags: {},
              ...(every > 1 ? { every } : {}),
            },
          },
          batch,
        )
        set((s) => ({
          engineIds: { ...s.engineIds, [id]: info.id },
          status: { ...s.status, [id]: 'ready' },
        }))
        if (unknown !== undefined)
          set((s) => ({
            errors: { ...s.errors, [id]: warnings[warnings.length - 1]?.message ?? '' },
          }))
        await syncCompensation(id)
        added.push(id)
      } catch (e) {
        if (eid && !get().engineIds[id]) void engine.unloadSample(eid).catch(() => undefined)
        failed.push({ name: file.name, message: importMessage(file.name, message(e)) })
      } finally {
        pendingFcsKeys.delete(id)
      }
    }
  } finally {
    set((s) => {
      const importing = s.importing - 1
      if (importing > 0) return { importing }
      queued = 0
      done = 0
      return { importing, importProgress: null, importCancel: false }
    })
  }
  return { added, failed, warnings, opened }
}

/** Storage and engine failures in words. */
function importMessage(name: string, msg: string): string {
  if (/QuotaExceeded|quota/i.test(msg))
    return `Not enough browser storage for ${name}; remove samples or free disk space`
  if (/AbortError|UnknownError/.test(msg))
    return `The browser could not store ${name} (${msg}); free disk space and try again`
  return friendly(msg, 'The spillover matrix')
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
  const problem = capacityProblem(engine, sampleBytes(sample), sampleId)
  if (problem) {
    patch(
      sampleId,
      'error',
      `${sample.name} has ${sample.nEvents.toLocaleString()} events × ${sample.params.length} parameters; ${problem}`,
    )
    return Promise.resolve()
  }
  patch(sampleId, 'loading')
  const missing = 'The FCS data for this sample is not in the project store'
  const p = queuedLoad(sample.name, async (progress) => {
    try {
      // removed, or the engine was replaced, while waiting in the queue
      const s = useWorkspace.getState().doc.samples[sampleId]
      if (!s || get().engine !== engine) return
      let info: Awaited<ReturnType<Engine['loadFcs']>>
      if (engine.loadFcsFrom) {
        const src = await fcsSource(s.fcsKey)
        if (!src) return patch(sampleId, 'missing', missing)
        info = await engine.loadFcsFrom(s.name, src, {
          ...(s.every ? { every: s.every } : {}),
          onProgress: progress,
        })
      } else {
        const bytes = await loadFcs(s.fcsKey)
        if (!bytes) return patch(sampleId, 'missing', missing)
        info = await engine.loadFcs(s.name, bytes)
      }
      set((st) => ({ engineIds: { ...st.engineIds, [sampleId]: info.id } }))
      patch(sampleId, 'ready')
      await syncCompensation(sampleId)
    } catch (e) {
      patch(sampleId, 'error', e instanceof Error ? e.message : String(e))
    } finally {
      inflight.delete(sampleId)
    }
  })
  inflight.set(sampleId, p)
  return p
}

/**
 * Push the document's compensation for a sample to the engine when it differs from what is
 * applied. Never rejects: a matrix the sample cannot take is reported on the sample instead.
 */
export async function syncCompensation(sampleId: string): Promise<void> {
  const { engine, engineIds } = get()
  const doc = useWorkspace.getState().doc
  const sample = doc.samples[sampleId]
  const eid = engineIds[sampleId]
  if (!engine || !sample || !eid) return
  const comp = sample.compensationId ? doc.compensations[sample.compensationId] : undefined
  const spec = comp?.spec ?? null
  const key = spec ? JSON.stringify(spec) : ''
  if (appliedComp.get(sampleId) === key || failedComp.get(sampleId) === key) return
  try {
    await engine.setCompensation(eid, spec)
  } catch (e) {
    failedComp.set(sampleId, key)
    compErrored.add(sampleId)
    const msg = friendly(message(e), `Compensation "${comp?.name ?? ''}"`)
    set((s) => ({ errors: { ...s.errors, [sampleId]: msg } }))
    return
  }
  failedComp.delete(sampleId)
  appliedComp.set(sampleId, key)
  const clear = compErrored.delete(sampleId)
  set((s) => {
    const errors = { ...s.errors }
    if (clear && s.status[sampleId] === 'ready') delete errors[sampleId]
    return {
      errors,
      compVersion: { ...s.compVersion, [sampleId]: (s.compVersion[sampleId] ?? 0) + 1 },
    }
  })
}

export async function removeSampleFromEngine(sampleId: string): Promise<void> {
  const { engine, engineIds } = get()
  const eid = engineIds[sampleId]
  appliedComp.delete(sampleId)
  failedComp.delete(sampleId)
  compErrored.delete(sampleId)
  // Forget the engine copy before unloading it, so an undo that brings the sample straight back
  // loads it again instead of finding the id that is being unloaded.
  set((s) => {
    const { [sampleId]: _a, ...engineIds2 } = s.engineIds
    const { [sampleId]: _b, ...status } = s.status
    return { engineIds: engineIds2, status }
  })
  if (engine && eid) await engine.unloadSample(eid)
}

/** Mount once: loads samples that exist in the document but not yet in the engine, and keeps compensation in sync. */
export function useRuntimeSync(): void {
  const engine = useRuntime((s) => s.engine)
  const samples = useWorkspace((s) => s.doc.samples)
  const compensations = useWorkspace((s) => s.doc.compensations)
  // biome-ignore lint/correctness/useExhaustiveDependencies: compensations is the re-sync trigger
  useEffect(() => {
    if (!engine) return
    // the sample on screen loads first
    const shown = getDefaultStore().get(selectedSampleAtom)
    const ids = Object.keys(samples).sort((a, b) => Number(b === shown) - Number(a === shown))
    for (const id of ids) {
      if (!get().engineIds[id]) void ensureLoaded(id)
      else syncCompensation(id).catch(() => {})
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
