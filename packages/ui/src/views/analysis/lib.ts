import { type AnalysisKind, type AnalysisResult, OUT_OF_MEMORY_RUN } from '@flowstate/engine'
import type { Dim, ParamInfo, TransformSpec } from '@flowstate/schemas'
import type { GateDoc, GroupDoc, StepDoc, WorkspaceDoc } from '@flowstate/state'
import { findByPath, gatePath, pathText, populationPath } from '@flowstate/state'
import type { AnalysisSpec } from '../../runtime/steps'
import { isTechnical } from '../gating/lib'

/* ------------------------------------------------------------------ analysis kinds */

export type FieldKind = 'number' | 'select' | 'bool'
export interface OptionField {
  key: string
  label: string
  kind: FieldKind
  /** `undefined` default = engine decides ("auto"). */
  default?: number | string | boolean
  min?: number
  /** Shown instead of "Must be at least N." when the value is below `min`. */
  minMsg?: string
  max?: number
  step?: number
  /** Whole numbers only. */
  integer?: boolean
  help: string
  options?: { value: string; label: string }[]
}

export interface KindMeta {
  id: AnalysisKind
  title: string
  blurb: string
  /** Writes two embedding columns `<name>_1`, `<name>_2`. */
  embedding: boolean
  /** Writes a cluster column `<name>` with 1-based ids. */
  clusters: boolean
  /** Default downsampling: events per sample, or in total when `capTotal`. */
  defaultMax: number
  /** The event cap is for all samples together, split evenly across them (embeddings). */
  capTotal?: boolean
  fields: OptionField[]
}

export const KINDS: KindMeta[] = [
  {
    id: 'pca',
    title: 'PCA',
    blurb:
      'Linear projection onto the directions of greatest variance. Instant; a good first look.',
    embedding: true,
    clusters: false,
    defaultMax: 100_000,
    fields: [
      {
        key: 'components',
        integer: true,
        label: 'Components',
        kind: 'number',
        default: 2,
        min: 1,
        step: 1,
        help: 'Number of principal components written as columns (PCA_1, PCA_2, ...); at most the number of parameters.',
      },
    ],
  },
  {
    id: 'tsne',
    title: 't-SNE',
    blurb: 'Barnes-Hut t-SNE with PCA initialisation. Good local structure; slow on large inputs.',
    embedding: true,
    clusters: false,
    defaultMax: 20_000,
    capTotal: true,
    fields: [
      {
        key: 'perplexity',
        label: 'Perplexity',
        kind: 'number',
        default: 30,
        min: 2,
        step: 1,
        help: 'Effective neighbourhood size. 30 suits most data; at most (events - 1) / 3.',
      },
      {
        key: 'iterations',
        integer: true,
        label: 'Iterations',
        kind: 'number',
        default: 1000,
        min: 250,
        max: 5000,
        step: 50,
        help: 'Gradient steps. Fewer is faster but may leave clusters unresolved.',
      },
      {
        key: 'schedule',
        label: 'Schedule',
        kind: 'select',
        default: 'standard',
        help: 'opt-SNE adapts early exaggeration to the data size and often converges better on large inputs.',
        options: [
          { value: 'standard', label: 'Standard' },
          { value: 'opt_sne', label: 'opt-SNE' },
        ],
      },
    ],
  },
  {
    id: 'umap',
    title: 'UMAP',
    blurb: 'Uniform manifold approximation. Keeps more global structure than t-SNE and is faster.',
    embedding: true,
    clusters: false,
    defaultMax: 50_000,
    capTotal: true,
    fields: [
      {
        key: 'n_neighbors',
        integer: true,
        label: 'Neighbours',
        kind: 'number',
        default: 15,
        min: 2,
        max: 200,
        step: 1,
        help: 'Small values emphasise local detail, large values the overall layout.',
      },
      {
        key: 'min_dist',
        label: 'Min distance',
        kind: 'number',
        default: 0.1,
        min: 0,
        max: 1,
        step: 0.05,
        help: 'How tightly points may pack. Lower gives denser clumps.',
      },
      {
        key: 'epochs',
        integer: true,
        label: 'Epochs',
        kind: 'number',
        min: 10,
        max: 2000,
        step: 10,
        help: 'Leave empty for automatic (500 up to 10,000 events, otherwise 200).',
      },
    ],
  },
  {
    id: 'kmeans',
    title: 'k-means',
    blurb: 'Partitions events into k groups. Every event of the population gets a label.',
    embedding: false,
    clusters: true,
    defaultMax: 200_000,
    fields: [
      {
        key: 'k',
        integer: true,
        label: 'Clusters (k)',
        kind: 'number',
        default: 8,
        min: 2,
        step: 1,
        help: 'Number of clusters to find; at most a tenth of the events.',
      },
    ],
  },
  {
    id: 'flowsom',
    title: 'FlowSOM',
    blurb:
      'Self-organising map, then metaclustering of its nodes. Fast and the standard for cytometry.',
    embedding: false,
    clusters: true,
    defaultMax: 200_000,
    fields: [
      {
        key: 'xdim',
        integer: true,
        label: 'Grid width',
        kind: 'number',
        default: 10,
        min: 2,
        max: 30,
        step: 1,
        help: 'SOM grid is width x height nodes (100 by default).',
      },
      {
        key: 'ydim',
        integer: true,
        label: 'Grid height',
        kind: 'number',
        default: 10,
        min: 2,
        max: 30,
        step: 1,
        help: 'See grid width.',
      },
      {
        key: 'rlen',
        integer: true,
        label: 'Passes',
        kind: 'number',
        default: 10,
        min: 1,
        max: 100,
        step: 1,
        help: 'Training passes over the data.',
      },
      {
        key: 'metaclusters',
        integer: true,
        label: 'Metaclusters',
        kind: 'number',
        default: 10,
        min: 2,
        minMsg:
          'Must be at least 2: one metacluster is the whole population. For an overall comparison, run with 2, merge them in Merge metaclusters, then use Differential.',
        step: 1,
        help: 'Final number of populations the nodes are merged into; at most the grid nodes.',
      },
      {
        key: 'consensus',
        label: 'Consensus metaclustering',
        kind: 'bool',
        default: false,
        help: 'Resampling-based consensus (ConsensusClusterPlus style). More stable, a little slower.',
      },
    ],
  },
  {
    id: 'phenograph',
    title: 'PhenoGraph',
    blurb: 'Nearest-neighbour graph and Louvain communities. Finds the number of clusters itself.',
    embedding: false,
    clusters: true,
    defaultMax: 30_000,
    fields: [
      {
        key: 'k',
        integer: true,
        label: 'Neighbours (k)',
        kind: 'number',
        default: 30,
        min: 2,
        step: 1,
        help: 'Larger k gives fewer, larger clusters.',
      },
      {
        key: 'resolution',
        label: 'Resolution',
        kind: 'number',
        default: 1,
        min: 0.05,
        max: 10,
        step: 0.1,
        help: 'Louvain resolution, 1 as in PhenoGraph. Above 1 splits into more communities, below 1 into fewer (0.05 to 10).',
      },
    ],
  },
]

export const kindMeta = (k: AnalysisKind): KindMeta => {
  const m = KINDS.find((x) => x.id === k)
  if (!m) throw new Error(`unknown analysis kind ${k}`)
  return m
}

export type OptionValues = Record<string, number | string | boolean | undefined>

export function defaultOptions(kind: AnalysisKind): OptionValues {
  const out: OptionValues = {}
  for (const f of kindMeta(kind).fields) out[f.key] = f.default
  return out
}

/** Engine options: drop unset values. Nothing is clamped: `optionErrors` blocks bad values instead. */
export function cleanOptions(kind: AnalysisKind, v: OptionValues): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of kindMeta(kind).fields) {
    const x = v[f.key]
    if (x === undefined || x === '' || (typeof x === 'number' && !Number.isFinite(x))) continue
    out[f.key] = x
  }
  return out
}

const fmtInt = (x: number) => Math.floor(x).toLocaleString('en-US')

/**
 * Inline problems per option field for `n` fitted events and `d` parameters (same limits as the
 * engine, which rejects rather than clamps).
 */
