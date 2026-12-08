import type { Tick } from '@flowstate/schemas'
import { transformFor, useWorkspace } from '@flowstate/state'
import { useEffect, useRef, useState } from 'react'
import { useRuntime } from '../../runtime'
import { densityImage } from './colors'
import { type OffScale, offLabel, pileOffScale } from './offscale'
import { paramRange } from './transforms'

const fullBox = (size: number) => ({ w: size, h: size, m: { l: 56, b: 36, t: 8, r: 10 } })
const compactBox = (size: number) => ({ w: size, h: size, m: { l: 1, b: 1, t: 1, r: 1 } })
type Box = ReturnType<typeof fullBox>

interface Plotted {
  h: { nx: number; ny: number; max: number; data: Float32Array }
  xr: [number, number]
  yr: [number, number]
  xticks: Tick[]
  yticks: Tick[]
  xName: string
  yName: string
  off: OffScale | null
}

/** Compensation preview of one parameter pair, live as the matrix changes. */
export function PairPlot({
  sampleId,
  xParam,
  yParam,
  engineId,
  version,
  size = 340,
  compact,
}: {
  sampleId: string
  xParam: string
  yParam: string
  /** Engine sample to plot (a preview copy with the edited matrix); defaults to the sample itself. */
  engineId?: string | undefined
  /** Changes whenever the compensation of `engineId` changes. */
  version?: number
  /** Side of the square plot in CSS pixels. */
  size?: number
  /** Small multiple of this many CSS pixels: no axes, rendered only once scrolled into view. */
  compact?: number
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [seen, setSeen] = useState(!compact)
  const engine = useRuntime((s) => s.engine)
  const ownEid = useRuntime((s) => s.engineIds[sampleId])
  const ownV = useRuntime((s) => s.compVersion[sampleId] ?? 0)
  const eid = engineId === undefined && version === undefined ? ownEid : engineId
  const compV = version ?? ownV
  const doc = useWorkspace((s) => s.doc)
  const sample = doc.samples[sampleId]
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle')
  const [msg, setMsg] = useState('')
  const [plotted, setPlotted] = useState<Plotted | null>(null)
  const xT = JSON.stringify(transformFor(doc, sampleId, xParam))
  const yT = JSON.stringify(transformFor(doc, sampleId, yParam))
  const side = Math.max(16, Math.round(compact ?? size))
  const bins = compact ? 96 : 256

  useEffect(() => {
    const el = ref.current
    if (seen || !el || typeof IntersectionObserver === 'undefined') return setSeen(true)
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) setSeen(true)
      },
      { rootMargin: '200px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [seen])

  // biome-ignore lint/correctness/useExhaustiveDependencies: xT, yT and compV re-run the query on purpose
  useEffect(() => {
    if (!engine || !eid || !sample || !seen) return
    const xp = sample.params.find((p) => p.name === xParam)
    const yp = sample.params.find((p) => p.name === yParam)
    if (!xp || !yp) return
    let live = true
    setState('loading')
    const timer = setTimeout(async () => {
      try {
        const tx = JSON.parse(xT)
        const ty = JSON.parse(yT)
        const [ax, ay] = await Promise.all([
          engine.axisInfo(tx, paramRange(xp)),
          engine.axisInfo(ty, paramRange(yp)),
        ])
        const h = await engine.hist2d({
          sample: eid,
          x: { param: xParam, transform: tx },
          y: { param: yParam, transform: ty },
          x_range: ax.default_range,
          y_range: ay.default_range,
          bins: [bins, bins],
          gates: [],
          population: null,
        })
        if (!live) return
        // events beyond the scale (an over-compensated stain far below zero) are piled on the edge
        const pts = await engine.points({
          sample: eid,
          x: { param: xParam, transform: tx },
          y: { param: yParam, transform: ty },
          gates: [],
          population: null,
          max_points: compact ? 20000 : 100000,
          seed: 7,
        })
        if (!live) return
        const piled = pileOffScale(h, pts.data, pts.total, ax.default_range, ay.default_range)
        setPlotted({
          h: piled.h,
          off: piled.off,
          xr: ax.default_range,
          yr: ay.default_range,
          xticks: ax.ticks,
          yticks: ay.ticks,
          xName: xParam,
          yName: yParam,
        })
        setState('idle')
      } catch (e) {
        if (!live) return
        setMsg(e instanceof Error ? e.message : String(e))
        setState('error')
      }
    }, 80)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [engine, eid, sample, xParam, yParam, xT, yT, compV, seen, bins])

  // Redrawing on resize reuses the last histogram.
  useEffect(() => {
    const canvas = ref.current
    if (!canvas || !plotted) return
    const p = plotted
    draw(
      canvas,
      compact ? compactBox(side) : fullBox(side),
      p.h,
      p.xr,
      p.yr,
      p.xticks,
      p.yticks,
      p.xName,
      p.yName,
      !compact,
      p.off,
    )
  }, [plotted, side, compact])

  if (compact)
    return (
      <canvas
        ref={ref}
        className="fsx-pair-mini"
        data-version={compV}
        width={side}
        height={side}
        style={{ width: side, height: side }}
        aria-label={`${xParam} versus ${yParam}`}
        role="img"
        title={state === 'error' ? msg : `${xParam} × ${yParam}`}
      />
    )
  return (
    <div className="fsx-pair">
      <canvas
        ref={ref}
        data-version={compV}
        style={{ width: side, height: side }}
        aria-label={`${xParam} versus ${yParam}`}
        role="img"
      />
      {state === 'loading' && <span className="fsx-faint">Updating…</span>}
      {state === 'error' && <span className="fsx-error">{msg}</span>}
    </div>
  )
}

function draw(
  canvas: HTMLCanvasElement,
  { w: W, h: H, m: M }: Box,
  h: { nx: number; ny: number; max: number; data: Float32Array },
  xr: [number, number],
  yr: [number, number],
  xticks: Tick[],
  yticks: Tick[],
  xName: string,
  yName: string,
  axes: boolean,
  offScale: OffScale | null = null,
) {
  const dpr = window.devicePixelRatio || 1
  canvas.width = W * dpr
  canvas.height = H * dpr
  canvas.style.width = `${W}px`
  canvas.style.height = `${H}px`
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  const css = getComputedStyle(canvas)
  const fg = css.getPropertyValue('--fs-fg-muted').trim() || '#666'
  const border = css.getPropertyValue('--fs-border-strong').trim() || '#999'
  ctx.clearRect(0, 0, W, H)
  const pw = W - M.l - M.r
  const ph = H - M.t - M.b
  const off = document.createElement('canvas')
  off.width = h.nx
  off.height = h.ny
  off.getContext('2d')?.putImageData(densityImage(h.data, h.nx, h.ny, h.max), 0, 0)
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(off, M.l, M.t, pw, ph)
  ctx.strokeStyle = border
  ctx.strokeRect(M.l + 0.5, M.t + 0.5, pw, ph)
  if (!axes) return
  if (offScale) {
    // "19% below axis" by the edge the events are piled on, as Gating marks them
    ctx.font = '10px sans-serif'
    ctx.fillStyle = fg
    const o = offScale
    const label = (n: number, side: 'low' | 'high') => offLabel(n, o.total, side)
    const l = label(o.left, 'low')
    const r = label(o.right, 'high')
    const b = label(o.bottom, 'low')
    const t = label(o.top, 'high')
    ctx.textAlign = 'left'
    if (l) ctx.fillText(`◂ ${l}`, M.l + 4, M.t + ph * 0.25)
    ctx.textAlign = 'right'
    if (r) ctx.fillText(`${r} ▸`, M.l + pw - 4, M.t + ph * 0.25)
    ctx.textAlign = 'center'
    if (b) ctx.fillText(`▾ ${b}`, M.l + pw / 2, M.t + ph - 4)
    if (t) ctx.fillText(`▴ ${t}`, M.l + pw / 2, M.t + 12)
  }
  ctx.fillStyle = fg
  ctx.strokeStyle = fg
  ctx.font = '10px sans-serif'
  const px = (v: number) => M.l + ((v - xr[0]) / (xr[1] - xr[0])) * pw
  const py = (v: number) => M.t + ph - ((v - yr[0]) / (yr[1] - yr[0])) * ph
  ctx.textAlign = 'center'
  for (const t of xticks) {
    if (t.value < xr[0] || t.value > xr[1]) continue
    ctx.beginPath()
    ctx.moveTo(px(t.value), M.t + ph)
    ctx.lineTo(px(t.value), M.t + ph + (t.major ? 5 : 3))
    ctx.stroke()
    if (t.major) ctx.fillText(t.label, px(t.value), M.t + ph + 16)
  }
  ctx.textAlign = 'right'
  for (const t of yticks) {
    if (t.value < yr[0] || t.value > yr[1]) continue
    ctx.beginPath()
    ctx.moveTo(M.l, py(t.value))
    ctx.lineTo(M.l - (t.major ? 5 : 3), py(t.value))
    ctx.stroke()
    if (t.major) ctx.fillText(t.label, M.l - 7, py(t.value) + 3)
  }
  // Axis titles centred on their axis, below/left of the tick labels and shortened to fit.
  ctx.font = '11px sans-serif'
  ctx.textAlign = 'center'
  ctx.fillText(fitText(ctx, xName, pw), M.l + pw / 2, H - 4)
  ctx.save()
  ctx.translate(11, M.t + ph / 2)
  ctx.rotate(-Math.PI / 2)
  ctx.fillText(fitText(ctx, yName, ph), 0, 0)
  ctx.restore()
}

/** Text shortened with an ellipsis to at most `max` pixels wide. */
function fitText(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text
  let t = text
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1)
  return `${t}…`
}
