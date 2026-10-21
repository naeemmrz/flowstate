import { useId, useMemo, useState } from 'react'
import { type Band, fmtNum, niceTicks } from './qcLib'

export interface Series {
  label: string
  xs: number[]
  ys: number[]
  /** Dashed, muted reference line instead of the accent line. */
  reference?: boolean
}

interface Props {
  title: string
  series: Series[]
  bands?: Band[]
  bandLabel?: string
  xLabel: string
  yLabel: string
  width?: number
  height?: number
  /** Draw the y axis from zero (rates) or fit the data (medians). */
  zeroBased?: boolean
  compact?: boolean
  onBandClick?: () => void
}

const M = { l: 44, r: 10, t: 8, b: 30 }

/** Line chart with flagged-range bands, recessive grid, and a crosshair readout (keyboard focusable). */
export function LineChart(p: Props) {
  const id = useId()
  const w = p.width ?? 640
  const h = p.height ?? 200
  // compact charts still leave a separate line for the axis title below the tick labels
  const m = p.compact ? { l: 34, r: 6, t: 6, b: 28 } : M
  const [hover, setHover] = useState<number | null>(null)

  const { xmin, xmax, ymin, ymax } = useMemo(() => {
    const xs = p.series.flatMap((s) => s.xs).filter(Number.isFinite)
    const ys = p.series.flatMap((s) => s.ys).filter(Number.isFinite)
    let lo = Math.min(...ys)
    let hi = Math.max(...ys)
    if (!Number.isFinite(lo)) {
      lo = 0
      hi = 1
    }
    if (p.zeroBased) lo = Math.min(0, lo)
    if (hi === lo) hi = lo + 1
    const pad = (hi - lo) * 0.06
    return {
      xmin: Math.min(...xs, ...(p.bands ?? []).map((b) => b.x0)),
      xmax: Math.max(...xs, ...(p.bands ?? []).map((b) => b.x1)),
      ymin: p.zeroBased ? lo : lo - pad,
      ymax: hi + pad,
    }
  }, [p.series, p.bands, p.zeroBased])

  const sx = (x: number) => m.l + ((x - xmin) / (xmax - xmin || 1)) * (w - m.l - m.r)
  const sy = (y: number) => h - m.b - ((y - ymin) / (ymax - ymin || 1)) * (h - m.t - m.b)
  const main = p.series.find((s) => !s.reference) ?? p.series[0]
  const yt = niceTicks(ymin, ymax, p.compact ? 3 : 4)
  const xt = niceTicks(xmin, xmax, p.compact ? 3 : 6)

  const nearest = (clientX: number, rect: DOMRect) => {
    if (!main || main.xs.length === 0) return null
    const x =
      xmin + ((((clientX - rect.left) / rect.width) * w - m.l) / (w - m.l - m.r)) * (xmax - xmin)
    let best = 0
    for (let i = 1; i < main.xs.length; i++) {
      if (Math.abs((main.xs[i] ?? 0) - x) < Math.abs((main.xs[best] ?? 0) - x)) best = i
    }
    return best
  }

  const path = (s: Series) =>
    s.xs
      .map((x, i) => `${i === 0 ? 'M' : 'L'}${sx(x).toFixed(1)},${sy(s.ys[i] ?? 0).toFixed(1)}`)
      .join('')
  const hx = hover !== null && main ? (main.xs[hover] ?? null) : null
  const hy = hover !== null && main ? (main.ys[hover] ?? null) : null

  return (
    <svg
      className="fsq-chart"
      viewBox={`0 0 ${w} ${h}`}
      role="img"
      aria-label={`${p.title}. ${main ? `${main.xs.length} points.` : ''}`}
      onMouseMove={(e) => setHover(nearest(e.clientX, e.currentTarget.getBoundingClientRect()))}
      onMouseLeave={() => setHover(null)}
    >
      <defs>
        <pattern
          id={`${id}-hatch`}
          width="6"
          height="6"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <rect width="6" height="6" fill="var(--fs-warning)" opacity="0.14" />
          <line
            x1="0"
            y1="0"
            x2="0"
            y2="6"
            stroke="var(--fs-warning)"
            strokeWidth="1.5"
            opacity="0.7"
          />
        </pattern>
      </defs>
      {yt.map((v) => (
        <g key={`y${v}`}>
          <line x1={m.l} x2={w - m.r} y1={sy(v)} y2={sy(v)} className="fsq-grid" />
          <text
            x={m.l - 6}
            y={sy(v)}
            className="fsq-tick"
            textAnchor="end"
            dominantBaseline="middle"
          >
            {fmtNum(v)}
          </text>
        </g>
      ))}
      {xt.map((v) => (
        <text key={`x${v}`} x={sx(v)} y={h - m.b + 12} className="fsq-tick" textAnchor="middle">
          {fmtNum(v)}
        </text>
      ))}
      {(p.bands ?? []).map((b) => (
        // biome-ignore lint/a11y/noStaticElementInteractions: role=button and tabIndex are set whenever a handler exists
        <rect
          key={`${b.x0}-${b.x1}`}
          {...(p.onBandClick
            ? {
                role: 'button',
                tabIndex: 0,
                'aria-label': p.bandLabel ?? 'Flagged range',
                onKeyDown: (e: React.KeyboardEvent) => e.key === 'Enter' && p.onBandClick?.(),
              }
            : {})}
          x={sx(b.x0)}
          y={m.t}
          width={Math.max(3, sx(b.x1) - sx(b.x0))}
          height={h - m.t - m.b}
          fill={`url(#${id}-hatch)`}
          className={p.onBandClick ? 'fsq-band fsq-band-click' : 'fsq-band'}
          onClick={p.onBandClick}
        >
          <title>{p.bandLabel ?? 'Flagged'}</title>
        </rect>
      ))}
      {p.series.map((s) => (
        <path
          key={s.label}
          d={path(s)}
          fill="none"
          className={s.reference ? 'fsq-line fsq-line-ref' : 'fsq-line'}
        />
      ))}
      {hx !== null && hy !== null && (
        <g>
          <line x1={sx(hx)} x2={sx(hx)} y1={m.t} y2={h - m.b} className="fsq-cross" />
          <circle cx={sx(hx)} cy={sy(hy)} r={4} className="fsq-dot" />
          <text
            x={Math.min(w - m.r - 4, sx(hx) + 8)}
            y={m.t + 10}
            className="fsq-readout"
            textAnchor={sx(hx) > w * 0.7 ? 'end' : 'start'}
          >
            {p.xLabel} {fmtNum(hx)} · {p.yLabel} {fmtNum(hy)}
          </text>
        </g>
      )}
      <text x={(m.l + w - m.r) / 2} y={h - 2} className="fsq-axis" textAnchor="middle">
        {p.xLabel}
      </text>
      {!p.compact && (
        <text
          transform={`translate(10 ${(h - m.b + m.t) / 2}) rotate(-90)`}
          className="fsq-axis"
          textAnchor="middle"
        >
          {p.yLabel}
        </text>
      )}
    </svg>
  )
}

