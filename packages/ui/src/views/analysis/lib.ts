import type { AnalysisKind, AnalysisResult } from '@flowstate/engine'
import type { Dim, ParamInfo, TransformSpec } from '@flowstate/schemas'
import type { GateDoc, GroupDoc, StepDoc } from '@flowstate/state'
import { populationPath } from '@flowstate/state'
import type { AnalysisSpec } from '../../runtime/steps'

/* ------------------------------------------------------------------ analysis kinds */

export type FieldKind = 'number' | 'select' | 'bool'
export interface OptionField {
  key: string
  label: string
  kind: FieldKind
  /** `undefined` default = engine decides ("auto"). */
  default?: number | string | boolean
  min?: number
  max?: number
  step?: number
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
  defaultMax: number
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
        label: 'Components',
        kind: 'number',
        default: 2,
        min: 2,
        max: 10,
        step: 1,
        help: 'Number of principal components written as columns (PCA_1, PCA_2, ...).',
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
    fields: [
      {
        key: 'perplexity',
        label: 'Perplexity',
        kind: 'number',
        default: 30,
        min: 2,
        max: 200,
        step: 1,
        help: 'Effective neighbourhood size. 30 suits most data.',
      },
      {
        key: 'iterations',
        label: 'Iterations',
        kind: 'number',
        default: 1000,
        min: 100,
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
    fields: [
      {
        key: 'n_neighbors',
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
        label: 'Clusters (k)',
        kind: 'number',
        default: 8,
        min: 2,
        max: 100,
        step: 1,
        help: 'Number of clusters to find.',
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
        label: 'Metaclusters',
        kind: 'number',
        default: 10,
        min: 2,
        max: 60,
        step: 1,
        help: 'Final number of populations the nodes are merged into.',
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
        label: 'Neighbours (k)',
        kind: 'number',
        default: 30,
        min: 5,
        max: 200,
        step: 1,
        help: 'Larger k gives fewer, larger clusters.',
      },
      {
        key: 'resolution',
        label: 'Resolution',
        kind: 'number',
        default: 1,
        min: 0.1,
        max: 5,
        step: 0.1,
        help: 'Louvain resolution: above 1 splits into more communities.',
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

/** Engine options: drop unset values and clamp numbers into the field's range. */
export function cleanOptions(kind: AnalysisKind, v: OptionValues): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of kindMeta(kind).fields) {
    const x = v[f.key]
    if (x === undefined || x === '' || (typeof x === 'number' && !Number.isFinite(x))) continue
    if (f.kind === 'number' && typeof x === 'number') {
      out[f.key] = Math.min(f.max ?? Infinity, Math.max(f.min ?? -Infinity, x))
    } else out[f.key] = x
  }
  return out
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

/** Rough wall-clock range in seconds for the single-threaded WASM engine (native is ~2-3x faster). */
export function estimateSeconds(kind: AnalysisKind, n: number, d: number): [number, number] {
  const k = n / 1000
  const dd = Math.max(1, d) / 15
  let base: number
  switch (kind) {
    case 'pca':
      base = 0.002 * k * dd
      break
    case 'tsne':
      base = 0.12 * k * dd ** 0.5 * (1 + Math.log10(Math.max(1, k)) * 0.4)
      break
    case 'umap':
      base = 0.06 * k * dd ** 0.5
      break
    case 'kmeans':
      base = 0.02 * k * dd
      break
    case 'flowsom':
      base = 0.025 * k * dd
      break
    case 'phenograph':
      base = 0.3 * k * dd ** 0.5
      break
  }
  const lo = Math.max(0.2, base * 0.5)
  return [lo, Math.max(lo * 2, base * 2)]
}

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return '-'
  const s = ms / 1000
  if (s < 1) return `${Math.round(ms)} ms`
  if (s < 60) return `${s.toFixed(1)} s`
  const m = Math.floor(s / 60)
  return `${m} min ${Math.round(s - m * 60)} s`
}

export function formatRange([lo, hi]: [number, number]): string {
  const f = (s: number) =>
    s < 1 ? '<1 s' : s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`
  return `${f(lo)} to ${f(hi)}`
}

/* ------------------------------------------------------------------ form -> spec */

export interface FormState {
  kind: AnalysisKind
  name: string
  /** Document sample id -> chosen population gate id (null = all events). */
  inputs: { sampleId: string; population: string | null }[]
  params: Dim[]
  allEvents: boolean
  maxEvents: number
  seed: number
  options: OptionValues
}

export function validateForm(f: FormState): string[] {
  const errors: string[] = []
  if (f.inputs.length === 0) errors.push('Choose at least one sample.')
  if (f.params.length === 0) errors.push('Choose at least one parameter.')
  if (f.kind !== 'pca' && f.params.length < 2) errors.push('Choose at least two parameters.')
  if (!f.name.trim()) errors.push('Give the run a name.')
  if (!f.allEvents && !(f.maxEvents >= 100))
    errors.push('Downsample to at least 100 events per sample.')
  if (!Number.isFinite(f.seed)) errors.push('Seed must be a number.')
  return errors
}

export function buildSpec(f: FormState): AnalysisSpec {
  return {
    kind: f.kind,
    name: f.name.trim(),
    inputs: f.inputs,
    params: f.params,
    maxEventsPerSample: f.allEvents ? null : Math.floor(f.maxEvents),
    seed: Math.floor(f.seed),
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
  inputs: { sample: string; population: string | null }[]
}

export function specFromStep(step: StepDoc): AnalysisSpec {
  const r = step.request as unknown as StoredRequest
  return {
    kind: r.kind,
    name: step.name,
    inputs: (r.inputs ?? []).map((i) => ({ sampleId: i.sample, population: i.population })),
    params: r.params ?? [],
    maxEventsPerSample: r.max_events_per_sample ?? null,
    seed: r.seed ?? 42,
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
  existingNames: Iterable<string>
  makeId: () => string
  /** Only these cluster ids (1-based); default all. */
  only?: number[]
}

/** One range gate per cluster on the cluster column: [id - 0.5, id + 0.5]. */
export function clusterGates(o: ClusterGateOptions): GateDoc[] {
  const taken = new Set(o.existingNames)
  const ids = o.only ?? Array.from({ length: o.n }, (_, i) => i + 1)
  return ids.map((id) => {
    let name = `Cluster ${id}`
    if (taken.has(name)) name = `${o.runName} Cluster ${id}`
    taken.add(name)
    return {
      id: o.makeId(),
      name,
      parent: o.parent,
      dims: [{ param: o.column, transform: { type: 'linear' } }],
      shape: { kind: 'range', x: [id - 0.5, id + 0.5] },
      color: categoricalColor(id - 1),
    }
  })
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