export function optionErrors(
  kind: AnalysisKind,
  v: OptionValues,
  n: number,
  d: number,
): Record<string, string> {
  const e: Record<string, string> = {}
  const fields = kindMeta(kind).fields
  const num = (k: string): number | undefined => {
    const x = v[k]
    return typeof x === 'number' ? x : undefined
  }
  for (const f of fields) {
    if (f.kind !== 'number') continue
    const x = v[f.key]
    if (x === undefined || x === '') {
      if (f.default !== undefined) e[f.key] = `${f.label} is required.`
      continue
    }
    if (typeof x !== 'number' || !Number.isFinite(x)) e[f.key] = 'Enter a number.'
    else if (f.integer && !Number.isInteger(x)) e[f.key] = 'Use a whole number.'
    else if (f.min !== undefined && x < f.min) e[f.key] = f.minMsg ?? `Must be at least ${f.min}.`
    else if (f.max !== undefined && x > f.max) e[f.key] = `Must be at most ${f.max}.`
  }
  const check = (key: string, ok: (x: number) => boolean, msg: string) => {
    const x = num(key)
    if (x !== undefined && !e[key] && !ok(x)) e[key] = msg
  }
  const big = n > 0 // limits that depend on the event count need a known count
  switch (kind) {
    case 'pca':
      check('components', (x) => x <= Math.max(1, d), `At most ${d} (the number of parameters).`)
      break
    case 'tsne': {
      const hi = (n - 1) / 3
      if (big) check('perplexity', (x) => x <= hi, `At most ${fmtInt(hi)} for ${fmtInt(n)} events.`)
      break
    }
    case 'umap':
      if (big) check('n_neighbors', (x) => x <= n - 1, `At most ${fmtInt(n - 1)}.`)
      check('min_dist', (x) => x >= 0 && x <= 1, 'Must be between 0 and 1.')
      break
    case 'kmeans': {
      const hi = Math.max(2, Math.floor(n / 10))
      if (big) check('k', (x) => x <= hi, `At most ${fmtInt(hi)} (a tenth of the events).`)
      break
    }
    case 'flowsom': {
      const nodes = (num('xdim') ?? 10) * (num('ydim') ?? 10)
      check('metaclusters', (x) => x <= nodes, `At most ${nodes} (the grid has ${nodes} nodes).`)
      if (big && nodes > n) e.xdim ??= `The grid has more nodes (${nodes}) than events.`
      break
    }
    case 'phenograph':
      if (big) check('k', (x) => x <= n - 1, `At most ${fmtInt(n - 1)}.`)
      break
  }
  return e
}

/** Values that are allowed but unusual (shown under the field; Run stays enabled). */
export function optionWarnings(kind: AnalysisKind, v: OptionValues): Record<string, string> {
  const w: Record<string, string> = {}
  const r = v.resolution
  if (
    kind === 'phenograph' &&
    typeof r === 'number' &&
    Number.isFinite(r) &&
    r >= 0.05 &&
    r <= 10
  ) {
    if (r < 0.1) w.resolution = 'Very low: most events may end up in one or two clusters.'
    else if (r > 5) w.resolution = 'Very high: expect many small clusters that split populations.'
  }
  return w
}

/** `text` cut to `max` characters from the start ("…tient1_BCR-XL"): sample names differ at the end. */
export function startEllipsis(text: string, max: number): string {
  return text.length > max ? `…${text.slice(text.length - Math.max(1, max - 1))}` : text
}

/** Middle ellipsis so names that differ at the end (donor1.fcs / donor2.fcs) stay distinguishable. */
export function middleEllipsis(text: string, max: number): string {
  if (text.length <= max || max < 5) return text
  const keep = max - 1
  const tail = Math.ceil(keep / 2)
  return `${text.slice(0, keep - tail)}…${text.slice(text.length - tail)}`
}

/** `UMAP 1`, `UMAP 2`, ... skipping names that are taken. */
export function uniqueName(base: string, existing: Iterable<string>): string {
  const taken = new Set(existing)
  for (let i = 1; i < 10_000; i++) {
    const n = `${base} ${i}`
    if (!taken.has(n)) return n
  }
  return `${base} ${Date.now()}`
}

/* ------------------------------------------------------------------ timing hints */

/** Seconds per parameter value to gather the features of a run (transform, copy, scale). */
const GATHER_S = 7.5e-8
/** Seconds per event x node x parameter to label the events that were not fitted. */
const LABEL_S = 2.1e-9
/** Clusters assumed for PhenoGraph's labelling of unfitted events (its count is not known before). */
const PHENOGRAPH_CLUSTERS = 15

/**
 * Seconds to give every event a cluster after the fit: the nearest centre of each event not fitted.
 * Zero for methods that only embed (UMAP, t-SNE, PCA).
 */
export function labelSeconds(
  kind: AnalysisKind,
  total: number,
  d: number,
  options: Record<string, unknown> = {},
): number {
  const opt = (k: string, def: number) => {
    const v = options[k]
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : def
  }
  const centres =
    kind === 'flowsom'
      ? opt('xdim', 10) * opt('ydim', 10)
      : kind === 'kmeans'
        ? opt('k', 8)
        : kind === 'phenograph'
          ? PHENOGRAPH_CLUSTERS
          : 0
  return total * centres * Math.max(1, d) * LABEL_S
}

/**
 * Wall-clock range in seconds for the browser (WASM) engine, from per-method power laws fitted to
 * measured runs with ~15 parameters on a busy node: UMAP 20k 25 s, 50k 72 s, 300k 455 s; t-SNE 20k
 * 102 s; FlowSOM 200k 8.4 s; k-means (k = 8) 200k 18 s; PhenoGraph 30k 4.7 s; PCA 100k 0.4 s.
 * On top of the fit come gathering the features of all `total` events of the population (at least
 * `n`, the events fitted) and, for the clustering methods, labelling the events that were not
 * fitted (FlowSOM 2M x 30: 4.4 s + 17 s + 12 s; 5M x 40: 16 s + 21 s + 38 s).
 * While a run is going, `remainingSeconds` from live progress is more reliable.
 */
export function estimateSeconds(
  kind: AnalysisKind,
  n: number,
  d: number,
  options: Record<string, unknown> = {},
  total: number = n,
): [number, number] {
  const all = Math.max(total, n)
  const base =
    fitSeconds(kind, n, d, options) +
    all * Math.max(1, d) * GATHER_S +
    labelSeconds(kind, Math.max(0, all - n), d, options)
  const lo = Math.max(0.2, base * 0.7)
  return [lo, Math.max(lo * 1.5, base * 2.2)]
}

/** Seconds of the fit itself on `n` events (see `estimateSeconds`). */
export function fitSeconds(
  kind: AnalysisKind,
  n: number,
  d: number,
  options: Record<string, unknown> = {},
): number {
  const dd = Math.max(1, d) / 15
  const opt = (k: string, def: number) => {
    const v = options[k]
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : def
  }
  let base: number
  switch (kind) {
    case 'pca':
      base = 0.4 * (n / 100_000) * dd
      break
    case 'tsne': {
      // Affinities and the attractive forces cost ~ n * 3 * perplexity (measured at 30); the
      // repulsion per iteration does not depend on it.
      const p = opt('perplexity', 30) / 30
      const it = opt('iterations', 1000) / 1000
      base = 102 * (n / 20_000) ** 1.15 * dd ** 0.3 * (0.25 * p + 0.75 * it * (0.5 + 0.5 * p))
      break
    }
    case 'umap':
      base = 25 * (n / 20_000) ** 1.08 * dd ** 0.3 * (opt('n_neighbors', 15) / 15) ** 0.5
      break
    case 'kmeans':
      base = 18 * (n / 200_000) * dd * (opt('k', 8) / 8)
      break
    case 'flowsom':
      base =
        8.4 *
        (n / 200_000) *
        dd *
        (opt('rlen', 10) / 10) *
        ((opt('xdim', 10) * opt('ydim', 10)) / 100) ** 0.7
      break
    case 'phenograph':
      base = 4.7 * (n / 30_000) ** 1.2 * dd ** 0.5 * (opt('k', 30) / 30) ** 0.7
      break
  }
  return base
}

