/**
 * ISAC Gating-ML 2.0 export of a group's gates, written so that `crates/wsp/src/gml.rs` (the
 * importer) reads back the same gates: Gating-ML coordinates live in the space of the dimension's
 * transformation, which for logicle and flog is FlowState's scale space itself, and for flin and
 * fasinh a fixed rescaling of it (chosen here so the rescaling is exact in floating point).
 * FlowJo's biexponential has no Gating-ML equivalent: it is written as the closest logicle, with
 * coordinates converted through raw values (exact for rectangles, ranges and quadrants).
 */
import { quadSplit } from '@flowstate/plot-engine'
import type { CompSpec, Dim, Shape, TransformSpec } from '@flowstate/schemas'
import type { GateDoc } from '@flowstate/state'

/** Scale <-> raw conversion of the engine (`Engine.convert`). */
export type ConvertFn = (t: TransformSpec, values: number[], inverse: boolean) => Promise<number[]>

export interface GatingMlComp {
  spec: CompSpec
  /** The matrix is the FCS file's own: written as compensation-ref="FCS". */
  fromFile: boolean
}

export interface GatingMlInput {
  /** Gates in tree order (parents before children), shapes in scale space. */
  gates: GateDoc[]
  /** The sample's compensation; null when it is not compensated. */
  comp: GatingMlComp | null
  /** Range of a parameter ($PnR), for the flin top of linear dimensions. */
  paramRange?: (param: string) => number | undefined
  /** Needed for biexponential dimensions only. */
  convert?: ConvertFn
  /**
   * `$TIMESTEP` of the time parameter: its linear gates are written in seconds, as FlowJo and
   * FlowKit read time (FlowState keeps ticks; a custom_info note lets its importer convert back).
   */
  timeStep?: (param: string) => number | undefined
}

export interface GatingMlResult {
  xml: string
  /** FlowState gate id -> Gating-ML id (the population name, made unique). */
  ids: Record<string, string>
  /** What could not be written exactly, in plain words. */
  notes: string[]
}

export const GML_NS = {
  gating: 'http://www.isac-net.org/std/Gating-ML/v2.0/gating',
  dataType: 'http://www.isac-net.org/std/Gating-ML/v2.0/datatypes',
  transforms: 'http://www.isac-net.org/std/Gating-ML/v2.0/transformations',
  /** `<fs:name ref="id">` in a gate's custom_info: the population name behind an id. */
  flowstate: 'urn:flowstate:gating-ml',
} as const

const esc = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')

/** Shortest text that parses back to the same double. */
const num = (v: number) => (Object.is(v, -0) ? '0' : String(v))

const stable = (v: unknown) => JSON.stringify(v)

/** Neighbouring doubles of `v`, nearest first (for exact round trips). */
function* nearby(v: number, steps = 8): Generator<number> {
  const dv = new DataView(new ArrayBuffer(8))
  for (let i = 1; i <= steps; i++)
    for (const d of [1n, -1n]) {
      dv.setFloat64(0, v)
      dv.setBigUint64(0, dv.getBigUint64(0) + d * BigInt(i))
      yield dv.getFloat64(0)
    }
}

/** fasinh's M such that the importer's `(M + 0) * ln10` is exactly `k`. */
function exactM(k: number): number {
  const m = k / Math.LN10
  if (m * Math.LN10 === k) return m
  for (const c of nearby(m)) if (c * Math.LN10 === k) return c
  return m
}

/** fasinh is written with M*ln10 = 8: scale = 8 * Gating-ML value, exact both ways. */
const ASINH_K = 8
const ASINH_M = exactM(ASINH_K)

function asinhTop(cofactor: number): number {
  const s = Math.sinh(ASINH_K)
  const t = cofactor * s
  if (t / s === cofactor) return t
  for (const c of nearby(t)) if (c / s === cofactor) return c
  return t
}

/** Power of two at or above the range: x / T and back are exact. */
function flinTop(range: number | undefined): number {
  const r = range && Number.isFinite(range) && range > 0 ? range : 262144
  return 2 ** Math.ceil(Math.log2(r))
}

