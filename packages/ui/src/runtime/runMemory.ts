import type { AnalysisKind } from '@flowstate/engine'

import { budget, engineBytes } from './runtime'

/**
 * Memory of an analysis run in the browser engine (wasm32). A run touches two engine instances,
 * each with its own memory of at most 4 GiB and the same budget (runtime `MEMORY_BUDGET`): the one
 * holding the samples gathers the features of every event of the population, the fitted rows and
 * their MEM copy, and packs them into one buffer for the analysis worker; the worker holds them
 * twice (the payload and its decoded copy) plus what the method needs per fitted event.
 * Measured (round 15, Chromium): FlowSOM, 18 markers, 8.2M events of 6 samples (1.36 GB of event
 * data loaded), 3.2M fitted: the samples' engine went from 1.42 GB to 3.88 GB (3x the features
 * and fitted rows on top of the samples) and the worker reached 2.62 GB. That run finished, 0.4 GB
 * short of the 4 GiB trap, so the check now refuses it and offers a size that fits.
 */

/** Budget of an engine instance, or a localStorage override (hidden, for tests that must reach a real trap). */
function heapLimit(): number {
  try {
    const v = Number(globalThis.localStorage?.getItem('flowstate.runHeapLimit'))
    return v > 0 ? v : budget()
  } catch {
    return budget()
  }
}
/** Margin on the worker's estimate (the model is fitted on a few sizes; measured 2.62 GB, estimated 2.65 GB). */
const SAFETY = 1.25
/** The samples' engine holds the gathered features and fitted rows about three times at the peak. */
const GATHER = 3

export interface RunShape {
  kind: AnalysisKind
  /** Finite events of the whole population (all inputs): the features of all of them are gathered. */
  total: number
  /** Events fitted. */
  fit: number
  params: number
  options?: Record<string, unknown> | undefined
}

const opt = (o: Record<string, unknown> | undefined, k: string, def: number) => {
  const v = o?.[k]
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : def
}

/** Bytes per fitted event that the method itself needs (besides the two feature copies). */
export function bytesPerFitEvent(
  kind: AnalysisKind,
  d: number,
  options?: Record<string, unknown>,
): number {
  // the fitted rows and the MEM copy of them
  const rows = 8 * d
  switch (kind) {
    case 'pca':
      return rows + 100
    case 'kmeans':
    case 'flowsom':
      return rows + 150
    case 'umap':
      return rows + 110 * opt(options, 'n_neighbors', 15)
    case 'tsne':
      return rows + 130 * opt(options, 'perplexity', 30) + 200
    case 'phenograph':
      return rows + 75 * opt(options, 'k', 30)
  }
}

export interface RunMemory {
  /** The instance that holds the samples: the samples themselves plus feature gathering. */
  samples: number
  /** The analysis worker (an instance of its own). */
  worker: number
  /** For the status bar: what the run adds to the samples' instance while it goes. */
  total: number
}

/** Estimated peak bytes of a run; `loaded` is the event data held by the samples in the engine. */
export function runMemory(shape: RunShape, loaded = 0): RunMemory {
  const feat = shape.total * shape.params * 4
  const rows = shape.fit * shape.params * 4
  const algo = shape.fit * bytesPerFitEvent(shape.kind, shape.params, shape.options)
  const total = GATHER * (feat + rows)
  const worker = (2 * feat + algo) * SAFETY
  return { samples: engineBytes(loaded) + total, worker, total }
}

export interface RunMemoryProblem {
  /** The words for the form or the failure. */
  message: string
  /** Fitted events that would fit (rounded down), or null when fewer events do not help. */
  suggest: number | null
}

/** Why the run cannot fit the browser engine, or null. Suggests a number of fitted events. */
export function runMemoryProblem(shape: RunShape, loaded = 0): RunMemoryProblem | null {
  const m = runMemory(shape, loaded)
  const limit = heapLimit()
  if (m.samples <= limit && m.worker <= limit) return null
  const gb = (b: number) => `${(b / 1e9).toFixed(1)} GB`
  const peak = Math.max(m.samples, m.worker)
  const ok = (fit: number) => {
    const t = runMemory({ ...shape, fit }, loaded)
    return t.samples <= limit && t.worker <= limit
  }
  // the most fitted events that fit (both instances grow with them), to 3 significant digits
  let lo = 0
  let hi = shape.fit
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2)
    if (ok(mid)) lo = mid
    else hi = mid
  }
  const p = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, lo))) - 2)
  const fits = ok(lo) ? Math.floor(lo / p) * p : 0
  const head = `This run needs about ${gb(peak)} of memory; the browser engine can use about ${gb(limit)}.`
  if (fits >= 1000 && fits < shape.fit)
    return {
      message: `${head} Use at most ${fits.toLocaleString()} events in total, or fewer parameters.`,
      suggest: fits,
    }
  return {
    message: `${head} Use fewer parameters, a smaller population (a gate) or fewer samples, or run it in the desktop app.`,
    suggest: null,
  }
}

/** Shape of a stored analysis request; population sizes are not known, so the samples' sizes are used. */
export function shapeOfRequest(
  request: Record<string, unknown>,
  events: (sampleId: string) => number,
): RunShape | null {
  const kind = request.kind as AnalysisKind | undefined
  if (!kind) return null
  const inputs = (request.inputs as { sample: string }[] | undefined) ?? []
  const cap = request.max_events_per_sample
  const sizes = inputs.map((i) => events(i.sample))
  const total = sizes.reduce((a, b) => a + b, 0)
  const fit = typeof cap === 'number' ? sizes.reduce((a, n) => a + Math.min(cap, n), 0) : total
  return {
    kind,
    total,
    fit,
    params: ((request.params as unknown[] | undefined) ?? []).length,
    options: request.options as Record<string, unknown> | undefined,
  }
}

/** The largest events-per-sample cap that fits `total` fitted events over samples of these sizes. */
export function capForTotal(total: number, sizes: readonly number[]): number {
  const used = (c: number) => sizes.reduce((a, z) => a + Math.min(c, z), 0)
  let lo = 0
  let hi = Math.max(0, ...sizes)
  if (used(hi) <= total) return hi
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (used(mid) <= total) lo = mid
    else hi = mid - 1
  }
  return lo
}