/**
 * Seconds left from live progress (fraction 0..1) and elapsed ms; null until there is enough signal
 * (10% done and 2 s elapsed): early rates are dominated by set-up and badly off.
 */
export function remainingSeconds(fraction: number, elapsedMs: number): number | null {
  if (!(fraction >= 0.1) || elapsedMs < 2000) return null
  return ((elapsedMs / 1000) * (1 - fraction)) / fraction
}

/** Progress at which the fit ends and the unfitted events are labelled, and where that ends. */
export const FIT_END = 0.95
export const LABEL_END = 0.98

/**
 * The summary after labelling (cluster medians and MEM over every event, then the hand-over) takes
 * about this share of the labelling time: on a 3.2M-event FlowSOM run labelling took 20 s and the
 * rest 16 s, while the engine gives that rest only the last 2% of its progress.
 */
export const TAIL_RATIO = 0.7

/**
 * Seconds left in a run that labels every event after the fit. The fit's rate says how long it still
 * takes; labelling then takes `labelRatio` times as long as the fit (`labelSeconds` / `fitSeconds`
 * of the estimate), and once it is going its own progress (`labelMs` in) gives the rest; the summary
 * after it takes `TAIL_RATIO` of the labelling time (`tailMs` in, with `labelMs` then the whole
 * labelling time). Null where there is too little to go on, and for the short summary step of a run
 * without a labelling phase.
 */
export function runRemainingSeconds(
  fraction: number,
  elapsedMs: number,
  labelRatio = 0,
  labelMs = 0,
  tailMs = 0,
): number | null {
  if (fraction >= LABEL_END) {
    if (labelRatio <= 0 || labelMs <= 0) return null
    return Math.max(1, (labelMs * TAIL_RATIO - tailMs) / 1000) + 1
  }
  if (fraction < FIT_END) {
    if (!(fraction >= 0.1) || elapsedMs < 2000) return null
    const fitTotal = elapsedMs / 1000 / (fraction / FIT_END)
    return fitTotal - elapsedMs / 1000 + fitTotal * labelRatio * (1 + TAIL_RATIO) + 1
  }
  const p = (fraction - FIT_END) / (LABEL_END - FIT_END)
  if (p >= 0.1 && labelMs >= 1500) {
    const labelTotal = labelMs / 1000 / p
    return labelTotal - labelMs / 1000 + labelTotal * TAIL_RATIO + 1
  }
  const fitMs = elapsedMs - labelMs
  const labelTotal = (fitMs / 1000) * labelRatio
  return Math.max(1, labelTotal - labelMs / 1000) + labelTotal * TAIL_RATIO + 1
}

/**
 * The share of the run done, for the progress bar: the engine's fraction gives the fit 95%, the
 * labelling of every event 3% and the summary 2%; weighted by how long each phase takes instead
 * (labelling `labelRatio` times the fit, the summary `TAIL_RATIO` of the labelling), so the bar
 * does not sit at 97-98% for most of a large run's end.
 */
export function displayFraction(fraction: number, labelRatio = 0): number {
  const f = Math.max(0, Math.min(1, fraction))
  if (!(labelRatio > 0)) return f
  const fit = 1
  const label = labelRatio
  const tail = labelRatio * TAIL_RATIO
  const total = fit + label + tail
  if (f < FIT_END) return ((f / FIT_END) * fit) / total
  if (f < LABEL_END) return (fit + ((f - FIT_END) / (LABEL_END - FIT_END)) * label) / total
  return (fit + label + ((f - LABEL_END) / (1 - LABEL_END)) * tail) / total
}

/** How long labelling every event takes relative to the fit, from the run's request (0 if none). */
export function labelRatio(step: StepDoc, events: (sampleId: string) => number): number {
  const r = step.request as unknown as Partial<StoredRequest>
  const kind = r.kind
  if (!kind) return 0
  const sizes = (r.inputs ?? []).map((i) => events(i.sample))
  const total = sizes.reduce((a, b) => a + b, 0)
  const cap = r.max_events_per_sample
  const fit = typeof cap === 'number' ? sizes.reduce((a, n) => a + Math.min(cap, n), 0) : total
  const d = r.params?.length ?? 0
  const opts = r.options ?? {}
  const f = fitSeconds(kind, fit, d, opts)
  return f > 0 ? labelSeconds(kind, Math.max(0, total - fit), d, opts) / f : 0
}

export interface Eta {
  /** Smoothed seconds left at `at` (ms). */
  s: number
  at: number
}

/**
 * Exponential smoothing of the remaining-time estimate: the previous estimate counts down with the
 * clock and moves a fraction `alpha` towards each new raw estimate, so it does not jump about.
 */
export function smoothEta(
  prev: Eta | null,
  raw: number | null,
  now: number,
  alpha = 0.2,
): Eta | null {
  if (raw === null) return null
  if (!prev) return { s: raw, at: now }
  const predicted = Math.max(0, prev.s - (now - prev.at) / 1000)
  return { s: predicted + alpha * (raw - predicted), at: now }
}

/** Percentage shown while running: never 100 before the results are in. */
export const progressPercent = (fraction: number): number =>
  Math.min(99, Math.floor(Math.max(0, fraction) * 1000) / 10)

/** `850 ms`, `12.3 s`, `2 min 5 s`, `1 h 4 min`; rounded before splitting so no `1 min 60 s`. */
export function formatDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return '-'
  if (Math.round(ms) < 1000) return `${Math.max(0, Math.round(ms))} ms`
  const tenths = Math.round(ms / 100) / 10
  if (tenths < 60) return `${tenths.toFixed(1)} s`
  const total = Math.round(ms / 1000)
  if (total < 3600) {
    const m = Math.floor(total / 60)
    return `${m} min ${total - m * 60} s`
  }
  const mins = Math.round(total / 60)
  const h = Math.floor(mins / 60)
  return `${h} h ${mins - h * 60} min`
}

const DAY = 86_400

/** Estimate range; anything beyond a day reads "> 1 day". */
export function formatRange([lo, hi]: [number, number]): string {
  const f = (s: number) =>
    s < 1
      ? '<1 s'
      : s < 90
        ? `${Math.round(s)} s`
        : s < 90 * 60
          ? `${Math.round(s / 60)} min`
          : `${Math.round(s / 3600)} h`
  if (lo > DAY) return '> 1 day'
  if (hi > DAY) return `${f(lo)} to > 1 day`
  // both ends the same once rounded ("<1 s to <1 s"): one value
  return f(lo) === f(hi) ? f(lo) : `${f(lo)} to ${f(hi)}`
}

/**
 * What a run is doing at progress `f` (0..1 as reported by the engine: fitting 0..0.95, labelling
 * the events that were not fitted 0.95..0.98, cluster summaries 0.98..0.99; the engine never reports
 * 1, which is set once the results are being written back).
 */
export function progressStage(kind: AnalysisKind | null, f: number): string {
  if (f >= 0.999) return 'Finishing…'
  const clusters = kindMeta(kind ?? 'pca').clusters
  if (f >= 0.98) return clusters ? 'Cluster medians and MEM' : 'Finishing…'
  if (f >= 0.95) return clusters ? 'Labelling all events' : 'Finishing…'
  switch (kind) {
    case 'phenograph':
      return f < 0.57 ? 'Finding neighbours' : f < 0.76 ? 'Jaccard graph' : 'Louvain communities'
    case 'tsne':
      return f < 0.1425 ? 'Affinities' : 'Iterations'
    case 'umap':
      return f < 0.19 ? 'Finding neighbours' : 'Epochs'
    case 'flowsom':
      return 'Training the map'
    case 'kmeans':
      return 'Clustering'
    default:
      return 'Computing'
  }
}

/* ------------------------------------------------------------------ form -> spec */

export interface FormState {
  kind: AnalysisKind
  name: string
  /** Document sample id -> chosen population gate id (null = all events). */
  inputs: { sampleId: string; population: string | null; params?: Dim[] | undefined }[]
  params: Dim[]
  allEvents: boolean
  /** Events per sample, or in total for kinds that cap the total (see `KindMeta.capTotal`). */
  maxEvents: number
  /** NaN when the typed value is not a number. */
  seed: number
  options: OptionValues
}