/** Horizontal-axis histogram of pre-binned counts with an optional cutoff marker. */
export function BarChart(p: {
  title: string
  counts: number[]
  lo: number
  hi: number
  xLabel: string
  cutoff?: number
  width?: number
  height?: number
}) {
  const w = p.width ?? 320
  const h = p.height ?? 130
  const m = { l: 34, r: 8, t: 6, b: 22 }
  const max = Math.max(1, ...p.counts)
  const bw = (w - m.l - m.r) / Math.max(1, p.counts.length)
  const sx = (x: number) => m.l + ((x - p.lo) / (p.hi - p.lo || 1)) * (w - m.l - m.r)
  return (
    <svg className="fsq-chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={p.title}>
      <line x1={m.l} x2={w - m.r} y1={h - m.b} y2={h - m.b} className="fsq-grid" />
      {p.counts.map((c, i) => {
        const bh = (c / max) * (h - m.t - m.b)
        return (
          <rect
            // biome-ignore lint/suspicious/noArrayIndexKey: bins are positional
            key={i}
            x={m.l + i * bw + 0.5}
            y={h - m.b - bh}
            width={Math.max(1, bw - 1)}
            height={bh}
            rx={1.5}
            className="fsq-bar"
          />
        )
      })}
      {niceTicks(p.lo, p.hi, 4).map((v) => (
        <text key={v} x={sx(v)} y={h - m.b + 12} className="fsq-tick" textAnchor="middle">
          {fmtNum(v)}
        </text>
      ))}
      {p.cutoff !== undefined && p.cutoff >= p.lo && p.cutoff <= p.hi && (
        <g>
          <line x1={sx(p.cutoff)} x2={sx(p.cutoff)} y1={m.t} y2={h - m.b} className="fsq-cut" />
          <text x={sx(p.cutoff) + 4} y={m.t + 9} className="fsq-readout">
            cutoff {fmtNum(p.cutoff)}
          </text>
        </g>
      )}
      <text x={(m.l + w - m.r) / 2} y={h - 2} className="fsq-axis" textAnchor="middle">
        {p.xLabel}
      </text>
    </svg>
  )
}
