import { contourLevels, gaussianBlur2d, smooth1d, smooth2d } from './density'

/**
 * Off-scale handling. A scale that clamps (log maps every value at or below its floor to the axis
 * minimum) piles those events into the edge bin. The pile is drawn as an edge marker and kept out
 * of the y scaling / colour range so the on-scale distribution stays readable.
 */
export interface EdgeClamp {
  /** The first (lowest) bin holds events clamped at the axis minimum. */
  clampedLow?: boolean
  /** The last bin holds events clamped at the axis maximum. */
  clampedHigh?: boolean
}

export interface HistogramScale {
  /** Counts with the clamped edge bins emptied, smoothed when asked. */
  counts: Float32Array
  /** Peak of `counts` (on-scale bins only); 0 when nothing is on scale. */
  max: number
  /** Events piled at the low / high edge (0 when that edge is not clamped). */
  low: number
  high: number
}

/** Y scaling of a 1-D histogram from its on-scale bins. `smooth` = binomial smoothing passes. */
export function histogramScale(
  bins: ArrayLike<number>,
  clamp: EdgeClamp = {},
  smooth = 0,
): HistogramScale {
  const raw = Float32Array.from(bins)
  const n = raw.length
  let low = 0
  let high = 0
  if (n > 0 && clamp.clampedLow) {
    low = raw[0] ?? 0
    raw[0] = 0
  }
  if (n > 1 && clamp.clampedHigh) {
    high = raw[n - 1] ?? 0
    raw[n - 1] = 0
  }
  const counts = smooth > 0 ? smooth1d(raw, smooth) : raw
  let max = 0
  for (const v of counts) if (v > max) max = v
  return { counts, max, low, high }
}

/**
 * Peak of a 2-D raster (row-major, iy = 0 at the bottom) ignoring the edge columns / rows that hold
 * clamped events, so a corner pile does not wash out the colour of the populations.
 */
export function onScaleMax(
  data: ArrayLike<number>,
  nx: number,
  ny: number,
  x: EdgeClamp = {},
  y: EdgeClamp = {},
): number {
  const x0 = x.clampedLow ? 1 : 0
  const x1 = x.clampedHigh ? nx - 1 : nx
  const y0 = y.clampedLow ? 1 : 0
  const y1 = y.clampedHigh ? ny - 1 : ny
  let max = 0
  for (let iy = y0; iy < y1; iy++) {
    for (let ix = x0; ix < x1; ix++) {
      const v = data[iy * nx + ix] ?? 0
      if (v > max) max = v
    }
  }
  return max
}

/**
 * Colour-scale maximum for a smoothed 2-D histogram that ignores clamped edge piles. The pile bins
 * are emptied before smoothing (as `histogramScale` does in 1-D) so the pile cannot leak into its
 * neighbours and set the range. Falls back to the plain smoothed maximum when nothing is on scale.
 */
export function densityScaleMax(
  raw: ArrayLike<number>,
  nx: number,
  ny: number,
  x: EdgeClamp = {},
  y: EdgeClamp = {},
  passes = 1,
): number {
  const clean = Float32Array.from(raw)
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const edge =
        (x.clampedLow && ix === 0) ||
        (x.clampedHigh && ix === nx - 1) ||
        (y.clampedLow && iy === 0) ||
        (y.clampedHigh && iy === ny - 1)
      if (edge) clean[iy * nx + ix] = 0
    }
  }
  const max = onScaleMax(smooth2d(clean, nx, ny, passes), nx, ny)
  return max > 0 ? max : onScaleMax(smooth2d(raw, nx, ny, passes), nx, ny)
}

/**
 * Which edge bins of an axis hold clamped events, given the scale values the transform clamps to
 * (`null` when it does not clamp on that side), the axis range and the bin count.
 */
export function edgeClampOf(
  clampLo: number | null,
  clampHi: number | null,
  range: [number, number],
  bins: number,
): EdgeClamp {
  const w = (range[1] - range[0]) / Math.max(1, bins)
  const inFirst = clampLo !== null && clampLo >= range[0] && clampLo < range[0] + w
  const inLast = clampHi !== null && clampHi <= range[1] && clampHi > range[1] - w
  return { clampedLow: inFirst, clampedHigh: inLast }
}

/** "12% of events below axis minimum"-style wording for a pile. */
export function pileLabel(n: number, total: number, side: 'low' | 'high'): string {
  const p = total > 0 ? (100 * n) / total : 0
  const pct = p >= 10 || p === 0 ? p.toFixed(0) : p >= 1 ? p.toFixed(1) : p.toPrecision(1)
  return `${pct}% of events ${side === 'low' ? 'below axis minimum' : 'above axis maximum'}`
}

export interface LabelBox {
  id: string
  x: number
  y: number
  w: number
  h: number
  /** Step upward first (a label above its gate, which stepping down would put on the outline). */
  up?: boolean
}

/**
 * Nudge label boxes (centred on x, baseline-ish y) apart vertically so none overlap; earlier boxes
 * keep their place. Returns the y offset per id. Boxes stay within [top, bottom].
 */