/** FlowJo biex as a logicle: same top, decades and negative decades, half the width in decades. */
export function biexAsLogicle(
  t: Extract<TransformSpec, { type: 'biex' }>,
): Extract<TransformSpec, { type: 'logicle' }> {
  let width = Math.log10(-t.width)
  if (!(width >= 0.5 && width <= 3)) width = 0.5
  const m = t.positive
  const w = Math.min(width / 2, m / 2)
  const a = Math.max(0, Math.min(t.negative, m - 2 * w))
  return { type: 'logicle', t: t.max_range, w, m, a }
}

interface Xf {
  /** Element and attributes of the transformation. */
  kind: 'flin' | 'flog' | 'fasinh' | 'logicle'
  attrs: [string, number][]
  /** Scale values to Gating-ML values (async for biex). */
  toGml: (vs: number[]) => Promise<number[]>
  /** Coordinates in Gating-ML space are not a fixed rescaling of the scale (biex). */
  curved: boolean
}

/** The flin top in seconds of a top in ticks, such that dividing by the time step gives it back. */
function secondsTop(top: number, ts: number): number {
  const t = top * ts
  if (t / ts === top) return t
  for (const c of nearby(t)) if (c / ts === top) return c
  return t
}

/** `ts`: the dimension is time in ticks, written in seconds (linear scales only). */
function xfOf(t: TransformSpec, range: number | undefined, convert?: ConvertFn, ts?: number): Xf {
  const sync = (f: (v: number) => number) => async (vs: number[]) => vs.map(f)
  switch (t.type) {
    case 'linear': {
      const top = flinTop(range)
      return {
        kind: 'flin',
        attrs: [
          // ticks / top = seconds / (top · timestep): the same coordinates either way
          ['T', ts ? secondsTop(top, ts) : top],
          ['A', 0],
        ],
        toGml: sync((v) => v / top),
        curved: false,
      }
    }
    case 'log':
      return {
        kind: 'flog',
        attrs: [
          ['T', t.top],
          ['M', t.decades],
        ],
        toGml: sync((v) => v),
        curved: false,
      }
    case 'logicle':
      return {
        kind: 'logicle',
        attrs: [
          ['T', t.t],
          ['W', t.w],
          ['M', t.m],
          ['A', t.a],
        ],
        toGml: sync((v) => v),
        curved: false,
      }
    case 'asinh':
      return {
        kind: 'fasinh',
        attrs: [
          ['T', asinhTop(t.cofactor)],
          ['M', ASINH_M],
          ['A', 0],
        ],
        toGml: sync((v) => v / ASINH_K),
        curved: false,
      }
    case 'biex': {
      const l = biexAsLogicle(t)
      return {
        kind: 'logicle',
        attrs: [
          ['T', l.t],
          ['W', l.w],
          ['M', l.m],
          ['A', l.a],
        ],
        toGml: async (vs) => {
          if (!convert) throw new Error('a biexponential scale needs the engine to convert')
          if (vs.length === 0) return []
          return convert(l, await convert(t, vs, true), false)
        },
        curved: true,
      }
    }
  }
}

/** Gates of the export: everything, or `root` with its subtree and every gate those depend on. */
export function gatesToExport(gates: GateDoc[], root: string | null): GateDoc[] {
  if (!root) return gates
  const byId = new Map(gates.map((g) => [g.id, g]))
  const keep = new Set<string>()
  const kids = new Map<string, string[]>()
  for (const g of gates) if (g.parent) kids.set(g.parent, [...(kids.get(g.parent) ?? []), g.id])
  const down = (id: string) => {
    if (keep.has(id) || !byId.has(id)) return
    keep.add(id)
    for (const k of kids.get(id) ?? []) down(k)
  }
  down(root)
  // ancestors and boolean operands (with theirs), to a fixed point
  const need = (id: string, seen: Set<string>) => {
    if (seen.has(id)) return
    seen.add(id)
    const g = byId.get(id)
    if (!g) return
    keep.add(id)
    if (g.parent) need(g.parent, seen)
    if (g.shape.kind === 'boolean') for (const o of g.shape.operands) need(o, seen)
  }
  const seen = new Set<string>()
  for (const id of [...keep]) need(id, seen)
  // the other members of a quadrant set travel together
  const quads = new Set(gates.filter((g) => keep.has(g.id) && g.quadId).map((g) => g.quadId))
  for (const g of gates) if (g.quadId && quads.has(g.quadId)) keep.add(g.id)
  return gates.filter((g) => keep.has(g.id))
}