export const DEFAULT_SEED = 42
export const MAX_SEED = 4_294_967_295

/** Typed seed: empty = the default (42). */
export const parseSeed = (text: string): number =>
  text.trim() === '' ? DEFAULT_SEED : Number(text)

export function seedError(seed: number): string | undefined {
  if (!Number.isFinite(seed)) return 'Enter a whole number.'
  if (!Number.isInteger(seed)) return 'Use a whole number.'
  if (seed < 0 || seed > MAX_SEED)
    return `Use a number from 0 to ${MAX_SEED.toLocaleString('en-US')}.`
  return undefined
}

export function maxEventsError(kind: AnalysisKind, n: number): string | undefined {
  if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) return 'Enter a positive whole number.'
  if (n < 100)
    return kindMeta(kind).capTotal ? 'At least 100 events.' : 'At least 100 events per sample.'
  return undefined
}

/** Typed event count: thousands separators and spaces are allowed ("20,000"); NaN when not a number. */
export function parseEventCount(text: string): number {
  const t = text.trim().replace(/[\s,_']/g, '')
  return t === '' || !/^\d+(\.\d+)?$/.test(t) ? Number.NaN : Number(t)
}

/**
 * Engine cap per sample. A total cap is split across the samples, and what a small sample cannot
 * use goes to the others (`sizes`: events each sample holds), so the total is honoured as closely
 * as one shared cap allows; a per-sample cap is used as typed.
 */
export function perSampleCap(
  kind: AnalysisKind,
  maxEvents: number,
  nSamples: number,
  sizes?: readonly number[],
): number {
  if (!kindMeta(kind).capTotal) return Math.floor(maxEvents)
  const n = Math.max(1, nSamples)
  const total = Math.floor(maxEvents)
  if (!sizes || sizes.length !== n) return Math.max(1, Math.floor(total / n))
  // largest cap c with sum(min(c, size)) <= total
  let lo = 1
  let hi = Math.max(1, ...sizes)
  const used = (c: number) => sizes.reduce((a, z) => a + Math.min(c, z), 0)
  if (used(hi) <= total) return hi
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (used(mid) <= total) lo = mid
    else hi = mid - 1
  }
  return lo
}

/** Engine errors that are raw deserialisation messages are replaced by a plain one. */
export function engineMessage(message: string): string {
  if (
    /invalid (type|value|length)|expected (a|an|u\d|i\d|f\d)|missing field|unknown (field|variant)|at line \d+ column \d+/i.test(
      message,
    )
  )
    return 'The engine could not read these settings. Check the values and run again.'
  // a wasm trap that reached the form unmapped (an engine that is not the browser's)
  if (/^(runtime ?error: )?(unreachable|memory access out of bounds)/i.test(message.trim()))
    return OUT_OF_MEMORY_RUN
  return message
}

/**
 * Problems that block Run. `ctx.n` (events to fit) enables the size-dependent option limits;
 * `ctx.runNames` are names of existing runs; `ctx.takenNames` names of existing runs and parameters
 * the run's columns would collide with.
 */
export function validateForm(
  f: FormState,
  ctx: {
    n?: number
    takenNames?: Iterable<string>
    paramNames?: Iterable<string>
    runNames?: Iterable<string>
  } = {},
): string[] {
  const errors: string[] = []
  if (f.inputs.length === 0) errors.push('Choose at least one sample.')
  if (f.params.length === 0) errors.push('Choose at least one parameter.')
  if (f.kind !== 'pca' && f.params.length < 2) errors.push('Choose at least two parameters.')
  if (!f.name.trim()) errors.push('Give the run a name.')
  // a run's name is also the name of its cluster column: name the run clash first
  else if (ctx.runNames && new Set(ctx.runNames).has(f.name.trim()))
    errors.push(`The name “${f.name.trim()}” is already used by a run; choose another.`)
  else if (ctx.paramNames && new Set(ctx.paramNames).has(f.name.trim()))
    errors.push(
      `"${f.name.trim()}" is the name of a parameter of these samples; the run's results need a different name.`,
    )
  else if (ctx.takenNames && new Set(ctx.takenNames).has(f.name.trim()))
    errors.push(`The name "${f.name.trim()}" is already used; choose another.`)
  const capErr = f.allEvents ? undefined : maxEventsError(f.kind, f.maxEvents)
  if (capErr)
    errors.push(`${kindMeta(f.kind).capTotal ? 'Events in total' : 'Events per sample'}: ${capErr}`)
  const sErr = seedError(f.seed)
  if (sErr) errors.push(`Seed: ${sErr}`)
  const opt = optionErrors(f.kind, f.options, ctx.n ?? 0, f.params.length)
  for (const field of kindMeta(f.kind).fields)
    if (opt[field.key]) errors.push(`${field.label}: ${opt[field.key]}`)
  return errors
}

/** One line saying why Run is disabled (the first problem, in the form's own words). */
export function runHint(f: FormState, problems: string[]): string {
  if (problems.length === 0) return ''
  if (f.inputs.length > 0 && f.params.length === 0) return 'Tick at least one marker.'
  if (f.inputs.length > 0 && f.kind !== 'pca' && f.params.length < 2)
    return 'Tick at least two markers.'
  return problems[0] ?? ''
}

export function buildSpec(f: FormState, sizes?: readonly number[]): AnalysisSpec {
  return {
    kind: f.kind,
    name: f.name.trim(),
    inputs: f.inputs,
    params: f.params,
    maxEventsPerSample: f.allEvents
      ? null
      : perSampleCap(f.kind, f.maxEvents, f.inputs.length, sizes),
    seed: f.seed,
    options: cleanOptions(f.kind, f.options),
  }
}

interface StoredRequest {
  kind: AnalysisKind
  name: string
  params: Dim[]
  max_events_per_sample: number | null
  seed: number
  options: Record<string, unknown>
  inputs: { sample: string; population: string | null; params?: Dim[] }[]
}

export function specFromStep(step: StepDoc): AnalysisSpec {
  const r = step.request as unknown as StoredRequest
  return {
    kind: r.kind,
    name: step.name,
    inputs: (r.inputs ?? []).map((i) => ({
      sampleId: i.sample,
      population: i.population,
      ...(i.params ? { params: i.params } : {}),
    })),
    params: r.params ?? [],
    maxEventsPerSample: r.max_events_per_sample ?? null,
    seed: r.seed ?? DEFAULT_SEED,
    options: r.options ?? {},
  }
}

export const stepKind = (step: StepDoc): AnalysisKind | null =>
  (step.request as { kind?: AnalysisKind }).kind ?? null

/* ------------------------------------------------------------------ transforms for features */

export const transformLabel = (t: TransformSpec): string => {
  switch (t.type) {
    case 'asinh':
      return `asinh(x/${t.cofactor})`
    case 'logicle':
      return 'logicle'
    case 'biex':
      return 'biexponential'
    case 'log':
      return 'log'
    case 'linear':
      return 'linear'
  }
}

/**
 * Default scale of an analysis feature, independent of the display transform: asinh with the
 * cytometry cofactors (150 fluorescence, 5 mass) for markers, linear for scatter and the rest.
 */
export function analysisTransform(p: Pick<ParamInfo, 'kind'>): TransformSpec {
  if (p.kind === 'mass') return { type: 'asinh', cofactor: 5 }
  if (p.kind === 'fluor') return { type: 'asinh', cofactor: 150 }
  return { type: 'linear' }
}

export type FeatureTransformType = 'workspace' | 'asinh' | 'logicle' | 'linear'

export function featureTransformType(
  t: TransformSpec,
  workspace: TransformSpec,
): FeatureTransformType {
  if (JSON.stringify(t) === JSON.stringify(workspace)) return 'workspace'
  if (t.type === 'asinh') return 'asinh'
  if (t.type === 'logicle') return 'logicle'
  return 'linear'
}

export function transformOfType(
  type: FeatureTransformType,
  workspace: TransformSpec,
  p: Pick<ParamInfo, 'range'>,
  cofactor = 5,
): TransformSpec {
  switch (type) {
    case 'workspace':
      return workspace
    case 'asinh':
      return { type: 'asinh', cofactor }
    case 'logicle':
      return { type: 'logicle', t: p.range > 0 ? p.range : 262144, w: 0.5, m: 4.5, a: 0 }
    case 'linear':
      return { type: 'linear' }
  }
}

/* ------------------------------------------------------------------ populations */

export interface PopulationOption {
  id: string | null
  label: string
}

export function populationOptions(group: GroupDoc | undefined): PopulationOption[] {
  const out: PopulationOption[] = [{ id: null, label: 'All events' }]
  if (!group) return out
  for (const id of group.gateOrder) {
    const g = group.gates[id]
    if (g) out.push({ id, label: populationPath(group.gates, id) })
  }
  return out
}

type SampleGroups = Pick<WorkspaceDoc, 'groups' | 'groupOrder' | 'samples' | 'sampleOrder'>

/**
 * Samples a new run starts with: those of the current group and of every other group with the same
 * panel (same parameter names), in group order; groups of compensation controls and empty groups
 * stay out. When the current group is unusable: the first group that is neither (with its panel
 * mates), else every sample outside control groups.
 */
export function defaultRunSamples(doc: SampleGroups, groupId: string | null | undefined): string[] {
  const of = (g: string) => doc.sampleOrder.filter((id) => doc.samples[id]?.groupId === g)
  const usable = (g: string | null | undefined): g is string =>
    !!g && !!doc.groups[g] && !doc.groups[g]?.controls && of(g).length > 0
  const panel = (g: string) =>
    JSON.stringify(
      of(g)
        .flatMap((id) => (doc.samples[id]?.params ?? []).map((p) => p.name))
        .filter((n, i, all) => all.indexOf(n) === i)
        .sort(),
    )
  const withMates = (g: string) => {
    const key = panel(g)
    return doc.groupOrder.filter((x) => usable(x) && panel(x) === key).flatMap(of)
  }
  if (usable(groupId)) return withMates(groupId)
  const first = doc.groupOrder.find(usable)
  if (first) return withMates(first)
  return doc.sampleOrder.filter((id) => !doc.groups[doc.samples[id]?.groupId ?? '']?.controls)
}

export interface SharedPopulation {
  /** `JSON.stringify(path)`; '' for all events. */
  key: string
  path: string[]
  label: string
  /** Names of the samples' groups without a population at this path. */
  missing: string[]
}

/** Populations of the given samples' groups, matched by name path across the groups. */
export function sharedPopulations(doc: SampleGroups, sampleIds: string[]): SharedPopulation[] {
  const groups = [...new Set(sampleIds.map((id) => doc.samples[id]?.groupId ?? ''))].flatMap((g) =>
    doc.groups[g] ? [doc.groups[g] as GroupDoc] : [],
  )
  const out: SharedPopulation[] = [{ key: '', path: [], label: 'All events', missing: [] }]
  const seen = new Set([''])
  for (const g of groups)
    for (const id of g.gateOrder) {
      const path = gatePath(g.gates, id)
      const key = JSON.stringify(path)
      if (!path.length || seen.has(key)) continue
      seen.add(key)
      const missing = groups
        .filter((o) => !findByPath(o.gates, path, o.gateOrder))
        .map((o) => o.name)
      out.push({ key, path, label: pathText(path), missing })
    }
  return out
}

/** The gate at `path` in a sample's group: null for all events, undefined when it has none. */
export function populationAt(
  doc: Pick<WorkspaceDoc, 'groups' | 'samples'>,
  sampleId: string,
  path: readonly string[],
): string | null | undefined {
  if (!path.length) return null
  const g = doc.groups[doc.samples[sampleId]?.groupId ?? '']
  return (g && findByPath(g.gates, path, g.gateOrder)) ?? undefined
}

/* ------------------------------------------------------------------ colours */

/** Okabe-Ito first (colour-blind safe), then a Glasbey-style extension for many clusters. */
export const CATEGORICAL = [
  '#E69F00',
  '#56B4E9',
  '#009E73',
  '#F0E442',
  '#0072B2',
  '#D55E00',
  '#CC79A7',
  '#7F7F7F',
  '#B2DF8A',
  '#6A3D9A',
  '#FB9A99',
  '#1F78B4',
  '#A6761D',
  '#66A61E',
  '#E7298A',
  '#17BECF',
  '#8C564B',
  '#BCBD22',
  '#FF7F0E',
  '#9467BD',
  '#2CA02C',
  '#E377C2',
  '#393B79',
  '#AD494A',
] as const

export const categoricalColor = (i: number): string =>
  CATEGORICAL[((i % CATEGORICAL.length) + CATEGORICAL.length) % CATEGORICAL.length] ?? '#7F7F7F'

/** ColorBrewer RdBu (11 classes), reversed so positive = red. */
const RDBU: [number, number, number][] = [
  [5, 48, 97],
  [33, 102, 172],
  [67, 147, 195],
  [146, 197, 222],
  [209, 229, 240],
  [247, 247, 247],
  [253, 219, 199],
  [244, 165, 130],
  [214, 96, 77],
  [178, 24, 43],
  [103, 0, 31],
]

/** Diverging colour for `t` in [-1, 1] (blue negative, red positive). */
export function rdbu(t: number): string {
  const x = Math.min(1, Math.max(-1, Number.isFinite(t) ? t : 0))
  const pos = ((x + 1) / 2) * (RDBU.length - 1)
  const i = Math.min(RDBU.length - 2, Math.floor(pos))
  const f = pos - i
  const a = RDBU[i] as [number, number, number]
  const b = RDBU[i + 1] as [number, number, number]
  const c = (k: 0 | 1 | 2) => Math.round(a[k] + (b[k] - a[k]) * f)
  return `rgb(${c(0)},${c(1)},${c(2)})`
}

/* ------------------------------------------------------------------ heatmap maths */

export type HeatMode = 'zscore' | 'minmax' | 'mem'

/** Column-wise (per marker) z-score of a rows x cols row-major matrix; constant columns become 0. */
export function zscoreColumns(m: ArrayLike<number>, rows: number, cols: number): number[] {
  const out = new Array<number>(rows * cols).fill(0)
  for (let j = 0; j < cols; j++) {
    let mean = 0
    for (let i = 0; i < rows; i++) mean += m[i * cols + j] ?? 0
    mean /= rows || 1
    let v = 0
    for (let i = 0; i < rows; i++) v += ((m[i * cols + j] ?? 0) - mean) ** 2
    const sd = Math.sqrt(v / Math.max(1, rows - 1))
    for (let i = 0; i < rows; i++)
      out[i * cols + j] = sd > 1e-12 ? ((m[i * cols + j] ?? 0) - mean) / sd : 0
  }
  return out
}

/** Column-wise min-max scaling to [0, 1]. */
export function minmaxColumns(m: ArrayLike<number>, rows: number, cols: number): number[] {
  const out = new Array<number>(rows * cols).fill(0)
  for (let j = 0; j < cols; j++) {
    let lo = Infinity
    let hi = -Infinity
    for (let i = 0; i < rows; i++) {
      const v = m[i * cols + j] ?? 0
      lo = Math.min(lo, v)
      hi = Math.max(hi, v)
    }
    const span = hi - lo
    for (let i = 0; i < rows; i++)
      out[i * cols + j] = span > 1e-12 ? ((m[i * cols + j] ?? 0) - lo) / span : 0
  }
  return out
}

/** Colour position in [-1, 1] for a display value under each mode. */
export function heatValueToT(v: number, mode: HeatMode): number {
  switch (mode) {
    case 'zscore':
      return Math.max(-1, Math.min(1, v / 2.5))
    case 'minmax':
      return v * 2 - 1
    case 'mem':
      return Math.max(-1, Math.min(1, v / 10))
  }
}

export function heatMatrix(
  medians: ArrayLike<number>,
  mem: ArrayLike<number>,
  rows: number,
  cols: number,
  mode: HeatMode,
): number[] {
  if (mode === 'mem') return Array.from({ length: rows * cols }, (_, i) => mem[i] ?? 0)
  return mode === 'zscore' ? zscoreColumns(medians, rows, cols) : minmaxColumns(medians, rows, cols)
}

/** Short marker name for labels: the stain of `Channel · Stain`, else the label itself. */
export const shortMarker = (label: string): string => {
  const i = label.lastIndexOf(' · ')
  return i >= 0 ? label.slice(i + 3) : label
}

/**
 * MEM label of one cluster as cytoMEM writes it (`create_labels`): MEM rounded to integers, markers
 * with |MEM| at or above `threshold` (1 by default), enriched ones highest first, then depleted ones
 * most negative first: `▲ CD3+10 CD8+8 ▼ CD4-7` (`None` for an empty side).
 */
export function memLabel(row: ArrayLike<number>, markers: string[], threshold = 1): string {
  const vals = markers.map((m, j) => ({ m: shortMarker(m), v: Math.round(row[j] ?? 0) }))
  const pos = vals.filter((x) => x.v >= threshold && x.v > 0).sort((a, b) => b.v - a.v)
  const neg = vals.filter((x) => x.v <= -threshold && x.v < 0).sort((a, b) => a.v - b.v)
  const side = (xs: typeof vals) =>
    xs.length ? xs.map((x) => `${x.m}${x.v > 0 ? '+' : ''}${x.v}`).join(' ') : 'None'
  return `▲ ${side(pos)} ▼ ${side(neg)}`
}

/** Text for a heatmap cell value: MEM as a signed integer, others to one decimal. */
export const cellText = (v: number, mode: HeatMode): string =>
  mode === 'mem'
    ? `${Math.round(v) > 0 ? '+' : ''}${Math.round(v)}`
    : mode === 'minmax'
      ? v.toFixed(2).replace(/^0\./, '.')
      : v.toFixed(1)

/* ------------------------------------------------------------------ hierarchical clustering */

export interface Merge {
  /** Child node ids: leaves are 0..n-1, merges are n, n+1, ... in creation order. */
  a: number
  b: number
  height: number
}

export interface Hac {
  order: number[]
  merges: Merge[]
}

/** Average-linkage agglomerative clustering of the rows of a row-major matrix (Euclidean distance). */
export function hac(m: ArrayLike<number>, rows: number, cols: number): Hac {
  if (rows <= 1) return { order: rows === 1 ? [0] : [], merges: [] }
  const dist: number[][] = Array.from({ length: rows }, () => new Array<number>(rows).fill(0))
  for (let i = 0; i < rows; i++) {
    for (let j = i + 1; j < rows; j++) {
      let s = 0
      for (let c = 0; c < cols; c++) s += ((m[i * cols + c] ?? 0) - (m[j * cols + c] ?? 0)) ** 2
      const d = Math.sqrt(s)
      ;(dist[i] as number[])[j] = d
      ;(dist[j] as number[])[i] = d
    }
  }
  const ids: number[] = Array.from({ length: rows }, (_, i) => i)
  const size: number[] = new Array<number>(rows).fill(1)
  const active: boolean[] = new Array<boolean>(rows).fill(true)
  const merges: Merge[] = []
  const members = new Map<number, number[]>()
  for (let i = 0; i < rows; i++) members.set(i, [i])
  for (let step = 0; step < rows - 1; step++) {
    let bi = -1
    let bj = -1
    let best = Infinity
    for (let i = 0; i < rows; i++) {
      if (!active[i]) continue
      for (let j = i + 1; j < rows; j++) {
        if (!active[j]) continue
        const d = (dist[i] as number[])[j] as number
        if (d < best) {
          best = d
          bi = i
          bj = j
        }
      }
    }
    const idA = ids[bi] as number
    const idB = ids[bj] as number
    const newId = rows + step
    merges.push({ a: idA, b: idB, height: best })
    // Lance-Williams update for average linkage, merged cluster lives in slot bi.
    const sa = size[bi] as number
    const sb = size[bj] as number
    for (let k = 0; k < rows; k++) {
      if (!active[k] || k === bi || k === bj) continue
      const dk =
        (sa * ((dist[bi] as number[])[k] as number) + sb * ((dist[bj] as number[])[k] as number)) /
        (sa + sb)
      ;(dist[bi] as number[])[k] = dk
      ;(dist[k] as number[])[bi] = dk
    }
    active[bj] = false
    size[bi] = sa + sb
    ids[bi] = newId
    members.set(newId, [...(members.get(idA) ?? []), ...(members.get(idB) ?? [])])
  }
  const root = rows + rows - 2
  return { order: members.get(root) ?? [], merges }
}

export interface DendroSegment {
  x1: number
  y1: number
  x2: number
  y2: number
}

/**
 * Elbow segments for a dendrogram: leaf positions follow `order` (0..n-1), x is height / max height
 * in [0, 1] (0 = leaves). Draw rows with the root on the left or the top by swapping axes.
 */
export function dendrogramSegments(h: Hac): DendroSegment[] {
  const n = h.order.length
  if (n < 2) return []
  const pos = new Map<number, number>()
  for (let i = 0; i < h.order.length; i++) pos.set(h.order[i] as number, i)
  const maxH = Math.max(...h.merges.map((m) => m.height), 1e-12)
  const hx = new Map<number, number>()
  const segs: DendroSegment[] = []
  h.merges.forEach((m, i) => {
    const id = n + i
    const ya = pos.get(m.a) ?? 0
    const yb = pos.get(m.b) ?? 0
    const xa = hx.get(m.a) ?? 0
    const xb = hx.get(m.b) ?? 0
    const x = m.height / maxH
    segs.push({ x1: xa, y1: ya, x2: x, y2: ya })
    segs.push({ x1: xb, y1: yb, x2: x, y2: yb })
    segs.push({ x1: x, y1: ya, x2: x, y2: yb })
    pos.set(id, (ya + yb) / 2)
    hx.set(id, x)
  })
  return segs
}

/* ------------------------------------------------------------------ results helpers */

export interface RunColumns {
  /** Embedding axes, when the run is a dimensionality reduction. */
  embedding: [string, string] | null
  /** Cluster id column (1-based), when the run clusters. */
  cluster: string | null
  /** Extra per-event columns, e.g. FlowSOM node. */
  others: string[]
}

export function runColumns(name: string, kind: AnalysisKind, result: AnalysisResult): RunColumns {
  const names = [...new Set(result.columns.map((c) => c.name))]
  const meta = kindMeta(kind)
  const embedding: [string, string] | null =
    meta.embedding && names.length >= 2 ? [names[0] as string, names[1] as string] : null
  const cluster = meta.clusters && names.includes(name) ? name : null
  return {
    embedding,
    cluster,
    others: names.filter((n) => n !== cluster && !embedding?.includes(n)),
  }
}

export interface ClusterSummaryView {
  n: number
  d: number
  counts: number[]
  medians: number[]
  mem: number[]
}

export function clusterSummary(result: AnalysisResult | undefined): ClusterSummaryView | null {
  const c = result?.clusters
  if (!c || c.n < 1) return null
  return { n: c.n, d: c.d, counts: c.counts, medians: c.medians, mem: c.mem }
}

/* ------------------------------------------------------------------ cluster gates */

export interface ClusterGateOptions {
  column: string
  runName: string
  n: number
  parent: string | null
  /** Gates already in the group: a gate of this run's column for the same cluster under `parent` is reused. */
  existing: GateDoc[]
  makeId: () => string
  /** Only these cluster ids (1-based); default all. */
  only?: number[]
  /** Word used in names: `Cluster` (default) or `Metacluster`. */
  unit?: string
  /** Run the gates belong to; existing gates bound to another run are never reused. */
  stepId?: string
  /** Cluster ids to leave out (e.g. near-empty metaclusters). */
  skip?: number[]
  /** Phenotype per cluster (index = id - 1, see `clusterPhenotypes`); empty: the plain `Cluster N`. */
  phenotypes?: string[]
}

export interface ClusterGatePlan {
  /** New gates to add. */
  add: GateDoc[]
  /** Existing gates (same id) whose name, colour or shape differ from the wanted ones. */
  update: GateDoc[]
  /** Every gate id for the requested clusters, existing or new, in cluster order. */
  ids: string[]
}

const clusterIdOf = (g: GateDoc, column: string): number | null =>
  g.dims.length === 1 &&
  g.dims[0]?.param === column &&
  g.shape.kind === 'range' &&
  g.shape.x[0] !== null &&
  g.shape.x[1] !== null
    ? (g.shape.x[0] + g.shape.x[1]) / 2
    : null

/**
 * Marker phenotype of every cluster from its median profile: markers whose cluster median is at
 * least `z` standard deviations above (+) or below (-) the event-weighted mean over all clusters,
 * the `pos` highest and `neg` lowest, as `CD4+ CD25+ CD127-`. Empty when no marker stands out.
 */
export function clusterPhenotypes(
  s: Pick<ClusterSummaryView, 'n' | 'd' | 'counts' | 'medians'>,
  markers: string[],
  o: { z?: number; pos?: number; neg?: number } = {},
): string[] {
  const { z = 1, pos = 3, neg = 2 } = o
  const { n, d } = s
  const w = Array.from({ length: n }, (_, i) => Math.max(0, s.counts[i] ?? 0))
  const total = w.reduce((a, b) => a + b, 0)
  if (total <= 0 || d !== markers.length) return Array.from({ length: n }, () => '')
  const mean: number[] = []
  const sd: number[] = []
  for (let j = 0; j < d; j++) {
    let m = 0
    for (let i = 0; i < n; i++) m += (w[i] as number) * (s.medians[i * d + j] ?? 0)
    m /= total
    let v = 0
    for (let i = 0; i < n; i++) v += (w[i] as number) * ((s.medians[i * d + j] ?? 0) - m) ** 2
    mean.push(m)
    sd.push(Math.sqrt(v / total))
  }
  return Array.from({ length: n }, (_, i) => {
    if ((w[i] as number) <= 0) return ''
    const score = markers.map((name, j) => ({
      name,
      z:
        (sd[j] as number) > 1e-12
          ? ((s.medians[i * d + j] ?? 0) - (mean[j] as number)) / (sd[j] as number)
          : 0,
    }))
    const up = score
      .filter((x) => x.z >= z)
      .sort((a, b) => b.z - a.z)
      .slice(0, pos)
    const down = score
      .filter((x) => x.z <= -z)
      .sort((a, b) => a.z - b.z)
      .slice(0, neg)
    return [...up.map((x) => `${x.name}+`), ...down.map((x) => `${x.name}-`)].join(' ')
  })
}

/**
 * One range gate per cluster on the cluster column ([id - 0.5, id + 0.5]) named by phenotype
 * (`C3 CD4+ CD25+ CD127-`) or, when no marker stands out, `Cluster N`; names are unique in the
 * tree (a clash gets the run name in front). Idempotent: clusters that already have a gate under
 * `parent` are updated.
 */
export function clusterGates(o: ClusterGateOptions): ClusterGatePlan {
  const unit = o.unit ?? 'Cluster'
  const sameParent = o.existing.filter((g) => g.parent === o.parent)
  const siblings = sameParent.filter(
    (g) => o.stepId === undefined || g.stepId === undefined || g.stepId === o.stepId,
  )
  const byId = new Map<number, GateDoc>()
  for (const g of siblings) {
    const c = clusterIdOf(g, o.column)
    if (c !== null && Number.isInteger(c) && !byId.has(c)) byId.set(c, g)
  }
  const reused = new Set(byId.values())
  const taken = new Set(o.existing.filter((g) => !reused.has(g)).map((g) => g.name))
  const skip = new Set(o.skip ?? [])
  const ids = (o.only ?? Array.from({ length: o.n }, (_, i) => i + 1)).filter((i) => !skip.has(i))
  const plan: ClusterGatePlan = { add: [], update: [], ids: [] }
  for (const id of ids) {
    const ph = o.phenotypes?.[id - 1]
    const plain = ph ? `${unit === 'Metacluster' ? 'MC' : 'C'}${id} ${ph}` : `${unit} ${id}`
    const base = taken.has(plain) ? `${o.runName} · ${plain}` : plain
    let name = base
    for (let k = 2; taken.has(name); k++) name = `${base} (${k})`
    taken.add(name)
    const prev = byId.get(id)
    const want: GateDoc = {
      id: prev?.id ?? o.makeId(),
      name,
      parent: o.parent,
      dims: [{ param: o.column, transform: { type: 'linear' } }],
      shape: { kind: 'range', x: [id - 0.5, id + 0.5] },
      color: categoricalColor(id - 1),
      ...(o.stepId ? { stepId: o.stepId } : {}),
    }
    plan.ids.push(want.id)
    if (!prev) plan.add.push(want)
    else if (
      prev.name !== want.name ||
      prev.color !== want.color ||
      JSON.stringify(prev.shape) !== JSON.stringify(want.shape)
    )
      plan.update.push(want)
  }
  return plan
}

/**
 * Add a merge of cluster ids to a run's merge groups: groups that share an id with the new one are
 * joined, so every id is in at most one group. Groups are sorted, ids 1-based.
 */
export function addMerge(groups: number[][], ids: number[]): number[][] {
  let merged = new Set(ids)
  const rest: number[][] = []
  for (const g of groups) {
    if (g.some((i) => merged.has(i))) merged = new Set([...merged, ...g])
    else rest.push(g)
  }
  const out = [...rest, [...merged].sort((a, b) => a - b)].filter((g) => g.length > 1)
  return out.sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0))
}

