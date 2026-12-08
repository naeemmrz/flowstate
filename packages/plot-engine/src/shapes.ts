import type { Shape } from '@flowstate/schemas'
import type { Mapper, Pt } from './mapper'

export const HIT_TOLERANCE = 6

export type Bound = number | null
export type RectShape = Extract<Shape, { kind: 'rect' }>
export type PolygonShape = Extract<Shape, { kind: 'polygon' }>
export type EllipseShape = Extract<Shape, { kind: 'ellipse' }>
export type RangeShape = Extract<Shape, { kind: 'range' }>

export type Hit =
  | { part: 'body' }
  | { part: 'vertex'; index: number }
  | { part: 'edge'; index: number }
  | { part: 'corner'; which: 'ul' | 'ur' | 'lr' | 'll' }
  | { part: 'side'; which: 'n' | 'e' | 's' | 'w' }
  | { part: 'handle'; which: 'a+' | 'a-' | 'b+' | 'b-' | 'rot' }
  | { part: 'bound'; which: 'lo' | 'hi' }

// ---------- primitives ----------

export function pointInPolygon(pt: Pt, poly: readonly Pt[]): boolean {
  let inside = false
  const [x, y] = pt
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i] as Pt
    const [xj, yj] = poly[j] as Pt
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/** Distance from p to segment ab and the closest point on it. */
export function distToSegment(p: Pt, a: Pt, b: Pt): { d: number; at: Pt } {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const l2 = dx * dx + dy * dy
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2))
  const at: Pt = [a[0] + t * dx, a[1] + t * dy]
  return { d: Math.hypot(p[0] - at[0], p[1] - at[1]), at }
}

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1])

// ---------- resolved geometry ----------

/** Rect with open ends resolved against the visible window. `open` flags sides that have no bound. */
export function resolveRect(s: RectShape, m: Mapper) {
  const [xl, xh] = s.x
  const [yl, yh] = s.y
  const x0 = xl ?? Math.min(m.xr[0], m.xr[1])
  const x1 = xh ?? Math.max(m.xr[0], m.xr[1])
  const y0 = yl ?? Math.min(m.yr[0], m.yr[1])
  const y1 = yh ?? Math.max(m.yr[0], m.yr[1])
  return {
    x0,
    x1,
    y0,
    y1,
    open: { w: xl === null, e: xh === null, s: yl === null, n: yh === null },
  }
}

export function ellipseGeometry(s: EllipseShape) {
  const ux: Pt = [Math.cos(s.angle), Math.sin(s.angle)]
  const uy: Pt = [-Math.sin(s.angle), Math.cos(s.angle)]
  return { ux, uy }
}

export function ellipsePolygon(s: EllipseShape, n = 64): Pt[] {
  const { ux, uy } = ellipseGeometry(s)
  const out: Pt[] = []
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2
    const ca = Math.cos(t) * s.a
    const sb = Math.sin(t) * s.b
    out.push([s.cx + ca * ux[0] + sb * uy[0], s.cy + ca * ux[1] + sb * uy[1]])
  }
  return out
}

export function pointInEllipse(pt: Pt, s: EllipseShape): boolean {
  const { ux, uy } = ellipseGeometry(s)
  const dx = pt[0] - s.cx
  const dy = pt[1] - s.cy
  const u = dx * ux[0] + dy * ux[1]
  const v = dx * uy[0] + dy * uy[1]
  return (u * u) / (s.a * s.a) + (v * v) / (s.b * s.b) <= 1
}

/** Handle positions of an ellipse in scale space (the rotation handle sits beyond a+). */
export function ellipseHandles(s: EllipseShape, m: Mapper, rotOffsetPx = 22) {
  const { ux, uy } = ellipseGeometry(s)
  const at = (k: number, u: Pt): Pt => [s.cx + k * u[0], s.cy + k * u[1]]
  const aPlus = at(s.a, ux)
  const aPx = m.toPx(aPlus)
  const cPx = m.toPx([s.cx, s.cy])
  const dir: Pt = [aPx[0] - cPx[0], aPx[1] - cPx[1]]
  const len = Math.hypot(dir[0], dir[1]) || 1
  const rotPx: Pt = [aPx[0] + (dir[0] / len) * rotOffsetPx, aPx[1] + (dir[1] / len) * rotOffsetPx]
  return {
    'a+': aPlus,
    'a-': at(-s.a, ux),
    'b+': at(s.b, uy),
    'b-': at(-s.b, uy),
    rotPx,
    rotFromPx: aPx,
  }
}

