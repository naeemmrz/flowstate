import type { Engine } from '@flowstate/engine'
import type { Dim, Shape } from '@flowstate/schemas'
import { FAR, isFar } from '../views/gating/lib'

/** Gate geometry as tools give and get it: in data units (the engine keeps it on the axis scale). */
export interface Geometry {
  x?: unknown
  y?: unknown
  points?: unknown
}
export type ShapeName = 'rectangle' | 'range' | 'polygon' | 'ellipse' | 'quadrant'

type Bounds = [number | null, number | null]
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function bounds(v: unknown, axis: string): Bounds {
  if (!Array.isArray(v) || v.length !== 2 || !v.every((b) => b === null || isNum(b)))
    throw new Error(`geometry.${axis} must be [min, max] in data units (null leaves a side open)`)
  const [a, b] = v as Bounds
  if (a === null && b === null)
    throw new Error(`geometry.${axis}: at least one side needs a number`)
  if (a !== null && b !== null && a === b)
    throw new Error(`geometry.${axis}: minimum and maximum must differ`)
  return a !== null && b !== null && a > b ? [b, a] : [a, b]
}

/** Values on the scale of an axis; nulls (open sides) stay. */
async function toScale(
  engine: Engine,
  d: Dim,
  vals: (number | null)[],
): Promise<(number | null)[]> {
  const given = vals.filter(isNum)
  const conv = given.length ? await engine.convert(d.transform, given, false) : []
  if (!conv.every(Number.isFinite))
    throw new Error(`A value cannot be shown on the ${d.transform.type} scale of ${d.param}`)
  let i = 0
  return vals.map((v) => (v === null ? null : (conv[i++] as number)))
}

/** The crossing point of a quadrant on the axis scales. */
export async function crossing(
  engine: Engine,
  dims: Dim[],
  g: Geometry,
): Promise<[number, number]> {
  if (!isNum(g.x) || !isNum(g.y))
    throw new Error('A quadrant needs geometry.x and geometry.y as one number each')
  const [x] = await toScale(engine, dims[0] as Dim, [g.x])
  const [y] = await toScale(engine, dims[1] as Dim, [g.y])
  return [x as number, y as number]
}

/** A shape on the axis scales from geometry in data units. */
export async function toShape(
  engine: Engine,
  kind: Exclude<ShapeName, 'quadrant'>,
  dims: Dim[],
  g: Geometry,
): Promise<Shape> {
  const [dx, dy] = dims as [Dim, Dim | undefined]
  if (kind === 'range')
    return { kind: 'range', x: (await toScale(engine, dx, bounds(g.x, 'x'))) as Bounds }
  if (!dy) throw new Error(`A ${kind} needs two parameters, x and y`)
  if (kind === 'polygon') {
    const pts = g.points
    if (
      !Array.isArray(pts) ||
      pts.length < 3 ||
      !pts.every((p) => Array.isArray(p) && p.length === 2 && p.every(isNum))
    )
      throw new Error('A polygon needs geometry.points: at least 3 [x, y] pairs in data units')
    const list = pts as [number, number][]
    const xs = await toScale(
      engine,
      dx,
      list.map((p) => p[0]),
    )
    const ys = await toScale(
      engine,
      dy,
      list.map((p) => p[1]),
    )
    return { kind: 'polygon', points: xs.map((x, i) => [x as number, ys[i] as number]) }
  }
  const x = (await toScale(engine, dx, bounds(g.x, 'x'))) as Bounds
  const y = (await toScale(engine, dy, bounds(g.y, 'y'))) as Bounds
  if (kind === 'rectangle') return { kind: 'rect', x, y }
  if (x[0] === null || x[1] === null || y[0] === null || y[1] === null)
    throw new Error('An ellipse needs all four sides of the box around it')
  return {
    kind: 'ellipse',
    cx: (x[0] + x[1]) / 2,
    cy: (y[0] + y[1]) / 2,
    a: Math.max(1e-9, Math.abs(x[1] - x[0]) / 2),
    b: Math.max(1e-9, Math.abs(y[1] - y[0]) / 2),
    angle: 0,
  }
}

