import type { Dim, Gate, ParamInfo, Shape, TransformSpec } from '@flowstate/schemas'
import {
  type GateDoc,
  type GroupDoc,
  type PlotView,
  type SampleDoc,
  transformFor,
  type WorkspaceDoc,
} from '@flowstate/state'

export const ROOT_KEY = 'root'
export const popKey = (pop: string | null): string => pop ?? ROOT_KEY

export const paramLabel = (p: Pick<ParamInfo, 'name' | 'stain'>): string =>
  p.stain && p.stain !== p.name ? `${p.name} · ${p.stain}` : p.name

const isFluor = (p: ParamInfo) => p.kind === 'fluor' || p.kind === 'mass'

/** Sensible first axes: scatter for the root population, the first two markers below it. */
export function defaultView(doc: WorkspaceDoc, sample: SampleDoc, pop: string | null): PlotView {
  const ps = sample.params
  const byName = (n: string) => ps.find((p) => p.name.toUpperCase() === n)
  let x: ParamInfo | undefined
  let y: ParamInfo | undefined
  if (pop === null) {
    x = byName('FSC-A') ?? ps.find((p) => p.kind === 'scatter') ?? ps[0]
    y =
      byName('SSC-A') ?? ps.find((p) => p.kind === 'scatter' && p !== x) ?? ps.find((p) => p !== x)
  } else {
    const markers = ps.filter(isFluor)
    x = markers[0] ?? ps[0]
    y = markers[1] ?? ps.find((p) => p !== x)
  }
  const xp = x ?? ps[0]
  const yp = y ?? xp
  const dim = (p: ParamInfo | undefined): Dim => ({
    param: p?.name ?? '',
    transform: p ? transformFor(doc, sample.id, p.name) : { type: 'linear' },
  })
  return { x: dim(xp), y: dim(yp), kind: 'density', xRange: null, yRange: null }
}

export function resolveView(
  doc: WorkspaceDoc,
  sample: SampleDoc,
  group: GroupDoc,
  pop: string | null,
): PlotView {
  return group.views[popKey(pop)] ?? defaultView(doc, sample, pop)
}

/** Gates needed to evaluate a population: its ancestors plus any boolean operands, transitively. */
export function chainGates<G extends Gate>(all: G[], pop: string | null): G[] {
  if (pop === null) return []
  const byId = new Map(all.map((g) => [g.id, g]))
  const need = new Set<string>()
  const visit = (id: string) => {
    if (need.has(id)) return
    const g = byId.get(id)
    if (!g) return
    need.add(id)
    if (g.parent) visit(g.parent)
    if (g.shape.kind === 'boolean') for (const o of g.shape.operands) visit(o)
  }
  visit(pop)
  return all.filter((g) => need.has(g.id))
}

export const sameTransform = (a: TransformSpec, b: TransformSpec): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

export const sameDim = (a: Dim | undefined, b: Dim | undefined): boolean =>
  !!a && !!b && a.param === b.param && sameTransform(a.transform, b.transform)

/** Children of `pop` that were drawn on exactly the plot's current axes (so they can be shown and edited there). */
export function gatesOnPlot(gates: GateDoc[], pop: string | null, view: PlotView): GateDoc[] {
  return gates.filter((g) => {
    if (g.parent !== pop) return false
    if (g.shape.kind === 'boolean') return false
    const [d0, d1] = g.dims
    if (view.y === null) return g.dims.length === 1 && sameDim(d0, view.x)
    if (g.shape.kind === 'range') return g.dims.length === 1 && sameDim(d0, view.x)
    return g.dims.length === 2 && sameDim(d0, view.x) && sameDim(d1, view.y)
  })
}

export function nextGateName(gates: Record<string, GateDoc>, base = 'Gate'): string {
  const used = new Set(Object.values(gates).map((g) => g.name))
  for (let i = 1; ; i++) {
    const n = `${base} ${i}`
    if (!used.has(n)) return n
  }
}

export function defaultTransformFor(
  kind: TransformSpec['type'],
  p: ParamInfo | undefined,
): TransformSpec {
  const range = p && p.range > 0 ? p.range : 262144
  switch (kind) {
    case 'linear':
      return { type: 'linear' }
    case 'log':
      return { type: 'log', decades: 4.5, top: range }
    case 'logicle':
      return { type: 'logicle', t: range, w: 0.5, m: 4.5, a: 0 }
    case 'biex':
      return { type: 'biex', max_range: range, positive: 4.5, negative: 0, width: -10 }
    case 'asinh':
      return { type: 'asinh', cofactor: p?.kind === 'mass' ? 5 : 150 }
  }
}

