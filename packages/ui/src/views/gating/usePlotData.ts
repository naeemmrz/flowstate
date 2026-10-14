import type { Engine } from '@flowstate/engine'
import type { Dim, Gate, Hist1D, Hist2D, Tick } from '@flowstate/schemas'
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
}

export const axesKeyOf = (r: Pick<PlotRequest, 'x' | 'y' | 'kind' | 'xr' | 'yr'>): string =>
  JSON.stringify([r.x, r.y, r.kind, r.xr, r.yr])

/**
 * Three-tier plot data: a quick event subsample first, then the full density raster. Newer
 * requests win; responses to superseded requests are dropped.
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
    const timer = setTimeout(async () => {
      const alive = () => mine === seq.current
      try {
        if (r.kind === 'histogram' || r.y === null) {
          const h = await r.engine.hist1d({
            sample: r.engineId,
            x: r.x,
            range: r.xr,
            bins: r.bins[0],
            gates: r.gates,
            population: r.population,
          })
          if (alive()) setData({ axesKey, points: null, total: h.count, hist2d: null, hist1d: h })
        } else {
          const pts = await r.engine.points({
            sample: r.engineId,
            x: r.x,
            y: r.y,
            gates: r.gates,
            population: r.population,
            // Dot and density plots draw events (density colours each by its bin); contours only preview them.
            max_points: r.kind === 'contour' ? 25000 : r.maxPoints,
            seed: 42,
          })
          if (!alive()) return
          setData({ axesKey, points: pts.data, total: pts.total, hist2d: null, hist1d: null })
          if (r.kind !== 'dot') {
            const h = await r.engine.hist2d({
              sample: r.engineId,
              x: r.x,
              y: r.y,
              x_range: r.xr,
              y_range: r.yr,
              bins: r.bins,
              gates: r.gates,
              population: r.population,
            })
            if (alive())
              setData({ axesKey, points: pts.data, total: h.count, hist2d: h, hist1d: null })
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
  const [state, setState] = useState<{ key: string; axis: AxisState } | null>(null)
  const key = dim ? JSON.stringify([dim.transform, paramRange, override]) : ''
  const latest = useRef({ dim, paramRange, override })
  latest.current = { dim, paramRange, override }
  useEffect(() => {
    const { dim: d, paramRange: pr, override: ov } = latest.current
    if (!engine || !d || key === '') return
    let live = true
    const p = ov
      ? engine.axisTicks(d.transform, ov).then((ticks): AxisState => ({ range: ov, ticks }))
      : engine
          .axisInfo(d.transform, pr)
          .then((i): AxisState => ({ range: i.default_range, ticks: i.ticks }))
    void p.then((axis) => live && setState({ key, axis })).catch(() => undefined)
    return () => {
      live = false
    }
  }, [engine, key])
  return state && state.key === key ? state.axis : null
}

/** Percent-of-max axis for histograms (no engine call needed). */
export const HIST_AXIS: AxisState = {
  range: [0, 1],
  ticks: [0, 0.25, 0.5, 0.75, 1].map((v) => ({ value: v, label: `${v * 100}`, major: true })),
}