const NAMES = { rect: 'rectangle', range: 'range', polygon: 'polygon', ellipse: 'ellipse' } as const
export const shapeName = (s: Shape): ShapeName | 'boolean' =>
  s.kind === 'boolean' ? 'boolean' : NAMES[s.kind]

/** Four significant digits: more than a gate needs. */
export const short = (v: number): number => Number(v.toPrecision(4))

/** Geometry of a shape in data units, as `toShape` takes it. Null: open, or beyond the axis. */
export async function fromShape(
  engine: Engine,
  dims: Dim[],
  s: Shape,
): Promise<Record<string, unknown>> {
  const back = async (i: 0 | 1, vals: (number | null)[]): Promise<(number | null)[]> => {
    const d = dims[i]
    const near = vals.filter((v): v is number => v !== null && !isFar(v))
    if (!d || near.length === 0) return vals.map(() => null)
    const conv = await engine.convert(d.transform, near, true)
    let k = 0
    return vals.map((v) => {
      if (v === null || isFar(v)) return null
      const r = conv[k++] as number
      return Number.isFinite(r) && Math.abs(r) < FAR ? short(r) : null
    })
  }
  switch (s.kind) {
    case 'rect':
      return { x: await back(0, s.x), y: await back(1, s.y) }
    case 'range':
      return { x: await back(0, s.x) }
    case 'polygon': {
      const xs = await back(
        0,
        s.points.map((p) => p[0]),
      )
      const ys = await back(
        1,
        s.points.map((p) => p[1]),
      )
      return { points: xs.map((x, i) => [x, ys[i] ?? null]) }
    }
    case 'ellipse': {
      const c = Math.cos(s.angle)
      const n = Math.sin(s.angle)
      const w = Math.hypot(s.a * c, s.b * n)
      const h = Math.hypot(s.a * n, s.b * c)
      return {
        x: await back(0, [s.cx - w, s.cx + w]),
        y: await back(1, [s.cy - h, s.cy + h]),
        ...(s.angle ? { tilted: true } : {}),
      }
    }
    case 'boolean':
      return {}
  }
}

/** Peaks and the dips between them in a histogram (indices of bins), after light smoothing. */
export function peaksAndDips(counts: ArrayLike<number>): { peaks: number[]; dips: number[] } {
  const n = counts.length
  const s = Array.from({ length: n }, (_, i) => {
    let sum = 0
    let w = 0
    for (let k = -3; k <= 3; k++) {
      const v = counts[i + k]
      if (v === undefined) continue
      const g = Math.exp(-(k * k) / 4.5)
      sum += g * v
      w += g
    }
    return sum / w
  })
  const top = Math.max(...s, 0)
  if (top <= 0) return { peaks: [], dips: [] }
  const at = (i: number) => s[i] as number
  const lowest = (a: number, b: number) => {
    let m = a
    for (let i = a; i <= b; i++) if (at(i) < at(m)) m = i
    return m
  }
  const peaks: number[] = []
  for (let i = 0; i < n; i++) {
    const rises = i === 0 || at(i) > at(i - 1)
    const falls = i === n - 1 || at(i) >= at(i + 1)
    if (!rises || !falls || at(i) < top * 0.02) continue
    const last = peaks.at(-1)
    if (last === undefined) {
      peaks.push(i)
      continue
    }
    // two maxima are two peaks only when the dip between them is clear of both
    const dip = at(lowest(last, i))
    if (Math.min(at(last), at(i)) - dip >= Math.max(top * 0.02, 0.15 * Math.min(at(last), at(i))))
      peaks.push(i)
    else if (at(i) > at(last)) peaks[peaks.length - 1] = i
  }
  const dips = peaks.slice(1).map((p, k) => lowest(peaks[k] as number, p))
  return { peaks, dips }
}