/**
 * The names given to a run's cluster gates, by cluster id: the most common name across groups.
 * Only gates bound to the run (`stepId`) on its cluster column count. Default names ("Cluster 3",
 * "Metacluster 3") are left out: an id already says that.
 */
export function clusterNames(
  groups: Record<string, GroupDoc>,
  stepId: string,
  column: string,
): Map<number, string> {
  const votes = new Map<number, Map<string, number>>()
  for (const g of Object.values(groups))
    for (const x of Object.values(g.gates)) {
      if (x.stepId !== stepId || x.dims[0]?.param !== column || x.shape.kind !== 'range') continue
      const [lo, hi] = x.shape.x
      if (lo === null || hi === null) continue
      const c = Math.round((lo + hi) / 2)
      const m = votes.get(c) ?? new Map<string, number>()
      m.set(x.name, (m.get(x.name) ?? 0) + 1)
      votes.set(c, m)
    }
  const out = new Map<number, string>()
  for (const [c, m] of votes) {
    const name = [...m].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''
    if (name && !/^(meta)?cluster \d+$/i.test(name)) out.set(c, name)
  }
  return out
}

/** `text` cut to `max` characters with an ellipsis. */
export const clip = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text

/**
 * Pairs of clusters (1-based ids) whose median phenotypes are much closer to each other than
 * clusters typically are (distance below `ratio` of the median pairwise distance): often one
 * population split in two. Empty clusters are ignored.
 */
