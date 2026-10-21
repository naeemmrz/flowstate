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

/**
 * The plot shown for a population: its remembered view; else the axes its child gates were drawn
 * on; else its parent's axes (so drilling in keeps the plot you gated on); scatter at the root.
 */
export function resolveView(
  doc: WorkspaceDoc,
  sample: SampleDoc,
  group: GroupDoc,
  pop: string | null,
  seen: ReadonlySet<string> = new Set(),
): PlotView {
  const stored = group.views[popKey(pop)]
  if (stored) return stored
  if (pop === null || seen.has(pop)) return defaultView(doc, sample, pop)
  const child = group.gateOrder
    .map((id) => group.gates[id])
    .find((g) => g && g.parent === pop && g.shape.kind !== 'boolean' && g.dims.length > 0)
  const parent = group.gates[pop]?.parent ?? null
  const pv = resolveView(doc, sample, group, parent, new Set([...seen, pop]))
  if (child) {
    const [x, y] = child.dims as [Dim, Dim | undefined]
    if (y)
      return {
        x,
        y,
        kind: pv.kind === 'histogram' ? 'density' : pv.kind,
        xRange: null,
        yRange: null,
      }
    return { x, y: pv.y ?? x, kind: 'histogram', xRange: null, yRange: null }
  }
  return { ...pv, xRange: null, yRange: null }
}

/** Key of session-only zoom for one plot: the group, population and exact axes it was made on. */
export const zoomKey = (groupId: string, pop: string | null, x: Dim, y: Dim | null): string =>
  JSON.stringify([groupId, popKey(pop), x, y])

export const NAME_MAX = 64

/**
 * Clean a typed population name: tabs and newlines become spaces, runs of spaces collapse, the
 * result is trimmed and capped at NAME_MAX characters. `null` when nothing is left.
 */
export function cleanName(raw: string): string | null {
  const s = raw
    .replace(/[\t\r\n\v\f]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
    .slice(0, NAME_MAX)
    .trim()
  return s === '' ? null : s
}

/** Number to 4 significant digits without float noise (0.4600000029 -> 0.46, 123456 -> 123500). */
export function sig4(v: number): string {
  if (!Number.isFinite(v)) return String(v)
  if (v === 0) return '0'
  const a = Math.abs(v)
  if (a >= 1e6 || a < 1e-3) return Number(v.toPrecision(4)).toExponential()
  return String(Number(v.toPrecision(4)))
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
  biex: 'Biexponential',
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

/** Name to apply for a typed rename, plus a message for the user (empty name, duplicate). */
export function checkName(
  gates: Record<string, GateDoc>,
  id: string,
  raw: string,
): { name: string | null; message: string | null } {
  const old = gates[id]?.name ?? ''
  const name = cleanName(raw)
  if (name === null) return { name: null, message: `A population needs a name; kept “${old}”` }
  const dup = Object.values(gates).some((g) => g.id !== id && g.name === name)
  const capped = raw.trim().length > NAME_MAX ? ` (shortened to ${NAME_MAX} characters)` : ''
  if (dup) return { name, message: `Another population is already called “${name}”${capped}` }
  return { name, message: capped ? `Name${capped}` : null }
}

/** The gates copied with Ctrl+C: a gate and its subtree, root first. Session only. */
let clipboard: GateDoc[] = []

export function copyGates(gates: Record<string, GateDoc>, id: string): void {
  const root = gates[id]
  if (!root) return
  const ids = new Set([id])
  const out: GateDoc[] = [root]
  // Breadth-first so parents precede children.
  for (let i = 0; i < out.length; i++) {
    const cur = out[i] as GateDoc
    for (const g of Object.values(gates))
      if (g.parent === cur.id && !ids.has(g.id)) {
        ids.add(g.id)
        out.push(g)
      }
  }
  clipboard = structuredClone(out)
}

/**
 * Fresh copies of the clipboard gates under `parent`: new ids (quadrants get a new quad id, boolean
 * operands inside the copy are remapped), a unique name for the top gate. `null` when empty.
 */
export function pasteInto(
  gates: Record<string, GateDoc>,
  parent: string | null,
  makeId: () => string = () => crypto.randomUUID(),
): GateDoc[] | null {
  if (clipboard.length === 0) return null
  const ids = new Map(clipboard.map((g) => [g.id, makeId()]))
  const quads = new Map<string, string>()
  const siblings = new Set(
    Object.values(gates)
      .filter((g) => g.parent === parent)
      .map((g) => g.name),
  )
  return clipboard.map((g, i) => {
    const shape: Shape =
      g.shape.kind === 'boolean'
        ? { ...g.shape, operands: g.shape.operands.map((o) => ids.get(o) ?? o) }
        : g.shape
    let name = g.name
    if (i === 0 && siblings.has(name)) {
      let k = 2
      while (siblings.has(`${g.name} (${k})`)) k++
      name = `${g.name} (${k})`
    }
    const out: GateDoc = {
      ...g,
      id: ids.get(g.id) as string,
      name,
      parent: i === 0 ? parent : (ids.get(g.parent ?? '') ?? parent),
      shape,
    }
    if (g.quadId) {
      if (!quads.has(g.quadId)) quads.set(g.quadId, makeId())
      out.quadId = quads.get(g.quadId) as string
    }
    return out
  })
}

/** Parent of a new boolean gate: the operand's parent for NOT, else the deepest common ancestor. */
export function booleanParent(
  gates: Record<string, GateDoc>,
  op: 'and' | 'or' | 'not',
  operands: string[],
): string | null {
  const chain = (id: string): string[] => {
    const out: string[] = []
    let cur = gates[id]?.parent ?? null
    const seen = new Set<string>()
    while (cur && !seen.has(cur)) {
      seen.add(cur)
      out.unshift(cur)
      cur = gates[cur]?.parent ?? null
    }
    return out
  }
  const first = operands[0]
  if (!first) return null
  if (op === 'not') return gates[first]?.parent ?? null
  const chains = operands.map(chain)
  let parent: string | null = null
  for (let i = 0; ; i++) {
    const v = chains[0]?.[i]
    if (v === undefined || !chains.every((c) => c[i] === v)) break
    parent = v
  }
  return parent
}
