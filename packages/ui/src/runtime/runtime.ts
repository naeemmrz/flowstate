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
import { useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import { selectedSampleAtom } from '../shell/atoms'
import { preferredTransformDefaults } from '../shell/settings'
import { useWaitingGates, waitingSignature } from './waiting'

export type SampleStatus = 'loading' | 'ready' | 'missing' | 'error'

interface RuntimeState {
  engine: Engine | null
  /** doc sample id -> engine sample id (engine ids are session-scoped). */
  engineIds: Record<string, string>
  status: Record<string, SampleStatus>
  errors: Record<string, string>
  /** Bumped whenever the compensation applied to a sample changes; data hooks key on it. */
  compVersion: Record<string, number>
  /**
   * Working memory (estimated bytes) of the analysis runs going now, by step id: what each adds to
   * the engine holding the samples, and what it takes in the analysis engine.
   */
  runBytes: Record<string, { samples: number; worker: number }>
  /** Times the engine was replaced after a crash (the sample sync keys on it). */
  restarts: number
  importing: number
  /** The file being imported, as "index of total" over every import running now. */
  importProgress: { name: string; index: number; total: number } | null
  /** Files waiting for or being read by an import, in order (the workspace shows a row for each). */
  importFiles: { id: string; name: string; size: number; reading: boolean }[]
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
  runBytes: {},
  restarts: 0,
  importing: 0,
  importProgress: null,
  importFiles: [],
  importCancel: false,
  loading: null,
}))

const set = useRuntime.setState
const get = useRuntime.getState

let unsubRestart: (() => void) | null = null

export function setRuntimeEngine(engine: Engine | null) {
  unsubRestart?.()
  unsubRestart = engine?.onRestart?.(() => engineRestarted(engine)) ?? null
  forgetEngineState(engine, false)
}

function forgetEngineState(engine: Engine | null, restart: boolean) {
  onEngineReset?.(restart)
  set((s) => ({
    engine,
    engineIds: {},
    status: {},
    errors: {},
    compVersion: {},
    restarts: s.restarts + (engine && engine === s.engine ? 1 : 0),
  }))
  appliedComp.clear()
  failedComp.clear()
  compErrored.clear()
  inflight.clear()
}

/**
 * The engine crashed (out of memory) and was replaced by a fresh instance: nothing is loaded in it
 * any more. Forget the samples so the sync reloads them from the project store; recorded runs come
 * back from the result cache, except the one that failed (it keeps its error).
 */
function engineRestarted(engine: Engine) {
  // after the failed call has reported its error
  setTimeout(() => {
    if (get().engine === engine) forgetEngineState(engine, true)
  }, 0)
}

