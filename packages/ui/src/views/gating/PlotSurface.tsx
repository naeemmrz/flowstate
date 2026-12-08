import {
  contourLoops,
  contourOutliers,
  contourPlan,
  contourSegments,
  densityImage,
  densityScaleMax,
  drawDensityMarkers,
  drawDensityPoints,
  drawPointMarkers,
  type EdgeClamp,
  edgeClampOf,
  histogramScale,
  layoutTicks,
  type Mapper,
  makeMapper,
  type PlotBox,
  pileLabel,
  smooth2d,
  splatDensityPoints,
  splatPoints,
} from '@flowstate/plot-engine'
import type { Dim } from '@flowstate/schemas'
import { type ContourOptions, resolveContour } from '@flowstate/state'
import { useAtomValue } from 'jotai'
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { contourColors, contourFillAlpha } from '../../export/colormaps'
import { densityColorMap, densityLut, useSettings } from '../../shell/settings'
import { DOT_SIZE_DEFAULT, pointShapeAtom } from './atoms'
import { ChannelMapActions } from './ChannelMap'
import { beyondAxis, capEdgePiles, type FullExtent, lackText } from './lib'
import { SignedName } from './SignedName'
import { Slicer, splatDensityPointsSliced, splatPointsSliced } from './sliced'
import { type AxisState, axesKeyOf, type PlotData, type PlotKindLite } from './usePlotData'

export const MARGIN = { left: 66, right: 18, top: 14, bottom: 50 }

/** Above this many events, points are written straight into pixels instead of canvas paths. */
const SPLAT_MIN = 50_000
/** Above this many events a plot is drawn in time slices (no task over a few tens of ms). */
const SLICED_MIN = 100_000

/** Packed 0xRRGGBB of a CSS colour as the canvas resolves it; null when it has its own alpha. */
function packedColor(ctx: CanvasRenderingContext2D, css: string): number | null {
  ctx.fillStyle = '#000000'
  ctx.fillStyle = css
  const v = String(ctx.fillStyle)
  return /^#[0-9a-f]{6}$/i.test(v) ? Number.parseInt(v.slice(1), 16) : null
}

function cssVar(el: Element, name: string, fallback: string): string {
  const v = getComputedStyle(el).getPropertyValue(name).trim()
  return v || fallback
}

/** Bumps when the theme changes so canvas content (which cannot use CSS variables) repaints. */
function useThemeVersion(): number {
  const [v, setV] = useState(0)
  useEffect(() => {
    const bump = () => setV((x) => x + 1)
    const mo = new MutationObserver(bump)
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', bump)
    return () => {
      mo.disconnect()
      mq.removeEventListener('change', bump)
    }
  }, [])
  return v
}

const unknownParam = (e: string): string | undefined => /unknown parameter "(.+?)"/.exec(e)?.[1]

export interface PlotSurfaceProps {
  x: Dim
  y: Dim | null
  kind: PlotKindLite
  xAxis: AxisState | null
  yAxis: AxisState | null
  data: PlotData | null
  busy: boolean
  error: string | null
  /** Parameters the plotted population needs that this sample lacks. */
  lacking?: readonly string[] | undefined
  /** Sample shown: lets the "no parameter" message offer channel mapping. */
  sampleId?: string | undefined
  /** Warnings about the channels the axes read (ranges, scales or markers that differ). */
  notes?: readonly string[] | undefined
  xControl: ReactNode
  yControl: ReactNode
  /** Rendered inside the SVG (gate overlay); receives the mapper and the HTML host for inline editors. */
  children: (m: Mapper, host: HTMLElement | null) => ReactNode
  onBox?: (box: PlotBox) => void
  /** Plot area fills the whole surface (grid cells) instead of staying square. */
  fill?: boolean
  label?: string
  /** Dot size (CSS px) for dot plots. */
  dotSize?: number
  /** Contour options of the plot (the plot view's `contour`). */
  contour?: ContourOptions | undefined
  /** Axes whose parameter has no finite value at all (see `isFlatParam`). */
  flat?: { x: boolean; y: boolean }
  /** Events of a descendant population drawn over the plot (backgating). */
  backgate?: { points: Float32Array; color: string; name: string } | null
  /** The scales' full extent: events beyond it are never drawn, so the edges count them. */
  full?: FullExtent | undefined
}