export function similarPairs(
  medians: ArrayLike<number>,
  n: number,
  d: number,
  counts: number[],
  ratio = 0.25,
): [number, number][] {
  const live = Array.from({ length: n }, (_, i) => i).filter((i) => (counts[i] ?? 0) > 0)
  const dist: { a: number; b: number; v: number }[] = []
  for (let x = 0; x < live.length; x++)
    for (let y = x + 1; y < live.length; y++) {
      const a = live[x] as number
      const b = live[y] as number
      let s = 0
      for (let j = 0; j < d; j++) {
        const u = (medians[a * d + j] ?? 0) - (medians[b * d + j] ?? 0)
        s += u * u
      }
      dist.push({ a, b, v: Math.sqrt(s) })
    }
  if (dist.length < 3) return []
  const sorted = dist.map((p) => p.v).sort((p, q) => p - q)
  const mid = sorted[Math.floor(sorted.length / 2)] ?? 0
  return dist
    .filter((p) => p.v < ratio * mid)
    .sort((p, q) => p.v - q.v)
    .map((p) => [p.a + 1, p.b + 1])
}

/** Clusters (1-based ids) holding less than `frac` of all events (0.1% by default). */
export function tinyClusters(counts: number[], frac = 0.001): number[] {
  const total = counts.reduce((a, b) => a + b, 0)
  if (total <= 0) return []
  return counts.flatMap((c, i) => (c / total < frac ? [i + 1] : []))
}