export const TRANSFORM_LABELS: Record<TransformSpec['type'], string> = {
  linear: 'Linear',
  log: 'Log',
  logicle: 'Logicle',
  biex: 'Biexponential (FlowJo)',
  asinh: 'Arcsinh',
}

export const fmtCount = (n: number | undefined): string =>
  n === undefined ? '–' : n.toLocaleString()
export function fmtPct(n: number | undefined, d: number | undefined): string {
  if (n === undefined || d === undefined || d <= 0) return '–'
  const p = (100 * n) / d
  return `${p >= 99.95 || p === 0 ? p.toFixed(0) : p < 10 ? p.toFixed(2) : p.toFixed(1)}%`
}
export function fmtNum(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '–'
  const a = Math.abs(v)
  if (a >= 1e5) return v.toExponential(2)
  if (a >= 100) return v.toFixed(0)
  if (a >= 1) return v.toFixed(2)
  return v.toPrecision(3)
}

/** Direct children in tree order. */
export function childrenOf(gates: GateDoc[], parent: string | null): GateDoc[] {
  return gates.filter((g) => g.parent === parent)
}

export interface TreeRow {
  gate: GateDoc
  depth: number
}
/** Depth-first rows for the population tree, honouring collapsed nodes. */
export function treeRows(gates: GateDoc[], collapsed: ReadonlySet<string>): TreeRow[] {
  const rows: TreeRow[] = []
  const walk = (parent: string | null, depth: number) => {
    for (const g of childrenOf(gates, parent)) {
      rows.push({ gate: g, depth })
      if (!collapsed.has(g.id)) walk(g.id, depth + 1)
    }
  }
  walk(null, 0)
  return rows
}

/** Number columns of a shape on one axis, for re-expressing under a different transform. */
export function axisValues(shape: Shape, axis: 0 | 1): number[] {
  switch (shape.kind) {
    case 'rect':
      return (axis === 0 ? shape.x : shape.y).filter((v) => v !== null) as number[]
    case 'range':
      return axis === 0 ? (shape.x.filter((v) => v !== null) as number[]) : []
    case 'polygon':
      return shape.points.map((p) => p[axis])
    default:
      return []
  }
}

/** Rebuild a shape with new values for one axis, in the order `axisValues` produced them. */
export function withAxisValues(shape: Shape, axis: 0 | 1, values: number[]): Shape {
  let i = 0
  const next = () => values[i++] as number
  switch (shape.kind) {
    case 'rect': {
      const swap = (b: [number | null, number | null]): [number | null, number | null] => {
        const a = b[0] === null ? null : next()
        const c = b[1] === null ? null : next()
        return a !== null && c !== null && a > c ? [c, a] : [a, c]
      }
      return axis === 0 ? { ...shape, x: swap(shape.x) } : { ...shape, y: swap(shape.y) }
    }
    case 'range': {
      const a = shape.x[0] === null ? null : next()
      const c = shape.x[1] === null ? null : next()
      return { kind: 'range', x: a !== null && c !== null && a > c ? [c, a] : [a, c] }
    }
    case 'polygon':
      return {
        kind: 'polygon',
        points: shape.points.map((p) => (axis === 0 ? [next(), p[1]] : [p[0], next()])),
      }
    default:
      return shape
  }
}

/** Linear axes whose data sit in a small part of the nominal range open fitted to the data instead. */
export function fittedRange(sample: SampleDoc, d: Dim): [number, number] | null {
  const p = sample.params.find((q) => q.name === d.param)
  if (!p || d.transform.type !== 'linear') return null
  const range = p.range > 0 ? p.range : 262144
  if (!(p.p99 > 0) || p.p99 >= range * 0.5) return null
  const hi = p.p99 * 1.25
  const mag = 10 ** Math.floor(Math.log10(hi))
  // Round the lower bound on its own scale so a few slightly negative events don't drop it a whole decade.
  const lo = p.p01 * 1.1
  const loMag = lo < 0 ? 10 ** Math.floor(Math.log10(-lo)) : 1
  return [lo < 0 ? Math.floor(lo / loMag) * loMag : 0, Math.ceil(hi / mag) * mag]
}
