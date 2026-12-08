import type { Engine } from '@flowstate/engine'
import type { Dim, Gate, Hist1D, Hist2D, PointsResult, Tick } from '@flowstate/schemas'
import { useEffect, useRef, useState } from 'react'

export type PlotKindLite = 'density' | 'contour' | 'dot' | 'histogram'

export interface PlotRequest {
  engine: Engine
  engineId: string
  x: Dim
  y: Dim | null
  kind: PlotKindLite
  xr: [number, number]
  yr: [number, number]
  gates: Gate[]
  population: string | null
  compVersion: number
  bins: [number, number]
  /** Cap on events drawn as dots. */
  maxPoints: number
}

export interface PlotData {
  /** Identity of the axes/kind this data was computed for; stale data from other axes is never drawn. */
  axesKey: string
  points: Float32Array | null
  total: number
  hist2d: Hist2D | null
  hist1d: Hist1D | null
  /** Scale values the x / y transforms clamp out-of-range raw values to ([low, high], null = no clamp). */
  clampX: Clamp
  clampY: Clamp
}

export type Clamp = [number | null, number | null]
const NO_CLAMP: Clamp = [null, null]

export const axesKeyOf = (r: Pick<PlotRequest, 'x' | 'y' | 'kind' | 'xr' | 'yr'>): string =>
  JSON.stringify([r.x, r.y, r.kind, r.xr, r.yr])

// ---------- result cache ----------
// Event subsamples do not depend on the axis ranges or plot kind, so zooming, switching density /
// dot and coming back to an axis or sample reuse them instead of asking the engine again.

const CACHE_BYTES = 192 * 1024 * 1024
const cache = new Map<string, { value: unknown; bytes: number }>()
let cacheBytes = 0

function cached<T>(key: string, bytes: (v: T) => number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit) {
    cache.delete(key)
    cache.set(key, hit)
    return Promise.resolve(hit.value as T)
  }
  return load().then((value) => {
    const b = bytes(value)
    if (b <= CACHE_BYTES / 4) {
      cache.set(key, { value, bytes: b })
      cacheBytes += b
      for (const [k, e] of cache) {
        if (cacheBytes <= CACHE_BYTES) break
        cache.delete(k)
        cacheBytes -= e.bytes
      }
    }
    return value
  })
}

/** Drop every cached result (tests; samples reloaded under the same engine id). */
export function clearPlotCache(): void {
  cache.clear()
  cacheBytes = 0
}

const clampCache = new Map<string, Promise<Clamp>>()
/** Scale values a transform clamps very low / very high raw values to (log: its floor maps to 0). */
export function clampOf(engine: Engine, dim: Dim): Promise<Clamp> {
  const k = JSON.stringify(dim.transform)
  let p = clampCache.get(k)
  if (!p) {
    p = engine
      .convert(dim.transform, [-1e12, -1e15, 1e12, 1e15], false)
      .then(([a, b, c, d]): Clamp => {
        const same = (u: number | undefined, v: number | undefined) =>
          u !== undefined && v !== undefined && Number.isFinite(u) && u === v ? u : null
        return [same(a, b), same(c, d)]
      })
      .catch(() => NO_CLAMP)
    clampCache.set(k, p)
  }
  return p
}

/**
 * Three-tier plot data: a quick event subsample first, then the full density raster. Newer
 * requests win; responses to superseded requests are dropped. Results are cached (LRU).
 */