/** Ramer-Douglas-Peucker simplification of a freehand lasso path (pixel or data units). */
export function simplifyPath(pts: [number, number][], tol: number): [number, number][] {
  if (pts.length <= 3) return pts.slice()
  const keep = new Array<boolean>(pts.length).fill(false)
  keep[0] = true
  keep[pts.length - 1] = true
  const stack: [number, number][] = [[0, pts.length - 1]]
  while (stack.length) {
    const [s, e] = stack.pop() as [number, number]
    const a = pts[s] as [number, number]
    const b = pts[e] as [number, number]
    let maxD = 0
    let idx = -1
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const len = Math.hypot(dx, dy) || 1e-12
    for (let i = s + 1; i < e; i++) {
      const p = pts[i] as [number, number]
      const d = Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / len
      if (d > maxD) {
        maxD = d
        idx = i
      }
    }
    if (idx >= 0 && maxD > tol) {
      keep[idx] = true
      stack.push([s, idx], [idx, e])
    }
  }
  return pts.filter((_, i) => keep[i])
}

/** Per-sample frequencies (rows sum to 1) from per-sample cluster counts. */
export function frequencies(counts: number[][]): number[][] {
  return counts.map((row) => {
    const total = row.reduce((a, b) => a + b, 0)
    return row.map((c) => (total > 0 ? c / total : 0))
  })
}

