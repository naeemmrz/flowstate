import type { AnalysisResult } from '@flowstate/engine'
import { type IDBPDatabase, openDB } from 'idb'

/**
 * Analysis results (summary + derived columns) cached in IndexedDB so reopening a project restores
 * runs without recomputing. One entry per step, keyed by step id and checked against a hash of the
 * run's inputs; columns are stored per sample and split into parts well under 100 MB each.
 * Best effort: every failure just means a recompute.
 */

const DB = 'flowstate-results'
const PART = 8 * 1024 * 1024 // floats per stored part (32 MB)
const MAX_RUNS = 40
const MAX_BYTES = 1.5 * 1024 ** 3

export interface CachedSample {
  sampleId: string
  nEvents: number
  /** Number of parts per column, same order as `names`. */
  parts: number[]
}
interface RunEntry {
  stepId: string
  hash: string
  result: AnalysisResult
  names: string[]
  samples: CachedSample[]
  bytes: number
  usedAt: number
}

let dbp: Promise<IDBPDatabase> | null = null
function db(): Promise<IDBPDatabase> {
  dbp ??= openDB(DB, 1, {
    upgrade(d) {
      d.createObjectStore('runs', { keyPath: 'stepId' })
      d.createObjectStore('cols')
    },
  }).catch((e) => {
    dbp = null
    throw e
  })
  return dbp
}

const partKey = (stepId: string, sampleId: string, col: number, part: number) =>
  `${stepId}|${sampleId}|${col}|${part}`

/** Stable hash of anything JSON-serialisable (SHA-256 when available). */
export async function hashInputs(v: unknown): Promise<string> {
  const text = JSON.stringify(v)
  const subtle = globalThis.crypto?.subtle
  if (subtle) {
    const d = await subtle.digest('SHA-256', new TextEncoder().encode(text))
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
  }
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return `fnv${(h >>> 0).toString(16)}${text.length}`
}

async function deleteParts(d: IDBPDatabase, e: RunEntry): Promise<void> {
  const tx = d.transaction('cols', 'readwrite')
  for (const s of e.samples)
    s.parts.forEach((n, c) => {
      for (let p = 0; p < n; p++) void tx.store.delete(partKey(e.stepId, s.sampleId, c, p))
    })
  await tx.done
}

export interface StoredRun {
  hash: string
  result: AnalysisResult
  names: string[]
  samples: { sampleId: string; nEvents: number; columns: Float32Array[] }[]
}

/** Runs read from a project file: used before IndexedDB, which may be full or unavailable. */
const restored = new Map<string, StoredRun>()

/** Make a run read from a project file available to `loadRun` (and cache it for later sessions). */
export function restoreRun(stepId: string, run: StoredRun): void {
  restored.set(stepId, run)
  void saveRun(stepId, run.hash, run.result, run.names, run.samples)
}

async function readRun(stepId: string, hash: string | null): Promise<StoredRun | null> {
  try {
    const d = await db()
    const e = (await d.get('runs', stepId)) as RunEntry | undefined
    if (!e || (hash !== null && e.hash !== hash)) return null
    const samples = []
    for (const s of e.samples) {
      const columns: Float32Array[] = []
      for (let c = 0; c < e.names.length; c++) {
        const col = new Float32Array(s.nEvents)
        let at = 0
        for (let p = 0; p < (s.parts[c] ?? 0); p++) {
          const buf = (await d.get('cols', partKey(stepId, s.sampleId, c, p))) as
            | ArrayBuffer
            | undefined
          if (!buf) return null
          col.set(new Float32Array(buf), at)
          at += buf.byteLength / 4
        }
        if (at !== s.nEvents) return null
        columns.push(col)
      }
      samples.push({ sampleId: s.sampleId, nEvents: s.nEvents, columns })
    }
    await d.put('runs', { ...e, usedAt: Date.now() })
    return { hash: e.hash, result: e.result, names: e.names, samples }
  } catch {
    return null
  }
}

/** Cached result + columns per sample for this step, if the inputs are unchanged. */
export async function loadRun(stepId: string, hash: string): Promise<StoredRun | null> {
  const r = restored.get(stepId)
  if (r) {
    restored.delete(stepId)
    if (r.hash === hash) return r
  }
  return readRun(stepId, hash)
}

/** Whatever is cached for a step, with the hash of the inputs it was computed from. */
export const peekRun = (stepId: string): Promise<StoredRun | null> =>
  Promise.resolve(restored.get(stepId) ?? null).then((r) => r ?? readRun(stepId, null))

/** Store a finished run (replaces any older entry of the step), then evict least recently used. */
export async function saveRun(
  stepId: string,
  hash: string,
  result: AnalysisResult,
  names: string[],
  samples: { sampleId: string; columns: Float32Array[] }[],
): Promise<void> {
  try {
    const d = await db()
    const old = (await d.get('runs', stepId)) as RunEntry | undefined
    if (old) await deleteParts(d, old)
    const meta: CachedSample[] = []
    let bytes = 0
    for (const s of samples) {
      const parts: number[] = []
      for (const [c, col] of s.columns.entries()) {
        const n = Math.max(1, Math.ceil(col.length / PART))
        parts.push(n)
        for (let p = 0; p < n; p++) {
          const slice = col.slice(p * PART, (p + 1) * PART)
          bytes += slice.byteLength
          // one transaction per part, with a breath between: each copy into the store is a task of its own
          await d.put('cols', slice.buffer, partKey(stepId, s.sampleId, c, p))
          await new Promise<void>((r) => setTimeout(r, 0))
        }
      }
      meta.push({ sampleId: s.sampleId, nEvents: s.columns[0]?.length ?? 0, parts })
    }
    const entry: RunEntry = {
      stepId,
      hash,
      result,
      names,
      samples: meta,
      bytes,
      usedAt: Date.now(),
    }
    await d.put('runs', entry)
    await evict(d)
  } catch {
    // quota or private mode: results are simply recomputed next time
  }
}

async function evict(d: IDBPDatabase): Promise<void> {
  const all = ((await d.getAll('runs')) as RunEntry[]).sort((a, b) => b.usedAt - a.usedAt)
  let total = 0
  for (const [i, e] of all.entries()) {
    total += e.bytes
    if (i >= MAX_RUNS || total > MAX_BYTES) {
      await deleteParts(d, e)
      await d.delete('runs', e.stepId)
    }
  }
}

/** Drop a step's cached result. */
export async function forgetRun(stepId: string): Promise<void> {
  restored.delete(stepId)
  try {
    const d = await db()
    const e = (await d.get('runs', stepId)) as RunEntry | undefined
    if (!e) return
    await deleteParts(d, e)
    await d.delete('runs', stepId)
  } catch {
    // ignore
  }
}
