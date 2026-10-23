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
      // Step past the box we hit, downward first, upward when that leaves the plot.
      const down = other.y + (other.h + b.h) / 2 + 1 - b.y
      const up = other.y - (other.h + b.h) / 2 - 1 - b.y
      dy = b.y + down <= bottom ? down : b.y + up >= top ? up : down
    }
    out[b.id] = dy
    placed.push({ ...b, y: b.y + dy })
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