/**
 * A Gating-ML id (an XML name: ASCII letters, digits, `.`, `-`, `_`, not starting with a digit,
 * `.` or `-`) from a population name; `+` reads `_pos`. The name itself goes in custom_info.
 */
export function xmlId(name: string): string {
  const t = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\+/g, '_pos')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_(?=.)|(?<=.)_$/g, '')
  return /^[A-Za-z_]/.test(t) ? t : `_${t}`
}

/** Unique ids from names: the name, else the shortest end of its path that no other gate shares. */
function uniqueIds(gates: GateDoc[]): Map<string, string> {
  const byId = new Map(gates.map((g) => [g.id, g]))
  const parts = new Map<string, string[]>()
  for (const g of gates) {
    const p: string[] = []
    const seen = new Set<string>()
    for (
      let c: GateDoc | undefined = g;
      c && !seen.has(c.id);
      c = c.parent ? byId.get(c.parent) : undefined
    ) {
      seen.add(c.id)
      p.unshift(xmlId(c.name.trim() || 'gate'))
    }
    parts.set(g.id, p)
  }
  const depth = new Map(gates.map((g) => [g.id, 1]))
  const cand = (id: string) => {
    const p = parts.get(id) ?? []
    return p.slice(Math.max(0, p.length - (depth.get(id) ?? 1))).join('.')
  }
  for (let changed = true; changed; ) {
    changed = false
    const by = new Map<string, string[]>()
    for (const g of gates) by.set(cand(g.id), [...(by.get(cand(g.id)) ?? []), g.id])
    for (const ids of by.values()) {
      if (ids.length < 2) continue
      for (const id of ids) {
        const d = depth.get(id) ?? 1
        if (d < (parts.get(id)?.length ?? 1)) {
          depth.set(id, d + 1)
          changed = true
        }
      }
    }
  }
  const out = new Map<string, string>()
  const used = new Set<string>()
  for (const g of gates) {
    const base = cand(g.id)
    let id = base
    for (let k = 2; used.has(id); k++) id = `${base}_${k}`
    used.add(id)
    out.set(g.id, id)
  }
  return out
}

function freeId(used: Set<string>, base: string): string {
  let id = base
  for (let k = 2; used.has(id); k++) id = `${base}-${k}`
  used.add(id)
  return id
}

/** Corner of a straight quadrant rectangle: lower/upper on x and y. */
const corner = (s: Extract<Shape, { kind: 'rect' }>) => ({
  xHigh: s.x[0] !== null,
  yHigh: s.y[0] !== null,
})

/** Quadrant sets that can be written as one QuadrantGate: four straight corners of one cross. */
function quadrantSets(gates: GateDoc[]): Map<string, GateDoc[]> {
  const sets = new Map<string, GateDoc[]>()
  for (const g of gates)
    if (g.quadId && !g.quadTilt && g.shape.kind === 'rect')
      sets.set(g.quadId, [...(sets.get(g.quadId) ?? []), g])
  const out = new Map<string, GateDoc[]>()
  for (const [q, set] of sets) {
    const first = set[0]
    if (set.length !== 4 || !first) continue
    const split = quadSplit(first.shape)
    if (!split || first.dims.length !== 2) continue
    const same = set.every((g) => {
      const s = quadSplit(g.shape)
      return (
        g.parent === first.parent &&
        stable(g.dims) === stable(first.dims) &&
        s !== null &&
        s.x === split.x &&
        s.y === split.y
      )
    })
    const corners = new Set(
      set.map((g) => (g.shape.kind === 'rect' ? stable(corner(g.shape)) : '')),
    )
    if (same && corners.size === 4) out.set(q, set)
  }
  return out
}