let onEngineReset: ((restart: boolean) => void) | null = null
/** `restart`: the same engine was replaced after a crash (failed steps keep their error). */
export function registerEngineReset(f: (restart: boolean) => void) {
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

/*
 * What limits the browser build (measured in Chromium, round 15: demo/beta/fix15/mem15.notes.md).
 * The engine is wasm32 code in a worker; the build sets no maximum, so its memory can grow to the
 * whole wasm32 address space, 4 GiB, and never shrinks. Each engine instance has a memory of its
 * own: the one in the "flowstate-engine" worker holds the samples, analysis fits run in a second
 * instance ("flowstate-analysis", same 4 GiB), and every FlowState tab has its own pair. The tab
 * (renderer process) has no cap of its own: it reached 7.4 GB in a run that finished. So the budget
 * is per engine instance, and the meter, the import question and the run check all use it.
 * Measured: loaded samples take 1.05x their event data in the engine (4 x 300k x 25, 2M x 37 and
 * 5M x 47: 1.42 GB for 1.36 GB; plotting adds the compensated columns it uses, +3 %).
 */
/** The wasm32 address space: what one engine instance can ever hold. */
export const ENGINE_HEAP = 2 ** 32
/** What an engine instance can use with room left for gating, plots and caches: the budget. */
export const MEMORY_BUDGET = 3.6e9
/** Above this an engine instance is about to trap (out of memory): refused outright. */
export const ENGINE_HARD_LIMIT = 4.0e9
/** The engine's own memory before any sample is loaded. */
export const ENGINE_BASE = 20e6
/** Engine memory per byte of event data of a loaded sample (columns, compensated copies in use). */
export const RESIDENT_FACTOR = 1.1
/** Engine memory of samples holding `data` bytes of event data. */
export const engineBytes = (data: number) => ENGINE_BASE + data * RESIDENT_FACTOR
/** Event data (events x parameters x 4 bytes) the engine can hold at all. */
export const WASM_DATA_LIMIT = Math.floor((ENGINE_HARD_LIMIT - ENGINE_BASE) / RESIDENT_FACTOR)
const MB = 1e6
const fmtMB = (n: number) =>
  n < MB && n > 0
    ? `${Math.max(1, Math.round(n / 1e3)).toLocaleString()} KB`
    : `${Math.round(n / MB).toLocaleString()} MB`
/** Largest parameter count the engine reads (a guard against a corrupt $PAR). */
const MAX_PARAMS = 4096
/** A header whose parameter count is believable (the event count is checked by the reader). */
const plausible = (s: { tot: number; par: number }) => s.par <= MAX_PARAMS
const sampleBytes = (s: { nEvents: number; params: unknown[] }) => s.nEvents * s.params.length * 4

/** A number from localStorage (hidden override for tests and small machines), else `dflt`. */
function tunable(key: string, dflt: number): number {
  try {
    const v = Number(globalThis.localStorage?.getItem(key))
    return v > 0 ? v : dflt
  } catch {
    return dflt
  }
}
const dataLimit = () => tunable('flowstate.dataLimit', WASM_DATA_LIMIT)

/**
 * Event data held by the samples in the engine now, and by those queued or being read into it
 * (other than `except`): a project counts from its load, not from its first plot.
 */
function loadedBytes(except?: string): { bytes: number; n: number; loading: number } {
  const doc = useWorkspace.getState().doc
  const { engineIds } = get()
  let bytes = 0
  let n = 0
  let loading = 0
  for (const id of new Set([...Object.keys(engineIds), ...inflight.keys()])) {
    const s = doc.samples[id]
    if (!s || id === except) continue
    bytes += sampleBytes(s)
    n++
    if (!engineIds[id]) loading++
  }
  return { bytes, n, loading }
}

/**
 * Estimated memory of the engine that holds the samples (the browser build's engine can use
 * `budget`), and of the analysis engine while a run goes (same budget, a memory of its own).
 */
export function memoryEstimate(): {
  bytes: number
  budget: number
  samples: number
  /** Samples counted that are still queued or being read. */
  loading: number
  /** Part of `bytes` that is the working memory of analysis runs going now. */
  runs: number
  /** The analysis engine's memory while runs go. */
  worker: number
} {
  const l = loadedBytes()
  const rs = Object.values(get().runBytes)
  const runs = rs.reduce((a, r) => a + r.samples, 0)
  // files still being imported count already
  return {
    runs,
    worker: rs.reduce((a, r) => Math.max(a, r.worker), 0),
    bytes: engineBytes(l.bytes + reserved) + runs,
    budget: budget(),
    samples: l.n,
    loading: l.loading,
  }
}

/** Why `need` bytes of event data cannot be loaded into the engine now, or null when they fit. */
function capacityProblem(engine: Engine, need: number, except?: string): string | null {
  if (engine.kind !== 'wasm') return null
  const loaded = loadedBytes(except)
  const limitBytes = dataLimit()
  if (need + loaded.bytes <= limitBytes) return null
  const limit = `about ${fmtMB(limitBytes)}`
  if (need > limitBytes)
    return `this exceeds what the browser engine can hold (${limit}), even as a subsample. Use the desktop app.`
  return `together with the ${loaded.n} sample${loaded.n === 1 ? '' : 's'} already loaded (${fmtMB(loaded.bytes)}) this exceeds what the browser engine can hold (${limit}). Remove samples first, or use the desktop app.`
}

/** Coarsest subsample offered (every n-th event). */
export const MAX_EVERY = 100
/** Share of the computer's memory one engine instance may plan to use (the analysis engine and
 * the page need the rest). */
export const DEVICE_SHARE = 0.45
/**
 * The budget on a computer with `deviceGB` of memory (Chromium's `navigator.deviceMemory`: rounded
 * down, at most 8). Smaller machines get a smaller budget; 8 GB and up, or no figure (Firefox,
 * Safari), get the measured `MEMORY_BUDGET`.
 */
export function deviceBudget(deviceGB?: number): number {
  if (!deviceGB || !Number.isFinite(deviceGB) || deviceGB <= 0) return MEMORY_BUDGET
  return Math.min(MEMORY_BUDGET, deviceGB * 1e9 * DEVICE_SHARE)
}
const deviceGB = (): number | undefined =>
  (globalThis.navigator as { deviceMemory?: number } | undefined)?.deviceMemory
/** The budget of an engine instance (a hidden override for tests and small machines). */
export const budget = () => tunable('flowstate.memoryBudget', deviceBudget(deviceGB()))

export interface PlannedFile {
  name: string
  events: number
  params: number
}
export interface MemoryCheck {
  /** Every FCS file of the import, in order. */
  files: PlannedFile[]
  /** The files that make it not fit (the largest, fewest such). */
  culprits: string[]
  /** Estimated engine memory after the whole import, and of what is loaded already (both counted against `budget`). */
  estimate: number
  loaded: number
  budget: number
  /** Loading every event is possible at all (within what the engine can hold), though risky. */
  canLoadAll: boolean
  /** Keep every n-th event of every file so that all fit; null when even that can't. */
  every: number | null
  /** How many of the first files fit with all their events. */
  fitFirst: number
}
export type MemoryChoice = 'load' | 'subsample' | 'first' | 'skip'
let memoryPrompt: ((c: MemoryCheck) => Promise<MemoryChoice>) | null = null
/** How the user is asked before an import that would exceed the memory budget (set by the UI). */
export function registerMemoryPrompt(f: (c: MemoryCheck) => Promise<MemoryChoice>): () => void {
  memoryPrompt = f
  return () => {
    if (memoryPrompt === f) memoryPrompt = null
  }
}

/** Event data planned by imports still running (their files not loaded yet). */
let reserved = 0

const fileData = (f: PlannedFile, every: number) => Math.ceil(f.events / every) * f.params * 4

/**
 * Engine memory after loading `files` (each subsampled to every `every`-th event) on top of
 * `loaded` bytes of event data, or null when the engine cannot hold them at all. Files are read
 * piece by piece, so loading peaks no higher than what the samples then hold (measured: the
 * engine's memory, which never shrinks, ends at 1.05x the data).
 */
export function batchPeak(
  files: PlannedFile[],
  loaded: number,
  every = 1,
  limit = WASM_DATA_LIMIT,
): number | null {
  let acc = loaded
  for (const f of files) {
    acc += fileData(f, every)
    if (acc > limit) return null
  }
  return engineBytes(acc)
}

/** The memory question for an import, or null when it fits as it is. */
export function planMemory(
  files: PlannedFile[],
  loaded: number,
  limit = WASM_DATA_LIMIT,
  cap = MEMORY_BUDGET,
): MemoryCheck | null {
  const fits = (fs: PlannedFile[], every = 1) => {
    const p = batchPeak(fs, loaded, every, limit)
    return p !== null && p <= cap
  }
  if (files.length === 0 || fits(files)) return null
  let every: number | null = null
  for (let k = 2; k <= MAX_EVERY; k++)
    if (fits(files, k)) {
      every = k
      break
    }
  let fitFirst = 0
  while (fitFirst < files.length && fits(files.slice(0, fitFirst + 1))) fitFirst++
  // the biggest files (later ones first among equals) whose absence lets the rest fit
  const order = files
    .map((f, i) => ({ f, i }))
    .sort((a, b) => fileData(b.f, 1) - fileData(a.f, 1) || b.i - a.i)
  const out = new Set<number>()
  for (const { i } of order) {
    if (fits(files.filter((_, j) => !out.has(j)))) break
    out.add(i)
  }
  const all = batchPeak(files, loaded, 1, Number.POSITIVE_INFINITY) ?? 0
  return {
    files,
    culprits: files.filter((_, j) => out.has(j)).map((f) => f.name),
    estimate: all,
    loaded: loaded > 0 ? engineBytes(loaded) : 0,
    budget: cap,
    canLoadAll: batchPeak(files, loaded, 1, limit) !== null,
    every,
    fitFirst,
  }
}

/** Existing samples a file re-imports: same name and event count. */
export interface DuplicateCheck {
  names: string[]
}
export type DuplicateChoice = 'skip' | 'replace' | 'keep'
let duplicatePrompt: ((c: DuplicateCheck) => Promise<DuplicateChoice>) | null = null
/** How the user is asked about FCS files that are already in the project (set by the UI). */
export function registerDuplicatePrompt(
  f: (c: DuplicateCheck) => Promise<DuplicateChoice>,
): () => void {
  duplicatePrompt = f
  return () => {
    if (duplicatePrompt === f) duplicatePrompt = null
  }
}

const stem = (name: string) => name.replace(/\.(fcs|lmd)$/i, '')
/** The sample a file with this name and $TOT already is in the document, if any. */
function existingSample(name: string, tot: number): string | null {
  const doc = useWorkspace.getState().doc
  for (const id of doc.sampleOrder) {
    const s = doc.samples[id]
    if (!s || s.name !== stem(name)) continue
    const total = Number(s.keywords.$TOT ?? s.nEvents * (s.every ?? 1))
    if (total === tot) return id
  }
  return null
}

/*
 * Files waiting in an import are kept in sessionStorage (per tab, survives a reload), so a reload
 * mid-import can report the ones it cut off. Each entry has the sample id the file was going to get.
 */
const QUEUE = 'flowstate.importQueue'
let importQueue: { name: string; id: string }[] = []
/*
 * A copy in localStorage survives a killed browser or tab, which takes the per-tab sessionStorage
 * with it. It names the page instance that wrote it; a later start reports the queue whenever that
 * instance is gone, however soon (an instance holds a Web Lock for as long as it lives). Without
 * Web Locks, a heartbeat older than STALE_MS stands in for "gone".
 */
const QUEUE_SHARED = 'flowstate.importQueue.shared'
const STALE_MS = 8000
const INSTANCE = Math.random().toString(36).slice(2) + Date.now().toString(36)
const lockName = (id: string) => `flowstate.instance.${id}`
try {
  void globalThis.navigator?.locks?.request(lockName(INSTANCE), () => new Promise<void>(() => {}))
} catch {
  // no Web Locks
}
/** Whether another page instance is still running (null: cannot tell). */
async function instanceAlive(id: string): Promise<boolean | null> {
  try {
    const locks = globalThis.navigator?.locks
    if (!locks) return null
    const { held } = await locks.query()
    return !!held?.some((l) => l.name === lockName(id))
  } catch {
    return null
  }
}
let beat: ReturnType<typeof setInterval> | undefined
const writeShared = () => {
  try {
    globalThis.localStorage?.setItem(
      QUEUE_SHARED,
      JSON.stringify({ at: Date.now(), owner: INSTANCE, queue: importQueue }),
    )
  } catch {
    // storage blocked
  }
}
const saveQueue = () => {
  try {
    if (importQueue.length > 0) {
      globalThis.sessionStorage?.setItem(QUEUE, JSON.stringify(importQueue))
      writeShared()
      beat ??= setInterval(writeShared, 2000)
    } else {
      globalThis.sessionStorage?.removeItem(QUEUE)
      globalThis.localStorage?.removeItem(QUEUE_SHARED)
      if (beat) clearInterval(beat)
      beat = undefined
    }
  } catch {
    // storage blocked: no report after a reload
  }
}
/** Files an import cut short by a reload or a closed browser never added (call once the project is restored). */
export async function takeInterruptedImports(): Promise<string[]> {
  let raw: string | null = null
  try {
    raw = globalThis.sessionStorage?.getItem(QUEUE) ?? null
    globalThis.sessionStorage?.removeItem(QUEUE)
    // killed tab or browser: the shared copy of an instance that no longer runs
    const shared = globalThis.localStorage?.getItem(QUEUE_SHARED)
    if (shared) {
      const { at, owner, queue } = JSON.parse(shared) as {
        at: number
        owner?: string
        queue: unknown
      }
      if (owner !== INSTANCE) {
        const alive = owner ? await instanceAlive(owner) : null
        const gone = alive === null ? Date.now() - at > STALE_MS : !alive
        if (gone) {
          globalThis.localStorage?.removeItem(QUEUE_SHARED)
          raw ??= JSON.stringify(queue)
        }
      }
    }
  } catch {
    return []
  }
  if (!raw || importQueue.length > 0) return []
  try {
    const doc = useWorkspace.getState().doc
    return (JSON.parse(raw) as { name: string; id: string }[])
      .filter((e) => !doc.samples[e.id])
      .map((e) => e.name)
  } catch {
    return []
  }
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
  const ids = list.map(() => newId())
  const mine = list.map((f, i) => ({ name: f.name, id: ids[i] as string }))
  importQueue.push(...mine)
  saveQueue()
  const dequeue = (id: string) => {
    importQueue = importQueue.filter((e) => e.id !== id)
    saveQueue()
    set((s) => ({ importFiles: s.importFiles.filter((e) => e.id !== id) }))
  }
  set((s) => ({
    importFiles: [
      ...s.importFiles,
      ...list.map((f, i) => ({ id: ids[i] as string, name: f.name, size: f.size, reading: false })),
    ],
  }))
  queued += list.length
  set((s) => ({ importing: s.importing + 1 }))
  /** Event data this import has reserved per file (released as each file is done). */
  const held = new Map<number, number>()
  try {
    const plan = await planBatch(engine, list)
    for (const [i, bytes] of plan.reserve) held.set(i, bytes)
    for (const bytes of held.values()) reserved += bytes
    for (const [i, file] of list.entries()) {
      const id = ids[i] as string
      done++
      try {
        if (get().importCancel) {
          failed.push({ name: file.name, message: 'Not imported: the import was cancelled' })
          continue
        }
        const skipped = plan.skip.get(i)
        if (skipped) {
          failed.push({ name: file.name, message: skipped })
          continue
        }
        set((s) => ({
          importProgress: { name: file.name, index: done, total: queued },
          importFiles: s.importFiles.map((e) => (e.id === id ? { ...e, reading: true } : e)),
        }))
        await importOne(engine, file, i, id, plan, batch, groupId, {
          added,
          failed,
          warnings,
          opened,
        })
      } finally {
        reserved -= held.get(i) ?? 0
        held.delete(i)
        dequeue(id)
      }
    }
  } finally {
    for (const bytes of held.values()) reserved -= bytes
    for (const e of mine) dequeue(e.id)
    set((s) => {
      const importing = s.importing - 1
      if (importing > 0) return { importing }
      queued = 0
      done = 0
      return { importing, importProgress: null, importFiles: [], importCancel: false }
    })
  }
  return { added, failed, warnings, opened }
}

interface BatchPlan {
  heads: Map<number, Uint8Array>
  sizes: Map<number, { tot: number; par: number }>
  /** File index -> why it is not imported (the user's choice). */
  skip: Map<number, string>
  /** File index -> keep every n-th event. */
  every: Map<number, number>
  /** File index -> the existing sample whose data it replaces. */
  replace: Map<number, string>
  /** File index -> event data it will add to the engine. */
  reserve: Map<number, number>
}

const dims = (s: { tot: number; par: number }) =>
  `${s.tot.toLocaleString()} event${s.tot === 1 ? '' : 's'} × ${s.par.toLocaleString()} parameter${s.par === 1 ? '' : 's'}`

/**
 * One decision per import, before anything loads: files already in the project (skip / replace /
 * keep both), then memory for the whole batch (load all / subsample all alike / first N / none).
 */
async function planBatch(engine: Engine, list: File[]): Promise<BatchPlan> {
  const plan: BatchPlan = {
    heads: new Map(),
    sizes: new Map(),
    skip: new Map(),
    every: new Map(),
    replace: new Map(),
    reserve: new Map(),
  }
  for (const [i, file] of list.entries()) {
    try {
      const head = new Uint8Array(await file.slice(0, HEAD).arrayBuffer())
      plan.heads.set(i, head)
      if (ZIP.every((b, k) => head[k] === b)) continue
      const size = await readFcsSize(file, head)
      // a corrupt header is reported when its turn comes, not planned for
      if (size && plausible(size)) plan.sizes.set(i, size)
    } catch {
      // unreadable: reported when its turn comes
    }
  }
  const dups = [...plan.sizes].flatMap(([i, sz]) => {
    const id = existingSample((list[i] as File).name, sz.tot)
    return id ? [[i, id] as const] : []
  })
  if (dups.length > 0 && duplicatePrompt) {
    const choice = await duplicatePrompt({ names: dups.map(([i]) => (list[i] as File).name) })
    for (const [i, id] of dups) {
      if (choice === 'skip')
        plan.skip.set(i, 'Not imported: already in the project (skipped at your choice)')
      else if (choice === 'replace') plan.replace.set(i, id)
    }
  }
  if (engine.kind !== 'wasm') return plan
  const todo = [...plan.sizes].filter(([i]) => !plan.skip.has(i))
  const doc = useWorkspace.getState().doc
  // replaced samples give back what they hold
  let freed = 0
  for (const id of plan.replace.values()) {
    const s = doc.samples[id]
    if (s && get().engineIds[id]) freed += sampleBytes(s)
  }
  const loaded = Math.max(0, loadedBytes().bytes + reserved - freed)
  const check = planMemory(
    todo.map(([i, sz]) => ({ name: (list[i] as File).name, events: sz.tot, params: sz.par })),
    loaded,
    dataLimit(),
    budget(),
  )
  // nothing to choose (not even a subsample fits): those files are refused when their turn comes
  if (check && (check.canLoadAll || check.every !== null || check.fitFirst > 0)) {
    const choice: MemoryChoice = memoryPrompt ? await memoryPrompt(check) : 'load'
    todo.forEach(([i], k) => {
      if (choice === 'skip')
        plan.skip.set(i, 'Not imported: skipped at your choice (import cancelled)')
      else if (choice === 'first' && k >= check.fitFirst)
        plan.skip.set(
          i,
          `Not imported: skipped at your choice (only the first ${check.fitFirst} file${check.fitFirst === 1 ? '' : 's'} fit in memory)`,
        )
      else if (choice === 'subsample' && check.every) plan.every.set(i, check.every)
    })
  }
  for (const [i, sz] of todo)
    if (!plan.skip.has(i))
      plan.reserve.set(i, Math.ceil(sz.tot / (plan.every.get(i) ?? 1)) * sz.par * 4)
  return plan
}

async function importOne(
  engine: Engine,
  file: File,
  i: number,
  id: string,
  plan: BatchPlan,
  batch: string,
  groupId: string,
  out: {
    added: string[]
    failed: { name: string; message: string }[]
    warnings: { name: string; message: string }[]
    opened: string[]
  },
): Promise<void> {
  const { added, failed, warnings, opened } = out
  let eid: string | null = null
  const target = plan.replace.get(i)
  try {
    const head = plan.heads.get(i) ?? new Uint8Array(await file.slice(0, HEAD).arrayBuffer())
    if (ZIP.every((b, k) => head[k] === b)) {
      if (!openProjectFile) throw new Error('Projects cannot be opened here')
      if (await openProjectFile(file)) opened.push(file.name)
      return
    }
    const size = plan.sizes.get(i) ?? (await readFcsSize(file, head))
    // a header the quick look cannot read: the engine's reader names what is wrong
    if (!size && !String.fromCharCode(...head.subarray(0, 3)).startsWith('FCS'))
      throw new Error(
        file.size === 0 ? 'The file is empty' : 'Not an FCS file (it does not start with “FCS”)',
      )
    if (size && size.par > MAX_PARAMS)
      throw new Error(
        `Corrupt header: $PAR=${size.par.toLocaleString()} is not a plausible parameter count; the file is damaged`,
      )
    const every = plan.every.get(i) ?? 1
    const problem =
      size && plausible(size)
        ? capacityProblem(
            engine,
            Math.ceil(size.tot / every) * size.par * 4,
            // the sample being replaced is unloaded first
            target,
          )
        : null
    if (size && problem) throw new Error(`${fmtMB(file.size)} (${dims(size)}); ${problem}`)
    const info = await serial(() =>
      engine.loadFcsFrom
        ? engine.loadFcsFrom(file.name, fileSource(file), { every })
        : file.arrayBuffer().then((b) => engine.loadFcs(file.name, new Uint8Array(b))),
    )
    eid = info.id
    pendingFcsKeys.add(id)
    await saveFcs(id, file)
    for (const w of info.warnings ?? [])
      if (shownReaderNote(w)) warnings.push({ name: file.name, message: w })
    if (info.n_events === 0) warnings.push({ name: file.name, message: '0 events' })
    const names = new Set(info.params.map((p) => p.name))
    const unknown = info.spillover?.detectors.find((d) => !names.has(d))
    const spillover = unknown === undefined ? info.spillover : null
    if (unknown !== undefined) {
      const msg = `Spillover matrix names a detector (${unknown}) that is not in the file; imported without compensation`
      warnings.push({ name: file.name, message: msg })
    }
    const ws = useWorkspace.getState()
    if (target && ws.doc.samples[target]) {
      // same sample (gates, group, tags, tailoring stay); its data comes from the new file
      await removeSampleFromEngine(target)
      ws.dispatch(
        {
          type: 'replaceSampleData',
          id: target,
          fcsKey: id,
          nEvents: info.n_events,
          params: info.params,
          keywords: info.keywords,
          spillover,
          every: every > 1 ? every : null,
        },
        batch,
      )
      set((s) => ({
        engineIds: { ...s.engineIds, [target]: info.id },
        status: { ...s.status, [target]: 'ready' },
      }))
      await syncCompensation(target)
      added.push(target)
      return
    }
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
          name: stem(file.name),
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
    const owner = target ?? id
    if (eid && get().engineIds[owner] !== eid) void engine.unloadSample(eid).catch(() => undefined)
    failed.push({ name: file.name, message: importMessage(file.name, message(e)) })
  } finally {
    pendingFcsKeys.delete(id)
  }
}

/** Reader notes worth a user's attention (not routine keyword quirks of instruments). */
const shownReaderNote = (w: string) =>
  !/^subsampled|time channel ignored|^DATA start differs|ignored \(float data|on float data ignored/.test(
    w,
  )

/** Storage and engine failures in words (the browser's own text follows in brackets). */
export function importMessage(name: string, msg: string): string {
  if (/QuotaExceeded|quota|AbortError|transaction was aborted|UnknownError/i.test(msg))
    return `The browser has no room left to store ${name}: free disk space or remove samples, then import it again. (Browser error: ${msg})`
  const header = headerProblem(msg)
  if (header) return header
  const m = friendly(msg, 'The spillover matrix')
  return m.charAt(0).toUpperCase() + m.slice(1)
}

/**
 * The FCS reader's words for a header it cannot read ("invalid offset field text_begin: …") in
 * plain words, with the reader's own text after it as the detail.
 */
export function headerProblem(msg: string): string | null {
  const detail = msg.replace(/^Error:\s*/, '')
  if (/^not an FCS file: version field/i.test(detail))
    return `Not an FCS file (it does not start with “FCS”). Details: ${detail}`
  if (
    /^(invalid offset field|TEXT segment is empty|keyword .* has no value|required keyword \S+ missing|invalid \$BYTEORD)/i.test(
      detail,
    )
  )
    return `Not a readable FCS file (its header is damaged). Details: ${detail}`
  return null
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
      `${sample.name} has ${dims({ tot: sample.nEvents, par: sample.params.length })}; ${problem}`,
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

/**
 * Event data of the samples in the engine now, queued ones included, plus what other runs going
 * now add to it, in event-data bytes (for a run's memory estimate).
 */
export const loadedEventBytes = (): number =>
  loadedBytes().bytes +
  reserved +
  Object.values(get().runBytes).reduce((a, r) => a + r.samples, 0) / RESIDENT_FACTOR

/** Record (or with `null` clear) the working memory of a running analysis for the memory meter. */
export function setRunBytes(stepId: string, m: { total: number; worker: number } | null) {
  set((s) => {
    const { [stepId]: _, ...rest } = s.runBytes
    return {
      runBytes: m === null ? rest : { ...rest, [stepId]: { samples: m.total, worker: m.worker } },
    }
  })
}

/** Mount once: loads samples that exist in the document but not yet in the engine, and keeps compensation in sync. */
export function useRuntimeSync(): void {
  const engine = useRuntime((s) => s.engine)
  const restarts = useRuntime((s) => s.restarts)
  const samples = useWorkspace((s) => s.doc.samples)
  const compensations = useWorkspace((s) => s.doc.compensations)
  // biome-ignore lint/correctness/useExhaustiveDependencies: compensations and restarts are the re-sync triggers
  useEffect(() => {
    if (!engine) return
    // the sample on screen loads first
    const shown = getDefaultStore().get(selectedSampleAtom)
    const ids = Object.keys(samples).sort((a, b) => Number(b === shown) - Number(a === shown))
    for (const id of ids) {
      if (!get().engineIds[id]) void ensureLoaded(id)
      else syncCompensation(id).catch(() => {})
    }
  }, [engine, samples, compensations, restarts])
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
  // gates on a run's columns count 0 until it is ready: its finishing makes the counts new
  const waiting = useWaitingGates()
  const key = `${eid}|${compV}|${JSON.stringify(gates)}|${waitingSignature(waiting)}`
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

  // numbers of populations waiting for a run are left out (shown as pending, not as 0)
  const data = useMemo(() => {
    if (!state.data || waiting.size === 0) return state.data
    const counts = { ...state.data.counts }
    for (const id of waiting.keys()) delete counts[id]
    return { ...state.data, counts }
  }, [state.data, waiting])
  return { data, pending: state.key !== key, error: state.error }
}