export function nudgeLabels(
  boxes: LabelBox[],
  top = Number.NEGATIVE_INFINITY,
  bottom = Number.POSITIVE_INFINITY,
): Record<string, number> {
  const placed: LabelBox[] = []
  const out: Record<string, number> = {}
  const hits = (a: LabelBox, b: LabelBox) =>
    Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.y - b.y) < (a.h + b.h) / 2
  for (const b of boxes) {
    let dy = 0
    for (let tries = 0; tries < 12; tries++) {
      const cand = { ...b, y: b.y + dy }
      const other = placed.find((p) => hits(cand, p))
      if (!other) break
      // Step past the box we hit, downward first (upward for `up` boxes), the other way when that
      // leaves the plot.
      const down = other.y + (other.h + b.h) / 2 + 1 - b.y
      const up = other.y - (other.h + b.h) / 2 - 1 - b.y
      if (b.up) dy = b.y + up >= top ? up : b.y + down <= bottom ? down : up
      else dy = b.y + down <= bottom ? down : b.y + up >= top ? up : down
    }
    out[b.id] = dy
    placed.push({ ...b, y: b.y + dy })
  }
  return out
}

/**
 * Spread label boxes (centred on x, baseline-ish y) apart so none overlap, as `nudgeLabels` but
 * searching every spot next to a placed box, so a box between two others never ends on either,
 * and moving a box sideways up to its `slide` when that is the shorter way; earlier boxes keep
 * their place. Returns the offset per id. Boxes stay within [top, bottom] (centres) and
 * [left, right] (edges) when a clear spot is there; else the clear spot nearest them; else the one
 * overlapping least.
 */
export function spreadLabels(
  boxes: (LabelBox & { slide?: number })[],
  bounds: { top?: number; bottom?: number; left?: number; right?: number } = {},
): Record<string, { dx: number; dy: number }> {
  const top = bounds.top ?? Number.NEGATIVE_INFINITY
  const bottom = bounds.bottom ?? Number.POSITIVE_INFINITY
  const left = bounds.left ?? Number.NEGATIVE_INFINITY
  const right = bounds.right ?? Number.POSITIVE_INFINITY
  const placed: LabelBox[] = []
  const out: Record<string, { dx: number; dy: number }> = {}
  const overlap = (a: LabelBox, b: LabelBox) => {
    const ox = (a.w + b.w) / 2 - Math.abs(a.x - b.x)
    const oy = (a.h + b.h) / 2 - Math.abs(a.y - b.y)
    return ox > 0 && oy > 0 ? ox * oy : 0
  }
  const less = (a: number[], c: number[]) => {
    for (const [i, v] of a.entries()) if (v !== c[i]) return v < (c[i] as number)
    return false
  }
  for (const b of boxes) {
    // Where it is, or just above, below or beside a box already placed. A step the other way
    // (down for `up` boxes) counts triple.
    const dys = [0]
    const dxs = [0]
    for (const p of placed) {
      dys.push(p.y - (p.h + b.h) / 2 - 1 - b.y, p.y + (p.h + b.h) / 2 + 1 - b.y)
      for (const d of [p.x - (p.w + b.w) / 2 - 1 - b.x, p.x + (p.w + b.w) / 2 + 1 - b.x])
        if (Math.abs(d) <= (b.slide ?? 0)) dxs.push(d)
    }
    const cost = (dx: number, dy: number) =>
      Math.abs(dx) + Math.abs(dy) * (dy > 0 === !!b.up && dy !== 0 ? 3 : 1)
    // clear and inside the bounds; else clear and least far outside them; else overlapping least
    const rank = (dx: number, dy: number) => {
      const c = { ...b, x: b.x + dx, y: b.y + dy }
      const bad = placed.reduce((s, p) => s + overlap(c, p), 0)
      const outside = Math.max(
        0,
        top - c.y,
        c.y - bottom,
        left - (c.x - c.w / 2),
        c.x + c.w / 2 - right,
      )
      return [bad > 0 ? 1 : 0, outside, bad, cost(dx, dy)]
    }
    let at = { dx: 0, dy: 0 }
    let best = rank(0, 0)
    for (const dx of dxs)
      for (const dy of dys) {
        const r = rank(dx, dy)
        if (less(r, best)) {
          at = { dx, dy }
          best = r
        }
      }
    out[b.id] = at
    placed.push({ ...b, x: b.x + at.dx, y: b.y + at.dy })
  }
  return out
}

/**
 * Contour field and levels: `capped` (edge piles already limited) blurred by `smooth` bins, with
 * `levels` log-spaced levels up to the on-scale peak of `raw` blurred the same way.
 */
export function contourPlan(
  capped: ArrayLike<number>,
  raw: ArrayLike<number>,
  nx: number,
  ny: number,
  x: EdgeClamp,
  y: EdgeClamp,
  opts: { levels: number; smooth: number },
): { field: Float32Array; levels: number[] } {
  const field = gaussianBlur2d(capped, nx, ny, opts.smooth)
  const clean = Float32Array.from(raw)
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const edge =
        (x.clampedLow && ix === 0) ||
        (x.clampedHigh && ix === nx - 1) ||
        (y.clampedLow && iy === 0) ||
        (y.clampedHigh && iy === ny - 1)
      if (edge) clean[iy * nx + ix] = 0
    }
  }
  let max = onScaleMax(gaussianBlur2d(clean, nx, ny, opts.smooth), nx, ny)
  if (!(max > 0)) max = onScaleMax(gaussianBlur2d(raw, nx, ny, opts.smooth), nx, ny)
  return { field, levels: contourLevels(max, Math.round(opts.levels)) }
}