/** Rounded "nice" ticks for a linear axis. */
export function niceTicks(lo: number, hi: number, target = 6): number[] {
  if (!(hi > lo)) return [lo]
  const raw = (hi - lo) / target
  const mag = 10 ** Math.floor(Math.log10(raw))
  const norm = raw / mag
  const step = (norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10) * mag
  const out: number[] = []
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) {
    out.push(Math.abs(v) < step * 1e-9 ? 0 : Number(v.toPrecision(12)))
  }
  return out
}

export function quantile(sorted: ArrayLike<number>, q: number): number {
  if (sorted.length === 0) return 0
  const pos = q * (sorted.length - 1)
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  const a = sorted[lo] ?? 0
  const b = sorted[hi] ?? 0
  return a + (b - a) * (pos - lo)
}

/* ------------------------------------------------------------------ merging table */

export interface MergingRow {
  cluster: number
  population: string
}

const unquote = (s: string) =>
  s
    .trim()
    .replace(/^"(.*)"$/s, '$1')
    .replace(/""/g, '"')
    .trim()

/**
 * A merging table as CATALYST's `mergeClusters` takes it: one line per (meta)cluster id with the
 * population it belongs to (`original_cluster,new_cluster`; comma, semicolon or tab separated, a
 * header line optional). Clusters given the same population are merged.
 */
export function parseMergingTable(text: string): { rows: MergingRow[] } | { error: string } {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length === 0) return { error: 'The table is empty.' }
  const first = lines[0] as string
  const sep = first.includes('\t') ? '\t' : first.includes(';') ? ';' : ','
  const cells = lines.map((l) => l.split(sep).map(unquote))
  const isId = (s: string | undefined) => !!s && /^\d+$/.test(s)
  let col = 1
  let start = 0
  if (!isId(cells[0]?.[0])) {
    // a header: the population column is the one named so, else the second
    const head = (cells[0] ?? []).map((h) => h.toLowerCase())
    const named = head.findIndex((h, i) => i > 0 && /new|population|label|name|merge/.test(h))
    if (named > 0) col = named
    start = 1
  }
  const rows: MergingRow[] = []
  for (let i = start; i < cells.length; i++) {
    const r = cells[i] ?? []
    if (!isId(r[0]))
      return { error: `Line ${i + 1}: "${r[0] ?? ''}" is not a cluster id (whole number).` }
    const population = r[col] ?? ''
    if (!population) return { error: `Line ${i + 1}: cluster ${r[0]} has no population.` }
    rows.push({ cluster: Number(r[0]), population })
  }
  if (rows.length === 0) return { error: 'The table has a header but no clusters.' }
  return { rows }
}

/**
 * What a merging table does to a run with `n` clusters already merged as `merges`: the new merge
 * groups (by the lowest id of each, as a merge keeps) and the population name of each cluster that
 * is left. Ids of clusters merged earlier count as the cluster they went into.
 */
export function planMergingTable(
  rows: MergingRow[],
  n: number,
  merges: number[][],
): { merges: number[][]; added: number[][]; names: Map<number, string> } | { error: string } {
  const leadOf = (c: number) => merges.find((g) => g.includes(c))?.[0] ?? c
  const seen = new Map<number, string>()
  for (const r of rows) {
    if (r.cluster < 1 || r.cluster > n)
      return { error: `There is no cluster ${r.cluster}: this run has 1 to ${n}.` }
    const before = seen.get(r.cluster)
    if (before !== undefined && before !== r.population)
      return {
        error: `Cluster ${r.cluster} is given two populations ("${before}", "${r.population}").`,
      }
    seen.set(r.cluster, r.population)
  }
  const byName = new Map<string, Set<number>>()
  for (const [c, name] of seen) byName.set(name, (byName.get(name) ?? new Set()).add(leadOf(c)))
  const added = [...byName.values()]
    .map((s) => [...s].sort((a, b) => a - b))
    .filter((g) => g.length > 1)
  const next = added.reduce(addMerge, merges)
  const names = new Map<number, string>()
  const finalLead = (c: number) => next.find((g) => g.includes(c))?.[0] ?? c
  for (const [name, leads] of byName) names.set(finalLead([...leads][0] as number), name)
  return { merges: next, added, names }
}

/**
 * The run's current merging table, one line per original cluster id: the population name of the
 * cluster it is in now (else its id with the unit's prefix, "MC3").
 */
export function mergingTableCsv(
  n: number,
  merges: number[][],
  names: ReadonlyMap<number, string> | undefined,
  prefix: string,
): string {
  const leadOf = (c: number) => merges.find((g) => g.includes(c))?.[0] ?? c
  const cell = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
  const lines = ['original_cluster,new_cluster']
  for (let c = 1; c <= n; c++) {
    const lead = leadOf(c)
    lines.push(`${c},${cell(names?.get(lead) ?? `${prefix}${lead}`)}`)
  }
  return `${lines.join('\n')}\n`
}

type ParamLike = Pick<ParamInfo, 'name' | 'kind'> & { stain?: string | null | undefined }

/**
 * Why a fluorescence or mass channel is not a marker, or null for a marker: barcodes (BC1..BCn,
 * Pd102-Pd110, a stain naming a barcode), DNA (DNA1/2, Ir191/193) or another technical channel
 * (event length, beads, Gaussian parameters, cisplatin). "Markers only" leaves these out: with the
 * barcodes in, a UMAP separates the files, not the cells.
 */
export function nonMarkerReason(p: ParamLike): 'barcodes' | 'DNA' | 'technical' | null {
  const labels = [p.name, p.stain ?? ''].map((t) => t.trim()).filter(Boolean)
  // "102Pd_BC1", "Pd102Di": the label after the mass and metal too
  const bare = labels.flatMap((t) => [t, t.replace(/^\d+[A-Za-z]{1,2}_?/, '')])
  if (bare.some((t) => /^bc\d+$|barcode|^pd1(0[2-9]|10)(di)?$/i.test(t))) return 'barcodes'
  if (bare.some((t) => /^(dna|ir19[13])/i.test(t))) return 'DNA'
  return isTechnical(p) ? 'technical' : null
}

/** "Markers only": fluorescence and mass channels that are markers (scatter and time are off). */
export const isMarkerParam = (p: ParamLike): boolean =>
  (p.kind === 'fluor' || p.kind === 'mass') && nonMarkerReason(p) === null

/** "BC1, BC2 (barcodes); DNA1, DNA2 (DNA)": the channels "Markers only" left out, by reason. */
export function leftOutText(params: ParamLike[]): string {
  const by = new Map<string, string[]>()
  for (const p of params) {
    if (p.kind !== 'fluor' && p.kind !== 'mass') continue
    const why = nonMarkerReason(p)
    if (why) by.set(why, [...(by.get(why) ?? []), p.stain?.trim() || p.name])
  }
  return [...by].map(([why, names]) => `${names.join(', ')} (${why})`).join('; ')
}
