import type { Tick } from '@flowstate/schemas'
import { transformFor, useWorkspace } from '@flowstate/state'
import { useEffect, useRef, useState } from 'react'
import { useRuntime } from '../../runtime'
import { densityImage } from './colors'
import { paramRange } from './transforms'

const W = 340
const H = 300
const M = { l: 44, b: 26, t: 8, r: 8 }

/** Compensation preview: the sample's current (compensated) state for one parameter pair, live as the matrix changes. */
export function PairPlot({
  sampleId,
  xParam,
  yParam,
}: {
  sampleId: string
  xParam: string
  yParam: string
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const engine = useRuntime((s) => s.engine)
  const eid = useRuntime((s) => s.engineIds[sampleId])
  const compV = useRuntime((s) => s.compVersion[sampleId] ?? 0)
  const doc = useWorkspace((s) => s.doc)
  const sample = doc.samples[sampleId]
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle')
  const [msg, setMsg] = useState('')
  const xT = JSON.stringify(transformFor(doc, sampleId, xParam))
  const yT = JSON.stringify(transformFor(doc, sampleId, yParam))

  // biome-ignore lint/correctness/useExhaustiveDependencies: xT, yT and compV re-run the query on purpose
  useEffect(() => {
    const canvas = ref.current
    if (!engine || !eid || !sample || !canvas) return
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
          bins: [256, 256],
          gates: [],
          population: null,
        })
        if (!live) return
        draw(canvas, h, ax.default_range, ay.default_range, ax.ticks, ay.ticks, xParam, yParam)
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
  }, [engine, eid, sample, xParam, yParam, xT, yT, compV])

  return (
    <div className="fsx-pair">
      <canvas ref={ref} aria-label={`${xParam} versus ${yParam}`} role="img" />
      {state === 'loading' && <span className="fsx-faint">Updating…</span>}
      {state === 'error' && <span className="fsx-error">{msg}</span>}
    </div>
  )
}

function draw(
  canvas: HTMLCanvasElement,
  h: { nx: number; ny: number; max: number; data: Float32Array },
  xr: [number, number],
  yr: [number, number],
  xticks: Tick[],
  yticks: Tick[],
  xName: string,
  yName: string,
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
  ctx.textAlign = 'right'
  ctx.fillText(xName, W - M.r, H - 2)
  ctx.save()
  ctx.translate(10, M.t + 40)
  ctx.rotate(-Math.PI / 2)
  ctx.textAlign = 'left'
  ctx.fillText(yName, 0, 0)
  ctx.restore()
}