export function usePlotData(req: PlotRequest | null): {
  data: PlotData | null
  busy: boolean
  error: string | null
} {
  const [data, setData] = useState<PlotData | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)
  const key = req
    ? JSON.stringify([
        req.engineId,
        req.compVersion,
        req.x,
        req.y,
        req.kind,
        req.xr,
        req.yr,
        req.gates,
        req.population,
        req.bins,
        req.maxPoints,
      ])
    : ''
  const reqRef = useRef(req)
  reqRef.current = req

  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` encodes every request field
  useEffect(() => {
    const r = reqRef.current
    if (!r) return
    const mine = ++seq.current
    setBusy(true)
    const axesKey = axesKeyOf(r)
    const base = [r.engineId, r.compVersion, r.gates, r.population]
    const timer = setTimeout(async () => {
      const alive = () => mine === seq.current
      try {
        const clampX = await clampOf(r.engine, r.x)
        const clampY = r.y ? await clampOf(r.engine, r.y) : NO_CLAMP
        if (r.kind === 'histogram' || r.y === null) {
          const h = await cached(
            JSON.stringify(['h1', ...base, r.x, r.xr, r.bins[0]]),
            (v: Hist1D) => v.data.byteLength,
            () =>
              r.engine.hist1d({
                sample: r.engineId,
                x: r.x,
                range: r.xr,
                bins: r.bins[0],
                gates: r.gates,
                population: r.population,
              }),
          )
          if (alive())
            setData({
              axesKey,
              points: null,
              total: h.count,
              hist2d: null,
              hist1d: h,
              clampX,
              clampY: NO_CLAMP,
            })
        } else {
          const y = r.y
          // Dot and density plots draw events (density colours each by its bin); contours only preview them.
          const cap = r.kind === 'contour' ? 25000 : r.maxPoints
          const pts = await cached(
            JSON.stringify(['pts', ...base, r.x, y, cap]),
            (v: PointsResult) => v.data.byteLength,
            () =>
              r.engine.points({
                sample: r.engineId,
                x: r.x,
                y,
                gates: r.gates,
                population: r.population,
                max_points: cap,
                seed: 42,
              }),
          )
          if (!alive()) return
          const quick = { axesKey, points: pts.data, hist1d: null, clampX, clampY }
          if (r.kind === 'dot') {
            setData({ ...quick, total: pts.total, hist2d: null })
          } else {
            const k2 = JSON.stringify(['h2', ...base, r.x, y, r.xr, r.yr, r.bins])
            if (!cache.has(k2)) setData({ ...quick, total: pts.total, hist2d: null })
            const h = await cached(
              k2,
              (v: Hist2D) => v.data.byteLength,
              () =>
                r.engine.hist2d({
                  sample: r.engineId,
                  x: r.x,
                  y,
                  x_range: r.xr,
                  y_range: r.yr,
                  bins: r.bins,
                  gates: r.gates,
                  population: r.population,
                }),
            )
            if (alive()) setData({ ...quick, total: h.count, hist2d: h })
          }
        }
        if (alive()) setError(null)
      } catch (e) {
        if (alive()) setError(e instanceof Error ? e.message : String(e))
      } finally {
        if (alive()) setBusy(false)
      }
    }, 12)
    return () => clearTimeout(timer)
  }, [key])

  return { data, busy, error }
}

export interface AxisState {
  range: [number, number]
  ticks: Tick[]
}

/** Display range and ticks of one axis (engine-provided; custom ranges re-tick). `null` until known. */
export function useAxis(
  engine: Engine | null,
  dim: Dim | null,
  paramRange: number,
  override: [number, number] | null,
): AxisState | null {
  const [state, setState] = useState<{ key: string; base: string; axis: AxisState } | null>(null)
  const key = dim ? JSON.stringify([dim.transform, paramRange, override]) : ''
  // Same scale, another window (zoom, pan): the axis shown keeps its place until the new one is
  // ready, so the plot is never taken down mid-drag.
  const base = dim ? JSON.stringify([dim.transform, paramRange]) : ''
  const latest = useRef({ dim, paramRange, override, base })
  latest.current = { dim, paramRange, override, base }
  useEffect(() => {
    const { dim: d, paramRange: pr, override: ov, base: b } = latest.current
    if (!engine || !d || key === '') return
    let live = true
    const p = ov
      ? engine.axisTicks(d.transform, ov).then((ticks): AxisState => ({ range: ov, ticks }))
      : engine
          .axisInfo(d.transform, pr)
          .then((i): AxisState => ({ range: i.default_range, ticks: i.ticks }))
    // a window passed over during a drag still shows while the next one loads (answers come in order)
    void p
      .then((axis) => (live || latest.current.base === b) && setState({ key, base: b, axis }))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [engine, key])
  return state && (state.key === key || (base !== '' && state.base === base)) ? state.axis : null
}

/**
 * The scale's full extent of one axis (scale units): the transform's default range, or for a
 * derived parameter (embedding, PC) the range its values span. `null` until known.
 */
export function useFullRange(
  engine: Engine | null,
  dim: Dim | null,
  paramRange: number,
  derived: [number, number] | null,
): [number, number] | null {
  const [state, setState] = useState<{ key: string; range: [number, number] } | null>(null)
  const key = dim ? JSON.stringify([dim.transform, paramRange, derived]) : ''
  const latest = useRef({ dim, paramRange })
  latest.current = { dim, paramRange }
  useEffect(() => {
    const { dim: d, paramRange: pr } = latest.current
    if (!engine || !d || key === '' || derived) return
    let live = true
    void engine
      .axisInfo(d.transform, pr)
      .then((i) => live && setState({ key, range: i.default_range }))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [engine, key, derived])
  if (derived) return derived
  return state && state.key === key ? state.range : null
}

/** Percent-of-max axis for histograms (no engine call needed). */
export const HIST_AXIS: AxisState = {
  range: [0, 1],
  ticks: [0, 0.25, 0.5, 0.75, 1].map((v) => ({ value: v, label: `${v * 100}`, major: true })),
}