// ---------- hit testing (all tolerances in pixels) ----------

export function hitTestShape(
  shape: Shape,
  m: Mapper,
  px: number,
  py: number,
  tol = HIT_TOLERANCE,
): Hit | null {
  const p: Pt = [px, py]
  switch (shape.kind) {
    case 'rect': {
      const r = resolveRect(shape, m)
      const L = m.px(r.x0)
      const R = m.px(r.x1)
      const T = m.py(r.y1)
      const B = m.py(r.y0)
      const corners: [Hit, Pt, boolean][] = [
        [{ part: 'corner', which: 'ul' }, [L, T], !r.open.w && !r.open.n],
        [{ part: 'corner', which: 'ur' }, [R, T], !r.open.e && !r.open.n],
        [{ part: 'corner', which: 'lr' }, [R, B], !r.open.e && !r.open.s],
        [{ part: 'corner', which: 'll' }, [L, B], !r.open.w && !r.open.s],
      ]
      for (const [h, c, ok] of corners) if (ok && dist(p, c) <= tol + 2) return h
      const sides: [Hit, Pt, Pt, boolean][] = [
        [{ part: 'side', which: 'n' }, [L, T], [R, T], !r.open.n],
        [{ part: 'side', which: 'e' }, [R, T], [R, B], !r.open.e],
        [{ part: 'side', which: 's' }, [L, B], [R, B], !r.open.s],
        [{ part: 'side', which: 'w' }, [L, T], [L, B], !r.open.w],
      ]
      for (const [h, a, b, ok] of sides) if (ok && distToSegment(p, a, b).d <= tol) return h
      if (
        px >= Math.min(L, R) &&
        px <= Math.max(L, R) &&
        py >= Math.min(T, B) &&
        py <= Math.max(T, B)
      )
        return { part: 'body' }
      return null
    }
    case 'range': {
      const lo = shape.x[0] ?? Math.min(m.xr[0], m.xr[1])
      const hi = shape.x[1] ?? Math.max(m.xr[0], m.xr[1])
      const a = m.px(lo)
      const b = m.px(hi)
      if (shape.x[0] !== null && Math.abs(px - a) <= tol) return { part: 'bound', which: 'lo' }
      if (shape.x[1] !== null && Math.abs(px - b) <= tol) return { part: 'bound', which: 'hi' }
      if (px >= Math.min(a, b) && px <= Math.max(a, b)) return { part: 'body' }
      return null
    }
    case 'polygon': {
      const pts = shape.points.map((q) => m.toPx(q))
      for (let i = 0; i < pts.length; i++)
        if (dist(p, pts[i] as Pt) <= tol + 2) return { part: 'vertex', index: i }
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i] as Pt
        const b = pts[(i + 1) % pts.length] as Pt
        if (distToSegment(p, a, b).d <= tol) return { part: 'edge', index: i }
      }
      if (pointInPolygon(p, pts)) return { part: 'body' }
      return null
    }
    case 'ellipse': {
      const h = ellipseHandles(shape, m)
      if (dist(p, h.rotPx) <= tol + 2) return { part: 'handle', which: 'rot' }
      for (const which of ['a+', 'a-', 'b+', 'b-'] as const)
        if (dist(p, m.toPx(h[which])) <= tol + 2) return { part: 'handle', which }
      const poly = ellipsePolygon(shape).map((q) => m.toPx(q))
      for (let i = 0; i < poly.length; i++) {
        if (distToSegment(p, poly[i] as Pt, poly[(i + 1) % poly.length] as Pt).d <= tol)
          return { part: 'body' }
      }
      if (pointInPolygon(p, poly)) return { part: 'body' }
      return null
    }
    case 'boolean':
      return null
  }
}