/** Events a plot result actually draws: histogram mass or subsampled points. */
export function drawnOf(d: PlotData): number {
  const sum = (a: ArrayLike<number>) => {
    let s = 0
    for (let i = 0; i < a.length; i++) s += a[i] as number
    return s
  }
  if (d.hist1d) return sum(d.hist1d.data)
  if (d.hist2d) return sum(d.hist2d.data)
  let n = 0
  const pts = d.points
  if (pts)
    for (let i = 0; i + 1 < pts.length; i += 2)
      if (Number.isFinite((pts[i] as number) + (pts[i + 1] as number))) n++
  return n
}

interface ClampMark {
  key: string
  x: number
  y: number
  anchor: 'start' | 'middle' | 'end'
  text: string
  tip: string
}

/** Short "6.0% below axis" markers next to the pile bars, with a hint when the scale is log. */
function clampMarks(
  d: PlotData,
  e: {
    low: number
    high: number
    piles2d?: { left: number; right: number; bottom: number; top: number }
  },
  box: PlotBox,
  p: Pick<PlotSurfaceProps, 'x' | 'y'>,
): ClampMark[] {
  const out: ClampMark[] = []
  const short = (n: number, side: 'low' | 'high') =>
    pileLabel(n, d.total, side)
      .replace(' of events', '')
      .replace('below axis minimum', 'below axis')
      .replace('above axis maximum', 'above axis')
  const hint = (t: { transform: { type: string } } | null) =>
    t?.transform.type === 'log'
      ? ' Negative and zero values cannot sit on a log axis: try Logicle.'
      : ' They are not drawn, and a gate that ends at the axis leaves them out (select it to include them).'
  const add = (
    key: string,
    n: number,
    side: 'low' | 'high',
    x: number,
    y: number,
    anchor: ClampMark['anchor'],
    axis: string,
    dim: { transform: { type: string } } | null,
  ) => {
    if (n > 0)
      out.push({
        key,
        x,
        y,
        anchor,
        text: short(n, side),
        tip: `${axis}${pileLabel(n, d.total, side)}.${hint(dim)}`,
      })
  }
  const top = box.y + 13
  if (d.hist1d) {
    add('x-low', e.low, 'low', box.x + 9, top, 'start', '', p.x)
    add('x-high', e.high, 'high', box.x + box.w - 9, top, 'end', '', p.x)
  } else if (e.piles2d) {
    const q = e.piles2d
    // mid-edge positions: the corners hold the quadrant and gate labels
    const mid = box.y + box.h * 0.25
    add('x-low', q.left, 'low', box.x + 9, mid, 'start', 'X: ', p.x)
    add('x-high', q.right, 'high', box.x + box.w - 9, mid, 'end', 'X: ', p.x)
    add('y-low', q.bottom, 'low', box.x + box.w / 2, box.y + box.h - 8, 'middle', 'Y: ', p.y)
    add('y-high', q.top, 'high', box.x + box.w / 2, top, 'middle', 'Y: ', p.y)
  }
  return out
}

