import {
  contourLevels,
  contourSegments,
  densityImage,
  drawDensityMarkers,
  drawDensityPoints,
  drawPointMarkers,
  layoutTicks,
  type Mapper,
  makeMapper,
  type PlotBox,
  smooth1d,
  smooth2d,
} from '@flowstate/plot-engine'
import type { Dim } from '@flowstate/schemas'
import { useAtomValue } from 'jotai'
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { densityLut, useSettings } from '../../shell/settings'
import { DOT_SIZE_DEFAULT, pointShapeAtom } from './atoms'
import { type AxisState, axesKeyOf, type PlotData, type PlotKindLite } from './usePlotData'

export const MARGIN = { left: 66, right: 18, top: 14, bottom: 50 }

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

export interface PlotSurfaceProps {
  x: Dim
  y: Dim | null
  kind: PlotKindLite
  xAxis: AxisState | null
  yAxis: AxisState | null
  data: PlotData | null
  busy: boolean
  error: string | null
  xControl: ReactNode
  yControl: ReactNode
  /** Rendered inside the SVG (gate overlay); receives the mapper and the HTML host for inline editors. */
  children: (m: Mapper, host: HTMLElement | null) => ReactNode
  onBox?: (box: PlotBox) => void
  label?: string
  /** Dot size (CSS px) for dot plots. */
  dotSize?: number
}

/** Canvas density/dots/contours/histogram plus SVG axes; gate overlays plug in as children. */
export function PlotSurface(p: PlotSurfaceProps) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [size, setSize] = useState({ w: 640, h: 480 })
  const theme = useThemeVersion()
  const shape = useAtomValue(pointShapeAtom)
  const cmap = useSettings((s) => s.colorMap)

  useLayoutEffect(() => {
    const el = wrap.current
    if (!el) return
    const measure = () =>
      setSize({ w: Math.max(240, el.clientWidth), h: Math.max(200, el.clientHeight) })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const square = p.y !== null
  const box: PlotBox = useMemo(() => {
    const avW = Math.max(60, size.w - MARGIN.left - MARGIN.right)
    const avH = Math.max(60, size.h - MARGIN.top - MARGIN.bottom)
    // 2-D plots stay square and centred so the whole plot fits the stage at any window shape.
    const side = Math.min(avW, avH)
    return square
      ? { x: MARGIN.left + Math.floor((avW - side) / 2), y: MARGIN.top, w: side, h: side }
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: theme bumps force a repaint
  useEffect(() => {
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
    const d = p.data
    if (!d || d.axesKey !== axesKey) return
    const local = makeMapper({ x: 0, y: 0, w: box.w, h: box.h }, mapper.xr, mapper.yr)
    const ink = cssVar(w, '--fs-fg', '#222')
    const accent = cssVar(w, '--fs-accent', '#2563eb')

    const toPixels = (pts: Float32Array) => {
      const px: number[] = []
      for (let i = 0; i + 1 < pts.length; i += 2) {
        const x = local.px(pts[i] as number)
        const y = local.py(pts[i + 1] as number)
        if (x >= 0 && x <= box.w && y >= 0 && y <= box.h) px.push(x, y)
      }
      return px
    }
    const dots = (pts: Float32Array, color: string, size: number) => {
      ctx.fillStyle = color
      drawPointMarkers(ctx, toPixels(pts), shape, size)
    }

    if (d.hist1d) {
      const h = d.hist1d
      const s = smooth1d(h.data, 2)
      let max = 0
      for (const v of s) max = Math.max(max, v)
      if (max <= 0) return
      ctx.beginPath()
      ctx.moveTo(0, box.h)
      for (let i = 0; i < s.length; i++) {
        ctx.lineTo(((i + 0.5) / s.length) * box.w, box.h - ((s[i] as number) / max) * box.h * 0.96)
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
      const sm = smooth2d(h.data, h.nx, h.ny, 1)
      let smMax = 0
      for (const v of sm) smMax = Math.max(smMax, v)
      const img = densityImage(sm, h.nx, h.ny, smMax, {
        ramp: 'sqrt',
        floor: 0.06,
        lut: densityLut(),
      })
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
      const f = smooth2d(h.data, h.nx, h.ny, 2)
      let max = 0
      for (const v of f) max = Math.max(max, v)
      const levels = contourLevels(max, 9)
      ctx.lineWidth = 1
      levels.forEach((lv, i) => {
        const segs = contourSegments(f, h.nx, h.ny, lv)
        ctx.beginPath()
        for (let k = 0; k < segs.length; k += 4) {
          ctx.moveTo(
            (((segs[k] as number) + 0.5) / h.nx) * box.w,
            box.h - (((segs[k + 1] as number) + 0.5) / h.ny) * box.h,
          )
          ctx.lineTo(
            (((segs[k + 2] as number) + 0.5) / h.nx) * box.w,
            box.h - (((segs[k + 3] as number) + 0.5) / h.ny) * box.h,
          )
        }
        ctx.globalAlpha = 0.35 + 0.65 * (i / Math.max(1, levels.length - 1))
        ctx.strokeStyle = ink
        ctx.stroke()
      })
      ctx.globalAlpha = 1
      return
    }
    // Quick tier / dot plots: event subsample.
    if (d.points) {
      ctx.globalAlpha = p.kind === 'dot' ? 0.55 : 0.5
      dots(
        d.points,
        p.kind === 'dot' ? cssVar(w, '--fs-plot-dot', ink) : cssVar(w, '--fs-fg-faint', '#999'),
        p.kind === 'dot'
          ? (p.dotSize ?? DOT_SIZE_DEFAULT)
          : 1.4 * ((p.dotSize ?? DOT_SIZE_DEFAULT) / DOT_SIZE_DEFAULT),
      )
      ctx.globalAlpha = 1
    }
  }, [p.data, p.kind, p.dotSize, shape, cmap, mapper, box, axesKey, theme])

  const xt = p.xAxis
  const yt = p.yAxis
  const xTicks = mapper && xt ? layoutTicks(xt.ticks, mapper.px, xt.range[0], xt.range[1], 38) : []
  const yTicks = mapper && yt ? layoutTicks(yt.ticks, mapper.py, yt.range[0], yt.range[1], 22) : []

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
        {mapper && p.children(mapper, host)}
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
      {!ready && !p.error && <div className="fs-g-overlay-msg">Preparing axes…</div>}
      {p.error && <div className="fs-g-overlay-msg fs-g-error">{p.error}</div>}
      {ready && p.data && p.data.axesKey === axesKey && p.data.total === 0 && !p.busy && (
        <div className="fs-g-overlay-msg">No events in this population</div>
      )}
    </figure>
  )
}