/** Is a pixel point inside (or on) the gate, used for picking among overlapping gates. */
export function containsPx(shape: Shape, m: Mapper, px: number, py: number): boolean {
  return hitTestShape(shape, m, px, py, 0) !== null
}

// ---------- editing ----------

const sorted2 = (a: number, b: number): [number, number] => (a <= b ? [a, b] : [b, a])

/** Insert a vertex after `index` at scale-space point `at`. */
export function insertVertex(shape: PolygonShape, index: number, at: Pt): PolygonShape {
  const points = shape.points.slice()
  points.splice(index + 1, 0, at)
  return { kind: 'polygon', points }
}

export function removeVertex(shape: PolygonShape, index: number): PolygonShape | null {
  if (shape.points.length <= 3) return null
  return { kind: 'polygon', points: shape.points.filter((_, i) => i !== index) }
}

/**
 * New shape for a drag. `start` is the shape when the gesture began and `from`/`to` are scale-space
 * pointer positions, so the result depends only on the gesture start and the current pointer.
 */
export function dragShape(start: Shape, hit: Hit, from: Pt, to: Pt): Shape {
  const dx = to[0] - from[0]
  const dy = to[1] - from[1]
  switch (start.kind) {
    case 'rect': {
      let [x0, x1] = start.x
      let [y0, y1] = start.y
      const shiftN = (v: Bound, d: number): Bound => (v === null ? null : v + d)
      if (hit.part === 'body') {
        x0 = shiftN(x0, dx)
        x1 = shiftN(x1, dx)
        y0 = shiftN(y0, dy)
        y1 = shiftN(y1, dy)
      } else if (hit.part === 'corner') {
        if (hit.which === 'ul' || hit.which === 'll') x0 = shiftN(x0, dx)
        else x1 = shiftN(x1, dx)
        if (hit.which === 'ul' || hit.which === 'ur') y1 = shiftN(y1, dy)
        else y0 = shiftN(y0, dy)
      } else if (hit.part === 'side') {
        if (hit.which === 'w') x0 = shiftN(x0, dx)
        if (hit.which === 'e') x1 = shiftN(x1, dx)
        if (hit.which === 'n') y1 = shiftN(y1, dy)
        if (hit.which === 's') y0 = shiftN(y0, dy)
      }
      const fix = (a: Bound, b: Bound): [Bound, Bound] =>
        a !== null && b !== null && a > b ? [b, a] : [a, b]
      return { kind: 'rect', x: fix(x0, x1), y: fix(y0, y1) }
    }
    case 'range': {
      let [lo, hi] = start.x
      if (hit.part === 'body') {
        lo = lo === null ? null : lo + dx
        hi = hi === null ? null : hi + dx
      } else if (hit.part === 'bound') {
        if (hit.which === 'lo' && lo !== null) lo += dx
        if (hit.which === 'hi' && hi !== null) hi += dx
      }
      if (lo !== null && hi !== null && lo > hi) [lo, hi] = [hi, lo]
      return { kind: 'range', x: [lo, hi] }
    }
    case 'polygon': {
      if (hit.part === 'vertex') {
        const points = start.points.map(
          (p, i): Pt => (i === hit.index ? [p[0] + dx, p[1] + dy] : p),
        )
        return { kind: 'polygon', points }
      }
      if (hit.part === 'body') {
        return { kind: 'polygon', points: start.points.map((p): Pt => [p[0] + dx, p[1] + dy]) }
      }
      return start
    }
    case 'ellipse': {
      const { ux, uy } = ellipseGeometry(start)
      if (hit.part === 'body') return { ...start, cx: start.cx + dx, cy: start.cy + dy }
      if (hit.part === 'handle') {
        const rel: Pt = [to[0] - start.cx, to[1] - start.cy]
        const eps = 1e-9
        if (hit.which === 'a+' || hit.which === 'a-')
          return { ...start, a: Math.max(eps, Math.abs(rel[0] * ux[0] + rel[1] * ux[1])) }
        if (hit.which === 'b+' || hit.which === 'b-')
          return { ...start, b: Math.max(eps, Math.abs(rel[0] * uy[0] + rel[1] * uy[1])) }
        return { ...start, angle: Math.atan2(rel[1], rel[0]) }
      }
      return start
    }
    case 'boolean':
      return start
  }
}