/** Points of an ellipse (scale space), for scales on which it is no longer an ellipse. */
function ellipsePoints(s: Extract<Shape, { kind: 'ellipse' }>, n = 72): [number, number][] {
  const c = Math.cos(s.angle)
  const si = Math.sin(s.angle)
  return Array.from({ length: n }, (_, i) => {
    const t = (2 * Math.PI * i) / n
    const u = s.a * Math.cos(t)
    const v = s.b * Math.sin(t)
    return [s.cx + u * c - v * si, s.cy + u * si + v * c]
  })
}

/** Polygon edges split into `k` pieces (so a curved mapping follows them). */
function densify(points: [number, number][], k: number): [number, number][] {
  const out: [number, number][] = []
  for (let i = 0; i < points.length; i++) {
    const a = points[i] as [number, number]
    const b = points[(i + 1) % points.length] as [number, number]
    for (let j = 0; j < k; j++) {
      const t = j / k
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
    }
  }
  return out
}

/** Serialise gates to a Gating-ML 2.0 document. */
export async function gatingMl(input: GatingMlInput): Promise<GatingMlResult> {
  const { gates, comp } = input
  const notes: string[] = []
  const ids = uniqueIds(gates)
  const used = new Set(ids.values())
  const quads = quadrantSets(gates)

  // transformations, one per distinct (scale, flin top)
  const xfs = new Map<string, { id: string; xf: Xf; spec: TransformSpec }>()
  /** Time parameters written in seconds, with their time step. */
  const seconds = new Map<string, number>()
  const xfFor = (d: Dim) => {
    const linear = d.transform.type === 'linear'
    const range = linear ? flinTop(input.paramRange?.(d.param)) : undefined
    const step = input.timeStep?.(d.param)
    const ts = step && Number.isFinite(step) && step > 0 ? step : undefined
    if (ts && linear) seconds.set(d.param, ts)
    else if (ts && !notes.some((n) => n.startsWith(`${d.param}:`)))
      notes.push(
        `${d.param}: time on a ${d.transform.type} scale is written in ticks, not seconds (other programs read seconds)`,
      )
    const key = stable([d.transform, range, linear ? ts : undefined])
    let hit = xfs.get(key)
    if (!hit) {
      const xf = xfOf(d.transform, range, input.convert, linear ? ts : undefined)
      const base = d.transform.type === 'biex' ? 'biex-as-logicle' : xf.kind
      hit = { id: freeId(used, base), xf, spec: d.transform }
      xfs.set(key, hit)
    }
    return hit
  }
  const compId = comp ? (comp.fromFile ? 'FCS' : freeId(used, 'FlowState-matrix')) : null
  const detectors = new Set(comp?.spec.detectors ?? [])
  const compRef = (param: string) => (compId && detectors.has(param) ? compId : 'uncompensated')
  const dimAttrs = (d: Dim) =>
    `gating:compensation-ref="${esc(compRef(d.param))}" gating:transformation-ref="${esc(xfFor(d).id)}"`
  const fcsDim = (d: Dim) => `<data-type:fcs-dimension data-type:name="${esc(d.param)}"/>`
  /** Opening tag, with the population names (ids are XML names) kept in custom_info. */
  const head = (tag: string, g: GateDoc, id = ids.get(g.id) ?? g.id, members = [g]) => {
    const parent = g.parent ? ids.get(g.parent) : undefined
    const names = members
      .map((m) => `<fs:name ref="${esc(ids.get(m.id) ?? m.id)}">${esc(m.name)}</fs:name>`)
      .join('')
    return (
      `  <gating:${tag} gating:id="${esc(id)}"${parent ? ` gating:parent_id="${esc(parent)}"` : ''}>\n` +
      `    <data-type:custom_info>${names}</data-type:custom_info>`
    )
  }
  const toGml = async (d: Dim, vs: number[]) => xfFor(d).xf.toGml(vs)
  const curved = (g: GateDoc) => g.dims.some((d) => xfFor(d).xf.curved)

  const body: string[] = []
  const done = new Set<string>()
  for (const g of gates) {
    if (done.has(g.id)) continue
    done.add(g.id)
    const name = ids.get(g.id) ?? g.id
    const s = g.shape
    const set = g.quadId ? quads.get(g.quadId) : undefined
    if (set) {
      for (const m of set) done.add(m.id)
      const [dx, dy] = g.dims as [Dim, Dim]
      const split = quadSplit(s) as { x: number; y: number }
      const [cx] = await toGml(dx, [split.x])
      const [cy] = await toGml(dy, [split.y])
      const qid = freeId(used, `${name}.quadrants`)
      const ddx = freeId(used, `${qid}.x`)
      const ddy = freeId(used, `${qid}.y`)
      const out = [
        head('QuadrantGate', g, qid, set),
        `    <gating:divider gating:id="${esc(ddx)}" ${dimAttrs(dx)}>${fcsDim(dx)}<gating:value>${num(cx as number)}</gating:value></gating:divider>`,
        `    <gating:divider gating:id="${esc(ddy)}" ${dimAttrs(dy)}>${fcsDim(dy)}<gating:value>${num(cy as number)}</gating:value></gating:divider>`,
      ]
      // a location strictly inside its interval (Gating-ML puts a location equal to the value above it)
      const off = (c: number, high: boolean) =>
        high ? c + Math.max(1, Math.abs(c)) : c - Math.max(1, Math.abs(c))
      for (const m of set) {
        if (m.shape.kind !== 'rect') continue
        const k = corner(m.shape)
        out.push(
          `    <gating:Quadrant gating:id="${esc(ids.get(m.id) ?? m.id)}">` +
            `<gating:position gating:divider_ref="${esc(ddx)}" gating:location="${num(off(cx as number, k.xHigh))}"/>` +
            `<gating:position gating:divider_ref="${esc(ddy)}" gating:location="${num(off(cy as number, k.yHigh))}"/>` +
            '</gating:Quadrant>',
        )
      }
      out.push('  </gating:QuadrantGate>')
      body.push(out.join('\n'))
      continue
    }
    switch (s.kind) {
      case 'rect':
      case 'range': {
        const bounds = s.kind === 'rect' ? [s.x, s.y] : [s.x]
        const out = [head('RectangleGate', g)]
        for (let i = 0; i < bounds.length; i++) {
          const d = g.dims[i] as Dim
          const [lo, hi] = bounds[i] as [number | null, number | null]
          const vals = [lo, hi].filter((v): v is number => v !== null)
          const conv = await toGml(d, vals)
          let k = 0
          const min = lo === null ? '' : ` gating:min="${num(conv[k++] as number)}"`
          const max = hi === null ? '' : ` gating:max="${num(conv[k++] as number)}"`
          out.push(
            `    <gating:dimension${min}${max} ${dimAttrs(d)}>${fcsDim(d)}</gating:dimension>`,
          )
        }
        out.push('  </gating:RectangleGate>')
        body.push(out.join('\n'))
        break
      }
      case 'polygon':
      case 'ellipse': {
        const [dx, dy] = g.dims as [Dim, Dim]
        if (s.kind === 'ellipse' && !curved(g)) {
          // covariance with distance² 1: S = R diag(a², b²) Rᵀ, rescaled per axis into Gating-ML space
          const [mx, my] = [
            (await toGml(dx, [s.cx]))[0] as number,
            (await toGml(dy, [s.cy]))[0] as number,
          ]
          const sx = ((await toGml(dx, [1]))[0] as number) - ((await toGml(dx, [0]))[0] as number)
          const sy = ((await toGml(dy, [1]))[0] as number) - ((await toGml(dy, [0]))[0] as number)
          const c = Math.cos(s.angle)
          const si = Math.sin(s.angle)
          const a2 = s.a * s.a
          const b2 = s.b * s.b
          const p = (a2 * c * c + b2 * si * si) * sx * sx
          const q = (a2 - b2) * c * si * sx * sy
          const r = (a2 * si * si + b2 * c * c) * sy * sy
          const e = (v: number) => `<gating:entry data-type:value="${num(v)}"/>`
          body.push(
            [
              head('EllipsoidGate', g),
              `    <gating:dimension ${dimAttrs(dx)}>${fcsDim(dx)}</gating:dimension>`,
              `    <gating:dimension ${dimAttrs(dy)}>${fcsDim(dy)}</gating:dimension>`,
              `    <gating:mean><gating:coordinate data-type:value="${num(mx)}"/><gating:coordinate data-type:value="${num(my)}"/></gating:mean>`,
              `    <gating:covarianceMatrix><gating:row>${e(p)}${e(q)}</gating:row><gating:row>${e(q)}${e(r)}</gating:row></gating:covarianceMatrix>`,
              '    <gating:distanceSquare data-type:value="1"/>',
              '  </gating:EllipsoidGate>',
            ].join('\n'),
          )
          break
        }
        let pts = s.kind === 'ellipse' ? ellipsePoints(s) : s.points
        if (curved(g)) {
          if (s.kind === 'polygon') pts = densify(pts, 8)
          notes.push(
            `${name}: biexponential scale written as logicle; ${s.kind === 'ellipse' ? 'the ellipse is written as a polygon' : 'its edges are followed closely'}, so counts may differ by a few events`,
          )
        }
        const xs = await toGml(
          dx,
          pts.map((p) => p[0]),
        )
        const ys = await toGml(
          dy,
          pts.map((p) => p[1]),
        )
        const out = [
          head('PolygonGate', g),
          `    <gating:dimension ${dimAttrs(dx)}>${fcsDim(dx)}</gating:dimension>`,
          `    <gating:dimension ${dimAttrs(dy)}>${fcsDim(dy)}</gating:dimension>`,
        ]
        for (let i = 0; i < pts.length; i++)
          out.push(
            `    <gating:vertex><gating:coordinate data-type:value="${num(xs[i] as number)}"/><gating:coordinate data-type:value="${num(ys[i] as number)}"/></gating:vertex>`,
          )
        out.push('  </gating:PolygonGate>')
        body.push(out.join('\n'))
        break
      }
      case 'boolean': {
        const refs = s.operands.map(
          (o, i) =>
            `<gating:gateReference gating:ref="${esc(ids.get(o) ?? o)}"${s.op !== 'not' && s.negate?.[i] ? ' gating:use-as-complement="true"' : ''}/>`,
        )
        body.push(
          [
            head('BooleanGate', g),
            `    <gating:${s.op}>${refs.join('')}</gating:${s.op}>`,
            '  </gating:BooleanGate>',
          ].join('\n'),
        )
        break
      }
    }
  }

  const head0 = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<gating:Gating-ML xmlns:gating="${GML_NS.gating}" xmlns:data-type="${GML_NS.dataType}" xmlns:transforms="${GML_NS.transforms}" xmlns:fs="${GML_NS.flowstate}">`,
  ]
  const xfXml = [...xfs.values()].map(
    ({ id, xf }) =>
      `  <transforms:transformation transforms:id="${esc(id)}"><transforms:${xf.kind} ${xf.attrs
        .map(([k, v]) => `transforms:${k}="${num(v)}"`)
        .join(' ')}/></transforms:transformation>`,
  )
  const matXml: string[] = []
  if (comp && compId && !comp.fromFile) {
    const det = comp.spec.detectors
    const dims = det.map((d) => `<data-type:fcs-dimension data-type:name="${esc(d)}"/>`).join('')
    matXml.push(`  <transforms:spectrumMatrix transforms:id="${esc(compId)}">`)
    matXml.push(`    <transforms:fluorochromes>${dims}</transforms:fluorochromes>`)
    matXml.push(`    <transforms:detectors>${dims}</transforms:detectors>`)
    for (let r = 0; r < det.length; r++)
      matXml.push(
        `    <transforms:spectrum>${det
          .map(
            (_, c) =>
              `<transforms:coefficient transforms:value="${num(comp.spec.values[r * det.length + c] ?? 0)}"/>`,
          )
          .join('')}</transforms:spectrum>`,
      )
    matXml.push('  </transforms:spectrumMatrix>')
  }
  const timeXml = seconds.size
    ? [
        `  <data-type:custom_info>${[...seconds]
          .map(([p, ts]) => `<fs:timestep param="${esc(p)}" value="${num(ts)}"/>`)
          .join('')}</data-type:custom_info>`,
      ]
    : []
  const xml = `${[...head0, ...timeXml, ...xfXml, ...matXml, ...body, '</gating:Gating-ML>'].join('\n')}\n`
  return { xml, ids: Object.fromEntries(ids), notes }
}
