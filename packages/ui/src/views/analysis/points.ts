import type { Engine } from '@flowstate/engine'
import type { Dim, Gate } from '@flowstate/schemas'

export interface PointCloud {
  x: Float32Array
  y: Float32Array
  /** Colour values (scale space), aligned row-for-row with x/y. */
  c: Float32Array | null
  /** Index into the loaded sample list for every point. */
  sample: Uint16Array
  total: number
}

export interface PointSource {
  eid: string
}

/** Gate that keeps only events where every plotted dimension is finite (derived columns are NaN outside the fit). */
export function finiteGate(dims: Dim[]): Gate {
  const big = 1e30
  return dims.length >= 2
    ? {
        id: '__finite',
        name: 'finite',
        parent: null,
        dims: dims.slice(0, 2),
        shape: { kind: 'rect', x: [-big, big], y: [-big, big] },
      }
    : {
        id: '__finite',
        name: 'finite',
        parent: null,
        dims: dims.slice(0, 1),
        shape: { kind: 'range', x: [-big, big] },
      }
}

/**
 * Fetch x/y (and optionally a colour dimension) for the same deterministic subsample of events:
 * both calls use the identical member set and seed, so rows align.
 */
export async function loadCloud(
  engine: Engine,
  sources: PointSource[],
  x: Dim,
  y: Dim,
  colour: Dim | null,
  maxPoints: number,
  seed: number,
): Promise<PointCloud> {
  const per = Math.max(1, Math.floor(maxPoints / Math.max(1, sources.length)))
  const gates = [finiteGate([x, y])]
  const parts: { xy: Float32Array; c: Float32Array | null; n: number }[] = []
  let total = 0
  for (const s of sources) {
    const base = { sample: s.eid, gates, population: '__finite', max_points: per, seed }
    const xy = await engine.points({ ...base, x, y })
    total += xy.total
    let c: Float32Array | null = null
    if (colour) {
      const cc = await engine.points({ ...base, x: colour, y: colour })
      c = new Float32Array(cc.n)
      for (let i = 0; i < cc.n; i++) c[i] = cc.data[i * 2] ?? Number.NaN
    }
    parts.push({ xy: xy.data, c, n: xy.n })
  }
  return concatClouds(parts, total)
}

export function concatClouds(
  parts: { xy: Float32Array; c: Float32Array | null; n: number }[],
  total: number,
): PointCloud {
  const n = parts.reduce((a, p) => a + p.n, 0)
  const x = new Float32Array(n)
  const y = new Float32Array(n)
  const sample = new Uint16Array(n)
  const hasC = parts.some((p) => p.c)
  const c = hasC ? new Float32Array(n).fill(Number.NaN) : null
  let o = 0
  parts.forEach((p, si) => {
    for (let i = 0; i < p.n; i++) {
      x[o + i] = p.xy[i * 2] ?? Number.NaN
      y[o + i] = p.xy[i * 2 + 1] ?? Number.NaN
      sample[o + i] = si
      if (c && p.c) c[o + i] = p.c[i] ?? Number.NaN
    }
    o += p.n
  })
  return { x, y, c, sample, total }
}

/** Padded finite extent of a column, using robust percentiles so outliers don't squash the plot. */
export function dataRange(v: Float32Array, pad = 0.04): [number, number] {
  const f: number[] = []
  for (const a of v) if (Number.isFinite(a)) f.push(a)
  if (f.length === 0) return [0, 1]
  f.sort((a, b) => a - b)
  const q = (p: number) =>
    f[Math.min(f.length - 1, Math.max(0, Math.round(p * (f.length - 1))))] as number
  let lo = q(0.0005)
  let hi = q(0.9995)
  if (!(hi > lo)) {
    lo -= 0.5
    hi += 0.5
  }
  const d = (hi - lo) * pad
  return [lo - d, hi + d]
}

/** Robust colour range for a continuous column. */
export function colourRange(c: Float32Array): [number, number] {
  const f: number[] = []
  for (const a of c) if (Number.isFinite(a)) f.push(a)
  if (f.length === 0) return [0, 1]
  f.sort((a, b) => a - b)
  const lo = f[Math.floor(0.01 * (f.length - 1))] as number
  const hi = f[Math.ceil(0.99 * (f.length - 1))] as number
  return hi > lo ? [lo, hi] : [lo, lo + 1]
}
