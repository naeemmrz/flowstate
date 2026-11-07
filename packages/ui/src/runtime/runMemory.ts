import type { AnalysisKind } from '@flowstate/engine'

/**
 * Memory of an analysis run in the browser engine (wasm32). A run touches two engine instances, each
 * capped at 4 GB: the one holding the samples gathers the features of every event of the population
 * and copies them out, and the analysis worker holds them twice (the payload and its decoded
 * copy) plus what the method needs per fitted event. Measured on 2M x 30 and 5M x 40 files in the
 * engine itself: 5M x 40 FlowSOM peaks at 2.75 GB (samples) and 1.7 GB (worker); UMAP costs about
 * 1.9 KB per fitted event at 30 parameters and 15 neighbours (200k events: 0.86 GB).
 */

/** What an instance can safely use of its 4 GB heap: the status bar's budget (runtime `MEMORY_BUDGET`), one figure everywhere. */
export const RUN_HEAP_LIMIT = 3.2e9
/** `RUN_HEAP_LIMIT`, or a localStorage override (hidden, for tests that must reach a real trap). */
function heapLimit(): number {
  try {
    const v = Number(globalThis.localStorage?.getItem('flowstate.runHeapLimit'))
    return v > 0 ? v : RUN_HEAP_LIMIT
  } catch {
    return RUN_HEAP_LIMIT
  }
}
/** Margin on the per-method estimate (the model is fitted on a few sizes). */
const SAFETY = 1.1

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
  /** The instance that holds the samples: feature gathering and the copy to the worker. */
  samples: number
  /** The analysis worker. */
  worker: number
  /** For the status bar: what the run adds to the loaded data while it goes (the worker, and the samples' instance growing by about one copy). */
  total: number
}

/** Estimated peak bytes of a run; `loaded` is the event data held by the samples in the engine. */
export function runMemory(shape: RunShape, loaded = 0): RunMemory {
  const feat = shape.total * shape.params * 4
  const algo = shape.fit * bytesPerFitEvent(shape.kind, shape.params, shape.options)
  const samples = loaded * 1.2 + 2 * feat
  const worker = (2 * feat + algo) * SAFETY
  return { samples, worker, total: 3 * feat + algo }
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
  const per = bytesPerFitEvent(shape.kind, shape.params, shape.options) * SAFETY
  const featW = 2 * shape.total * shape.params * 4 * SAFETY
  const room = limit - featW
  const fixedOk = room > 0 && m.samples <= limit
  const fits = fixedOk ? Math.floor(room / per) : 0
  // largest round number (3 significant digits) that still passes
  const round = (n: number) => {
    const p = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, n))) - 2)
    let r = Math.floor(n / p) * p
    for (let i = 0; i < 50 && r >= 1000; i++, r -= p) {
      const t = runMemory({ ...shape, fit: r }, loaded)
      if (t.samples <= limit && t.worker <= limit) break
    }
    return r
  }
  const head = `This run needs about ${gb(peak)} of memory; the browser engine can use about ${gb(limit)}.`
  if (fits >= 1000 && fits < shape.fit) {
    const n = round(fits)
    return {
      message: `${head} Use ${n.toLocaleString()} events or fewer, or fewer parameters.`,
      suggest: n,
    }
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