// ---------- creation ----------

export function rectFromDrag(p0: Pt, p1: Pt): RectShape {
  return { kind: 'rect', x: sorted2(p0[0], p1[0]), y: sorted2(p0[1], p1[1]) }
}
export function rangeFromDrag(p0: Pt, p1: Pt): RangeShape {
  return { kind: 'range', x: sorted2(p0[0], p1[0]) }
}
/** Axis-aligned ellipse inscribed in the dragged box. */
export function ellipseFromDrag(p0: Pt, p1: Pt): EllipseShape {
  return {
    kind: 'ellipse',
    cx: (p0[0] + p1[0]) / 2,
    cy: (p0[1] + p1[1]) / 2,
    a: Math.max(1e-9, Math.abs(p1[0] - p0[0]) / 2),
    b: Math.max(1e-9, Math.abs(p1[1] - p0[1]) / 2),
    angle: 0,
  }
}

// ---------- quadrants ----------

/** Quadrant names, clockwise from upper-left. */
export const QUAD_NAMES = ['Q1 (UL)', 'Q2 (UR)', 'Q3 (LR)', 'Q4 (LL)'] as const

/** Four open-ended rects: UL, UR, LR, LL. */
export function quadShapes(xs: number, ys: number): RectShape[] {
  return [
    { kind: 'rect', x: [null, xs], y: [ys, null] },
    { kind: 'rect', x: [xs, null], y: [ys, null] },
    { kind: 'rect', x: [xs, null], y: [null, ys] },
    { kind: 'rect', x: [null, xs], y: [null, ys] },
  ]
}

/** If a shape is a quadrant rect (one open end per axis) return its split position. */
export function quadSplit(s: Shape): { x: number; y: number } | null {
  if (s.kind !== 'rect') return null
  const xOpen = Number(s.x[0] === null) + Number(s.x[1] === null)
  const yOpen = Number(s.y[0] === null) + Number(s.y[1] === null)
  if (xOpen !== 1 || yOpen !== 1) return null
  const x = s.x[0] ?? s.x[1]
  const y = s.y[0] ?? s.y[1]
  return x === null || y === null ? null : { x, y }
}

export type QuadPart = 'center' | 'vline' | 'hline'

export function hitTestQuad(
  split: { x: number; y: number },
  m: Mapper,
  px: number,
  py: number,
  tol = HIT_TOLERANCE,
): QuadPart | null {
  const cx = m.px(split.x)
  const cy = m.py(split.y)
  if (Math.hypot(px - cx, py - cy) <= tol + 3) return 'center'
  const { x, y, w, h } = m.box
  if (Math.abs(px - cx) <= tol && py >= y && py <= y + h) return 'vline'
  if (Math.abs(py - cy) <= tol && px >= x && px <= x + w) return 'hline'
  return null
}

// ---------- labels ----------

/**
 * Pixel anchor (top-centre, just above the shape's pixel bounding box) for a gate label. A gate
 * that reaches the top of the frame is labelled just inside its top edge instead, clear of the
 * handles there.
 */