/** Canvas density/dots/contours/histogram plus SVG axes; gate overlays plug in as children. */
export function PlotSurface(p: PlotSurfaceProps) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const bgCanvas = useRef<HTMLCanvasElement>(null)
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [size, setSize] = useState({ w: 640, h: 480 })
  const theme = useThemeVersion()
  const shape = useAtomValue(pointShapeAtom)
  const cmap = useSettings((s) => s.colorMap)
  const co = useMemo(() => resolveContour(p.contour), [p.contour])

  useLayoutEffect(() => {
    const el = wrap.current
    if (!el) return
    const measure = () =>
      setSize({ w: Math.max(150, el.clientWidth), h: Math.max(130, el.clientHeight) })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const square = p.y !== null && !p.fill
  const box: PlotBox = useMemo(() => {
    const avW = Math.max(60, size.w - MARGIN.left - MARGIN.right)
    const avH = Math.max(60, size.h - MARGIN.top - MARGIN.bottom)
    // 2-D plots stay square and centred so the whole plot fits the stage (or grid cell) at any shape.
    const side = Math.min(avW, avH)
    return square
      ? {
          x: MARGIN.left + Math.floor((avW - side) / 2),
          y: MARGIN.top + Math.floor((avH - side) / 2),
          w: side,
          h: side,
        }
      : { x: MARGIN.left, y: MARGIN.top, w: avW, h: avH }
  }, [size, square])
  const ready = p.xAxis !== null && p.yAxis !== null
  const mapper = useMemo(
    () => (p.xAxis && p.yAxis ? makeMapper(box, p.xAxis.range, p.yAxis.range) : null),
    [box, p.xAxis, p.yAxis],
  )
  const { onBox } = p
  useEffect(() => onBox?.(box), [box, onBox])

  // --- canvas painting ---
  const axesKey =
    p.xAxis && p.yAxis
      ? axesKeyOf({ x: p.x, y: p.y, kind: p.kind, xr: p.xAxis.range, yr: p.yAxis.range })
      : ''
  const fresh = p.data && p.data.axesKey === axesKey ? p.data : null
  // Events a clamping scale (log) piles at the axis edge: kept out of the scaling, drawn as a marker.
  const full = p.full
  const edges = useMemo((): {
    x: EdgeClamp
    y: EdgeClamp
    low: number
    high: number
    /** 2-D: events piled at each edge (left, right, bottom, top). */
    piles2d?: { left: number; right: number; bottom: number; top: number }
  } => {
    const none = { x: {}, y: {}, low: 0, high: 0 }
    if (!fresh || !mapper) return none
    if (fresh.hist1d) {
      const h = fresh.hist1d
      const x = edgeClampOf(fresh.clampX[0], fresh.clampX[1], mapper.xr, h.bins)
      const s = histogramScale(h.data, x)
      return { x, y: {}, low: s.low, high: s.high }
    }
    const piles2d = { left: 0, right: 0, bottom: 0, top: 0 }
    // events beyond the axis limits (not drawn): counted from the plotted points, scaled up when
    // the points are a subsample of the population
    if (fresh.points && full) {
      const b = beyondAxis(fresh.points, full, { x: mapper.xr, y: mapper.yr })
      const k = b.finite > 0 && fresh.total > b.finite ? fresh.total / b.finite : 1
      piles2d.left += Math.round(b.left * k)
      piles2d.right += Math.round(b.right * k)
      piles2d.bottom += Math.round(b.bottom * k)
      piles2d.top += Math.round(b.top * k)
    }
    if (fresh.hist2d) {
      const h = fresh.hist2d
      const x = edgeClampOf(fresh.clampX[0], fresh.clampX[1], mapper.xr, h.nx)
      const y = edgeClampOf(fresh.clampY[0], fresh.clampY[1], mapper.yr, h.ny)
      for (let iy = 0; iy < h.ny; iy++) {
        if (x.clampedLow) piles2d.left += h.data[iy * h.nx] ?? 0
        if (x.clampedHigh) piles2d.right += h.data[iy * h.nx + h.nx - 1] ?? 0
      }
      for (let ix = 0; ix < h.nx; ix++) {
        if (y.clampedLow) piles2d.bottom += h.data[ix] ?? 0
        if (y.clampedHigh) piles2d.top += h.data[(h.ny - 1) * h.nx + ix] ?? 0
      }
      return { x, y, low: 0, high: 0, piles2d }
    }
    if (fresh.points) return { ...none, piles2d }
    return none
  }, [fresh, mapper, full])

  // Backgating: events of a descendant population over this plot, in that population's colour.
  const bg = p.backgate
  useEffect(() => {
    const c = bgCanvas.current
    if (!c || !mapper) return
    const dpr = window.devicePixelRatio || 1
    c.width = Math.round(box.w * dpr)
    c.height = Math.round(box.h * dpr)
    const ctx = c.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, box.w, box.h)
    c.dataset.points = '0'
    if (!bg || !fresh) return
    const local = makeMapper({ x: 0, y: 0, w: box.w, h: box.h }, mapper.xr, mapper.yr)
    const px: number[] = []
    for (let i = 0; i + 1 < bg.points.length; i += 2) {
      const x = local.px(bg.points[i] as number)
      const y = local.py(bg.points[i + 1] as number)
      if (x >= 0 && x <= box.w && y >= 0 && y <= box.h) px.push(x, y)
    }
    c.dataset.points = String(px.length / 2)
    ctx.globalAlpha = 0.9
    ctx.fillStyle = bg.color
    drawPointMarkers(ctx, px, shape, Math.max(2, (p.dotSize ?? DOT_SIZE_DEFAULT) * 1.15))
    ctx.globalAlpha = 1
  }, [bg, mapper, box, fresh, shape, p.dotSize])

  // biome-ignore lint/correctness/useExhaustiveDependencies: theme bumps force a repaint
  useEffect(() => {
    // Very large point sets are drawn in time slices; a newer draw (or unmount) cancels the run.
    const ctl = new Slicer()
    const draw = () => {
      const c = canvas.current
      const w = wrap.current
      if (!c || !w || !mapper) return
      const dpr = window.devicePixelRatio || 1
      c.width = Math.round(box.w * dpr)
      c.height = Math.round(box.h * dpr)
      const ctx = c.getContext('2d')
      if (!ctx) return
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, box.w, box.h)
      delete c.dataset.contourLevels
      const d = p.data
      if (!d || d.axesKey !== axesKey) return
      const local = makeMapper({ x: 0, y: 0, w: box.w, h: box.h }, mapper.xr, mapper.yr)
      const ink = cssVar(w, '--fs-fg', '#222')
      const accent = cssVar(w, '--fs-accent', '#2563eb')

      // Events a clamping scale piled exactly on an axis edge are counted by the edge marker, not drawn.
      const [cxl, cxh] = d.clampX
      const [cyl, cyh] = d.clampY
      const at = (v: number, c: number | null) => c !== null && Math.abs(v - c) < 1e-6
      const piled = (vx: number, vy: number) =>
        (!!edges.x.clampedLow && at(vx, cxl)) ||
        (!!edges.x.clampedHigh && at(vx, cxh)) ||
        (!!edges.y.clampedLow && at(vy, cyl)) ||
        (!!edges.y.clampedHigh && at(vy, cyh))
      const toPixels = (pts: Float32Array) => {
        const px: number[] = []
        for (let i = 0; i + 1 < pts.length; i += 2) {
          if (piled(pts[i] as number, pts[i + 1] as number)) continue
          const x = local.px(pts[i] as number)
          const y = local.py(pts[i + 1] as number)
          if (x >= 0 && x <= box.w && y >= 0 && y <= box.h) px.push(x, y)
        }
        return px
      }
      /** `toPixels` for very large sets: the same numbers, converted in slices. */
      const toPixelsSliced = async (pts: Float32Array): Promise<Float64Array | null> => {
        const out = new Float64Array(pts.length)
        let n = 0
        const STEP = 32_768
        for (let a = 0; a < pts.length; a += STEP) {
          for (let i = a, e = Math.min(pts.length - 1, a + STEP); i < e; i += 2) {
            if (piled(pts[i] as number, pts[i + 1] as number)) continue
            const x = local.px(pts[i] as number)
            const y = local.py(pts[i + 1] as number)
            if (x >= 0 && x <= box.w && y >= 0 && y <= box.h) {
              out[n++] = x
              out[n++] = y
            }
          }
          if (!(await ctl.tick())) return null
        }
        return out.subarray(0, n)
      }
      const dots = (pts: Float32Array, color: string, size: number, alpha: number) => {
        const packed = pts.length / 2 > SPLAT_MIN ? packedColor(ctx, color) : null
        if (packed !== null) {
          const im = ctx.createImageData(c.width, c.height)
          if (pts.length / 2 > SLICED_MIN) {
            void (async () => {
              const px = await toPixelsSliced(pts)
              if (
                !px ||
                !(await splatPointsSliced(ctl, im, px, dpr, size, shape, () => packed, alpha))
              )
                return
              ctx.putImageData(im, 0, 0)
            })()
            return
          }
          splatPoints(im, toPixels(pts), dpr, size, shape, () => packed, alpha)
          ctx.putImageData(im, 0, 0)
          return
        }
        ctx.globalAlpha = alpha
        ctx.fillStyle = color
        drawPointMarkers(ctx, toPixels(pts), shape, size)
        ctx.globalAlpha = 1
      }

      if (d.hist1d) {
        const h = d.hist1d
        const { counts: s, max } = histogramScale(h.data, edges.x, 2)
        if (max <= 0) return
        ctx.beginPath()
        ctx.moveTo(0, box.h)
        for (let i = 0; i < s.length; i++) {
          ctx.lineTo(
            ((i + 0.5) / s.length) * box.w,
            box.h - ((s[i] as number) / max) * box.h * 0.96,
          )
        }
        ctx.lineTo(box.w, box.h)
        ctx.closePath()
        ctx.globalAlpha = 0.28
        ctx.fillStyle = accent
        ctx.fill()
        ctx.globalAlpha = 1
        ctx.strokeStyle = accent
        ctx.lineWidth = 1.5
        ctx.stroke()
        return
      }
      if (d.hist2d && p.kind === 'density') {
        const h = d.hist2d
        // Edge piles take their neighbours' colour (the pile itself is marked by the axis, not painted hot).
        const sm = smooth2d(capEdgePiles(h.data, h.nx, h.ny, edges.x, edges.y), h.nx, h.ny, 1)
        // Colour range from on-scale bins only, so an edge pile does not flatten the populations.
        const smMax = densityScaleMax(h.data, h.nx, h.ny, edges.x, edges.y, 1)
        const img = densityImage(sm, h.nx, h.ny, smMax, {
          ramp: 'sqrt',
          floor: 0.06,
          lut: densityLut(),
        })
        if (d.points && d.points.length / 2 > SPLAT_MIN) {
          const im = ctx.createImageData(c.width, c.height)
          const all = d.points
          if (all.length / 2 > SLICED_MIN) {
            void (async () => {
              const px = await toPixelsSliced(all)
              if (
                !px ||
                !(await splatDensityPointsSliced(
                  ctl,
                  im,
                  px,
                  dpr,
                  box.w,
                  box.h,
                  img,
                  h.nx,
                  h.ny,
                  shape,
                  p.dotSize ?? DOT_SIZE_DEFAULT,
                ))
              )
                return
              ctx.putImageData(im, 0, 0)
            })()
            return
          }
          splatDensityPoints(
            im,
            toPixels(d.points),
            dpr,
            box.w,
            box.h,
            img,
            h.nx,
            h.ny,
            shape,
            p.dotSize ?? DOT_SIZE_DEFAULT,
          )
          ctx.putImageData(im, 0, 0)
          return
        }
        if (d.points) {
          // Pseudocolour: every drawn event takes the colour of its bin, in the chosen shape and size.
          drawDensityPoints(
            ctx,
            toPixels(d.points),
            box.w,
            box.h,
            img,
            h.nx,
            h.ny,
            shape,
            p.dotSize ?? DOT_SIZE_DEFAULT,
          )
          return
        }
        drawDensityMarkers(
          ctx,
          img,
          h.nx,
          h.ny,
          box.w,
          box.h,
          shape,
          (p.dotSize ?? DOT_SIZE_DEFAULT) / DOT_SIZE_DEFAULT,
        )
        return
      }
      if (d.hist2d && p.kind === 'contour') {
        const h = d.hist2d
        const plan = contourPlan(
          capEdgePiles(h.data, h.nx, h.ny, edges.x, edges.y),
          h.data,
          h.nx,
          h.ny,
          edges.x,
          edges.y,
          { levels: co.contourLevels, smooth: co.contourSmooth },
        )
        const { field: f, levels } = plan
        c.dataset.contourLevels = String(levels.length)
        const colors = contourColors(co.contourColorBy, densityColorMap(), levels.length, ink)
        const gx = (v: number) => ((v + 0.5) / h.nx) * box.w
        const gy = (v: number) => box.h - ((v + 0.5) / h.ny) * box.h
        const lowest = levels[0]
        if (co.contourOutliers && d.points && lowest !== undefined)
          dots(
            contourOutliers(d.points, f, h.nx, h.ny, mapper.xr, mapper.yr, lowest),
            cssVar(w, '--fs-fg-faint', '#999'),
            Math.max(1, (p.dotSize ?? DOT_SIZE_DEFAULT) * 0.6),
            0.6,
          )
        if (co.contourFill) {
          const a = contourFillAlpha(co.contourColorBy, levels.length)
          levels.forEach((lv, i) => {
            ctx.beginPath()
            for (const loop of contourLoops(f, h.nx, h.ny, lv)) {
              ctx.moveTo(gx(loop[0] as number), gy(loop[1] as number))
              for (let k = 2; k + 1 < loop.length; k += 2)
                ctx.lineTo(gx(loop[k] as number), gy(loop[k + 1] as number))
              ctx.closePath()
            }
            ctx.globalAlpha = a
            ctx.fillStyle = colors[i] ?? ink
            ctx.fill('evenodd')
          })
          ctx.globalAlpha = 1
        }
        ctx.lineWidth = co.contourWidth
        ctx.lineCap = 'round'
        levels.forEach((lv, i) => {
          const segs = contourSegments(f, h.nx, h.ny, lv)
          ctx.beginPath()
          for (let k = 0; k < segs.length; k += 4) {
            ctx.moveTo(gx(segs[k] as number), gy(segs[k + 1] as number))
            ctx.lineTo(gx(segs[k + 2] as number), gy(segs[k + 3] as number))
          }
          ctx.strokeStyle = colors[i] ?? ink
          ctx.stroke()
        })
        return
      }
      // Quick tier / dot plots: event subsample.
      if (d.points) {
        dots(
          d.points,
          p.kind === 'dot' ? cssVar(w, '--fs-plot-dot', ink) : cssVar(w, '--fs-fg-faint', '#999'),
          p.kind === 'dot'
            ? (p.dotSize ?? DOT_SIZE_DEFAULT)
            : 1.4 * ((p.dotSize ?? DOT_SIZE_DEFAULT) / DOT_SIZE_DEFAULT),
          p.kind === 'dot' ? 0.55 : 0.5,
        )
      }
    }
    draw()
    return () => {
      ctl.cancelled = true
    }
  }, [p.data, p.kind, p.dotSize, shape, cmap, co, mapper, box, axesKey, theme, edges])

  const xt = p.xAxis
  const yt = p.yAxis
  // Nothing finite to draw on an axis: say so instead of leaving a blank frame with made-up ticks.
  const drawn = useMemo(() => (fresh ? drawnOf(fresh) : -1), [fresh])
  const none = {
    x: !!p.flat?.x && drawn === 0 && !p.busy,
    y: !!p.flat?.y && p.y !== null && drawn === 0 && !p.busy,
  }
  const noneNames = [none.x ? p.x.param : '', none.y ? (p.y?.param ?? '') : ''].filter(Boolean)
  const xTicks =
    mapper && xt && !none.x ? layoutTicks(xt.ticks, mapper.px, xt.range[0], xt.range[1], 38) : []
  const yTicks =
    mapper && yt && !none.y ? layoutTicks(yt.ticks, mapper.py, yt.range[0], yt.range[1], 22) : []

  // every parameter the sample lacks, not only the one the engine stopped at
  const errParam = p.error ? unknownParam(p.error) : undefined
  const errNames: readonly string[] = errParam ? (p.lacking?.length ? p.lacking : [errParam]) : []
  return (
    <figure
      className="fs-g-plot"
      ref={wrap}
      aria-label={p.label ?? 'Plot'}
      data-xrange={p.xAxis ? p.xAxis.range.join(',') : undefined}
      data-yrange={p.yAxis ? p.yAxis.range.join(',') : undefined}
    >
      {p.busy && <div className="fs-g-progress" role="progressbar" aria-label="Updating plot" />}
      <canvas
        ref={canvas}
        className="fs-g-canvas"
        style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
      />
      {bg && fresh && (
        <div className="fs-g-bgnote" data-testid="backgate-note">
          <i style={{ background: bg.color }} />
          <span>
            Backgating: <SignedName name={bg.name} />
          </span>
        </div>
      )}
      <canvas
        ref={bgCanvas}
        className="fs-g-canvas fs-g-backgate"
        data-testid="backgate-canvas"
        style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
      />
      <svg
        className="fs-g-svg"
        width={size.w}
        height={size.h}
        role="img"
        aria-label={p.label ?? 'Plot'}
      >
        <rect x={box.x} y={box.y} width={box.w} height={box.h} className="fs-g-frame" />
        {mapper &&
          xTicks.map((t) => (
            <g key={`x${t.value}`}>
              {t.major && (
                <line x1={t.px} x2={t.px} y1={box.y} y2={box.y + box.h} className="fs-g-grid" />
              )}
              <line
                x1={t.px}
                x2={t.px}
                y1={box.y + box.h}
                y2={box.y + box.h + (t.major ? 6 : 3)}
                className="fs-g-tick"
              />
              {t.labelled && (
                <text
                  x={t.px}
                  y={box.y + box.h + 19}
                  textAnchor="middle"
                  className="fs-g-ticklabel"
                >
                  {t.label}
                </text>
              )}
            </g>
          ))}
        {mapper &&
          yTicks.map((t) => (
            <g key={`y${t.value}`}>
              {t.major && (
                <line x1={box.x} x2={box.x + box.w} y1={t.px} y2={t.px} className="fs-g-grid" />
              )}
              <line
                x1={box.x - (t.major ? 6 : 3)}
                x2={box.x}
                y1={t.px}
                y2={t.px}
                className="fs-g-tick"
              />
              {t.labelled && (
                <text x={box.x - 9} y={t.px + 3.5} textAnchor="end" className="fs-g-ticklabel">
                  {t.label}
                </text>
              )}
            </g>
          ))}
        {none.x && (
          <text
            x={box.x + box.w / 2}
            y={box.y + box.h + 19}
            textAnchor="middle"
            className="fs-g-ticklabel"
            data-testid="no-finite-x"
          >
            No finite values
          </text>
        )}
        {none.y && (
          <text
            x={box.x - 14}
            y={box.y + box.h / 2}
            textAnchor="middle"
            transform={`rotate(-90 ${box.x - 14} ${box.y + box.h / 2})`}
            className="fs-g-ticklabel"
            data-testid="no-finite-y"
          >
            No finite values
          </text>
        )}
        {mapper && p.children(mapper, host)}
        {mapper && fresh?.hist1d && edges.low > 0 && (
          <rect
            x={box.x}
            y={box.y}
            width={4}
            height={box.h}
            className="fs-g-pile"
            data-testid="offscale-low"
            data-tip={pileLabel(edges.low, fresh.total, 'low')}
            aria-label={pileLabel(edges.low, fresh.total, 'low')}
          />
        )}
        {mapper &&
          fresh?.hist2d &&
          edges.piles2d &&
          (
            [
              ['left', box.x, box.y, 4, box.h, 'X', 'low'],
              ['right', box.x + box.w - 4, box.y, 4, box.h, 'X', 'high'],
              ['bottom', box.x, box.y + box.h - 4, box.w, 4, 'Y', 'low'],
              ['top', box.x, box.y, box.w, 4, 'Y', 'high'],
            ] as const
          ).map(([side, x, y, w, h, axis, end]) => {
            const n = edges.piles2d?.[side] ?? 0
            if (n <= 0) return null
            const tip = `${axis}: ${pileLabel(n, fresh.total, end)}`
            return (
              <rect
                key={side}
                x={x}
                y={y}
                width={w}
                height={h}
                className="fs-g-pile"
                data-testid={`offscale-${axis.toLowerCase()}-${end}`}
                data-tip={tip}
                aria-label={tip}
              />
            )
          })}
        {mapper && fresh?.hist1d && edges.high > 0 && (
          <rect
            x={box.x + box.w - 4}
            y={box.y}
            width={4}
            height={box.h}
            className="fs-g-pile"
            data-testid="offscale-high"
            data-tip={pileLabel(edges.high, fresh.total, 'high')}
            aria-label={pileLabel(edges.high, fresh.total, 'high')}
          />
        )}
        {mapper &&
          fresh &&
          clampMarks(fresh, edges, box, p).map((c) => (
            <text
              key={c.key}
              x={c.x}
              y={c.y}
              textAnchor={c.anchor}
              className="fs-g-clamp"
              data-testid={`clamp-${c.key}`}
              data-tip={c.tip}
            >
              {c.text}
              <title>{c.tip}</title>
            </text>
          ))}
      </svg>
      <div className="fs-g-html" ref={setHost} />
      <div
        className="fs-g-axis fs-g-axis-x"
        style={{ left: box.x, width: box.w, top: box.y + box.h + 26 }}
      >
        {p.xControl}
      </div>
      <div
        className="fs-g-axis fs-g-axis-y"
        style={{ left: box.x - MARGIN.left + 2, top: box.y, height: box.h }}
      >
        {p.yControl}
      </div>
      {p.notes && p.notes.length > 0 && !p.error && (
        <div className="fs-g-map-note" data-testid="plot-map-note" role="status">
          {p.notes.map((n) => (
            <div key={n}>{n}</div>
          ))}
        </div>
      )}
      {!ready && !p.error && <div className="fs-g-overlay-msg">Preparing axes…</div>}
      {p.error && (
        <div className="fs-g-overlay-msg fs-g-error">
          {errNames.length > 0
            ? lackText(errNames)
            : p.error.replace(/unknown parameter "(.+?)"/, "This sample has no parameter '$1'")}
          {p.sampleId && errNames.length > 0 && (
            <ChannelMapActions sampleId={p.sampleId} names={errNames} />
          )}
        </div>
      )}
      {noneNames.length > 0 && (
        <div className="fs-g-overlay-msg" data-testid="no-finite" role="status">
          No finite values in {noneNames.join(' or ')}: every event is NaN or infinite.
        </div>
      )}
      {ready && p.lacking && p.lacking.length > 0 && !p.error && (
        <div className="fs-g-overlay-msg fs-g-error" data-testid="plot-lacks-param">
          {lackText(p.lacking)}
          {p.sampleId && <ChannelMapActions sampleId={p.sampleId} names={p.lacking} />}
        </div>
      )}
      {ready &&
        !(p.lacking && p.lacking.length > 0) &&
        p.data &&
        p.data.axesKey === axesKey &&
        p.data.total === 0 &&
        !p.busy && <div className="fs-g-overlay-msg">No events in this population</div>}
    </figure>
  )
}