export function labelAnchor(shape: Shape, m: Mapper): Pt | null {
  const { x, y, w, h } = m.box
  const clampX = (v: number) => Math.min(x + w - 4, Math.max(x + 4, v))
  const clampY = (v: number) => Math.min(y + h - 4, Math.max(y + 12, v))
  const above = (top: number) => (top - 6 < y + 12 ? top + 18 : top - 6)
  switch (shape.kind) {
    case 'rect': {
      const r = resolveRect(shape, m)
      const L = m.px(r.x0)
      const R = m.px(r.x1)
      const T = m.py(r.y1)
      const B = m.py(r.y0)
      const qs = quadSplit(shape)
      if (qs) {
        // Quadrant labels sit inside their own corner of the plot.
        const left = shape.x[0] === null
        const top = shape.y[1] === null
        return [clampX(left ? x + 36 : x + w - 36), clampY(top ? y + 14 : y + h - 8)]
      }
      return [clampX((L + R) / 2), clampY(above(Math.min(T, B)))]
    }
    case 'range': {
      const a = m.px(shape.x[0] ?? m.xr[0])
      const b = m.px(shape.x[1] ?? m.xr[1])
      return [clampX((a + b) / 2), y + 12]
    }
    case 'polygon': {
      const pts = shape.points.map((p) => m.toPx(p))
      const top = Math.min(...pts.map((p) => p[1]))
      const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length
      return [clampX(cx), clampY(above(top))]
    }
    case 'ellipse': {
      const pts = ellipsePolygon(shape).map((p) => m.toPx(p))
      const top = Math.min(...pts.map((p) => p[1]))
      return [clampX(m.px(shape.cx)), clampY(above(top))]
    }
    case 'boolean':
      return null
  }
}

// ---------- coordinate re-expression ----------

/** Polygon form of any 2-D shape, used when its axes are re-transformed (straight edges become polylines). */
export function toPolygon(shape: Shape): PolygonShape | null {
  switch (shape.kind) {
    case 'polygon':
      return shape
    case 'ellipse':
      return { kind: 'polygon', points: ellipsePolygon(shape, 48) }
    case 'rect': {
      const [x0, x1] = shape.x
      const [y0, y1] = shape.y
      if (x0 === null || x1 === null || y0 === null || y1 === null) return null
      return {
        kind: 'polygon',
        points: [
          [x0, y0],
          [x1, y0],
          [x1, y1],
          [x0, y1],
        ],
      }
    }
    default:
      return null
  }
}

/** A shape's extent in pixels (clipped to the plot box), or null for one with no outline. */
export function shapeBoxPx(
  s: Shape,
  m: Mapper,
): { x0: number; x1: number; y0: number; y1: number } | null {
  const pts: Pt[] =
    s.kind === 'rect'
      ? (() => {
          const r = resolveRect(s, m)
          return [
            [m.px(r.x0), m.py(r.y0)],
            [m.px(r.x1), m.py(r.y1)],
          ]
        })()
      : s.kind === 'range'
        ? [
            [m.px(s.x[0] ?? m.xr[0]), m.box.y],
            [m.px(s.x[1] ?? m.xr[1]), m.box.y + m.box.h],
          ]
        : s.kind === 'polygon'
          ? s.points.map((p) => [m.px(p[0]), m.py(p[1])] as Pt)
          : s.kind === 'ellipse'
            ? ellipsePolygon(s, 24).map((p) => [m.px(p[0]), m.py(p[1])] as Pt)
            : []
  if (pts.length === 0) return null
  const cx = (v: number) => Math.min(m.box.x + m.box.w, Math.max(m.box.x, v))
  const cy = (v: number) => Math.min(m.box.y + m.box.h, Math.max(m.box.y, v))
  const xs = pts.map((p) => cx(p[0]))
  const ys = pts.map((p) => cy(p[1]))
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }
}

/**
 * The free stretch [lo, hi] of the band y0..y1 around `x`, from `lo0`..`hi0` (the frame), short of
 * the `others` (other gates' extents) by `gap`. One that covers `x` itself is passed over: a label
 * on overlapping gates sits on it whatever its width.
 */
export function freeSpan(
  x: number,
  band: { y0: number; y1: number },
  lo0: number,
  hi0: number,
  others: readonly { x0: number; x1: number; y0: number; y1: number }[],
  gap = 6,
): [number, number] {
  let lo = lo0
  let hi = hi0
  for (const b of others) {
    if (b.y1 < band.y0 || b.y0 > band.y1) continue
    if (b.x1 <= x) lo = Math.max(lo, b.x1 + gap)
    else if (b.x0 >= x) hi = Math.min(hi, b.x0 - gap)
  }
  return [Math.min(lo, x), Math.max(hi, x)]
}
