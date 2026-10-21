import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  type ClusterSummaryView,
  categoricalColor,
  dendrogramSegments,
  type HeatMode,
  hac,
  heatMatrix,
  heatValueToT,
  rdbu,
} from './lib'

const MIN_CELL_W = 22
const MAX_CELL_W = 72
const CELL_H = 20
/** Approximate glyph width of the 11 px label font, for sizing the rotated column labels. */
const CHAR_W = 6.4
const SIN = Math.sin((50 * Math.PI) / 180)
const COS = Math.cos((50 * Math.PI) / 180)
const LABEL_W = 128
const DENDRO = 56
const TOP = 8

export interface HeatmapProps {
  markers: string[]
  summary: ClusterSummaryView
  selected: number | null
  onSelect: (cluster: number | null) => void
}

/** Clusters x markers: median expression (z-score or min-max per marker) or MEM enrichment scores. */
export function Heatmap({ markers, summary, selected, onSelect }: HeatmapProps) {
  const [mode, setMode] = useState<HeatMode>('zscore')
  const [order, setOrder] = useState(true)
  const [dendro, setDendro] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const [avail, setAvail] = useState(800)
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const measure = () => setAvail(Math.max(200, el.clientWidth - 14))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const rows = summary.n
  const cols = Math.min(summary.d, markers.length || summary.d)
  const hasMem = summary.mem.length === rows * summary.d && summary.mem.some((v) => v !== 0)

  const full = useMemo(
    () => heatMatrix(summary.medians, summary.mem, rows, summary.d, mode),
    [summary, rows, mode],
  )
  // Drop columns beyond the named markers (defensive; normally cols === d).
  const matrix = useMemo(() => {
    if (cols === summary.d) return full
    const out: number[] = []
    for (let i = 0; i < rows; i++)
      for (let j = 0; j < cols; j++) out.push(full[i * summary.d + j] ?? 0)
    return out
  }, [full, rows, cols, summary.d])

  const rowH = useMemo(() => (order ? hac(matrix, rows, cols) : null), [order, matrix, rows, cols])
  // Cluster the columns on the transposed matrix.
  const colH = useMemo(() => {
    if (!order) return null
    const t: number[] = []
    for (let j = 0; j < cols; j++) for (let i = 0; i < rows; i++) t.push(matrix[i * cols + j] ?? 0)
    return hac(t, cols, rows)
  }, [order, matrix, rows, cols])

  const rowOrder = rowH?.order ?? Array.from({ length: rows }, (_, i) => i)
  const colOrder = colH?.order ?? Array.from({ length: cols }, (_, j) => j)
  const total = summary.counts.reduce((a, b) => a + b, 0) || 1

  const leftPad = dendro && rowH ? DENDRO : 0
  const topPad = dendro && colH ? DENDRO : 0
  const gridX = LABEL_W + leftPad
  const gridY = TOP + topPad
  // Fill the available width; labels are rotated so they extend down-left of their column.
  const CELL_W = Math.max(MIN_CELL_W, Math.min(MAX_CELL_W, Math.floor((avail - gridX - 8) / cols)))
  const longest = Math.max(4, ...Array.from({ length: cols }, (_, j) => (markers[j] ?? '').length))
  const bottom = Math.ceil(longest * CHAR_W * SIN) + 18
  const overhangLeft = Math.max(0, longest * CHAR_W * COS - gridX - CELL_W / 2)
  const width = gridX + cols * CELL_W + 8
  const height = gridY + rows * CELL_H + bottom

  const rowSegs = dendro && rowH ? dendrogramSegments(rowH) : []
  const colSegs = dendro && colH ? dendrogramSegments(colH) : []

  return (
    <section className="fs-an-section" aria-label="Cluster heatmap">
      <header className="fs-an-sechead">
        <h3>Cluster phenotypes</h3>
        <div className="fs-an-inline">
          <fieldset className="fs-an-seg fs-an-plainset">
            <legend className="fs-sr">Colour scale</legend>
            {(
              [
                ['zscore', 'Z-score'],
                ['minmax', 'Min-max'],
                ['mem', 'MEM'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className="fs-an-segbtn"
                aria-pressed={mode === k}
                disabled={k === 'mem' && !hasMem}
                title={k === 'mem' ? 'Marker enrichment modelling scores (-10 to 10)' : undefined}
                onClick={() => setMode(k)}
              >
                {label}
              </button>
            ))}
          </fieldset>
          <label className="fs-an-check">
            <input type="checkbox" checked={order} onChange={(e) => setOrder(e.target.checked)} />
            <span>Order by similarity</span>
          </label>
          <label className="fs-an-check">
            <input
              type="checkbox"
              checked={dendro}
              disabled={!order}
              onChange={(e) => setDendro(e.target.checked)}
            />
            <span>Dendrograms</span>
          </label>
        </div>
      </header>
      <div className="fs-an-scroll" ref={scroller}>
        <svg
          width={width + overhangLeft}
          height={height}
          viewBox={`${-overhangLeft} 0 ${width + overhangLeft} ${height}`}
          role="img"
          aria-label={`Heatmap of ${rows} clusters by ${cols} markers`}
          data-testid="heatmap"
        >
          <title>{`Heatmap of ${rows} clusters by ${cols} markers`}</title>
          {rowSegs.map((s) => (
            <line
              key={`r${s.x1}-${s.y1}-${s.x2}-${s.y2}`}
              className="fs-an-dendro"
              x1={LABEL_W + (1 - s.x1) * (DENDRO - 6)}
              x2={LABEL_W + (1 - s.x2) * (DENDRO - 6)}
              y1={gridY + (s.y1 + 0.5) * CELL_H}
              y2={gridY + (s.y2 + 0.5) * CELL_H}
            />
          ))}
          {colSegs.map((s) => (
            <line
              key={`c${s.x1}-${s.y1}-${s.x2}-${s.y2}`}
              className="fs-an-dendro"
              y1={TOP + DENDRO - 6 - s.x1 * (DENDRO - 6)}
              y2={TOP + DENDRO - 6 - s.x2 * (DENDRO - 6)}
              x1={gridX + (s.y1 + 0.5) * CELL_W}
              x2={gridX + (s.y2 + 0.5) * CELL_W}
            />
          ))}
          {rowOrder.map((cluster, ri) => {
            const y = gridY + ri * CELL_H
            const id = cluster + 1
            const isSel = selected === id
            return (
              <g
                key={cluster}
                data-testid="heatmap-row"
                data-cluster={id}
                className={`fs-an-hrow${isSel ? ' is-selected' : ''}`}
              >
                <text
                  x={LABEL_W - 8}
                  y={y + CELL_H / 2 + 4}
                  textAnchor="end"
                  className="fs-an-hlabel"
                >
                  <tspan>{`${id}`}</tspan>
                  <tspan
                    className="fs-an-muted"
                    dx="6"
                  >{`${((100 * (summary.counts[cluster] ?? 0)) / total).toFixed(1)}%`}</tspan>
                </text>
                <rect
                  x={LABEL_W - 4 + 0}
                  y={y + 3}
                  width={3}
                  height={CELL_H - 6}
                  fill={categoricalColor(cluster)}
                  rx={1}
                />
                {colOrder.map((marker, ci) => {
                  const v = matrix[cluster * cols + marker] ?? 0
                  const raw = summary.medians[cluster * summary.d + marker] ?? 0
                  return (
                    <rect
                      key={marker}
                      x={gridX + ci * CELL_W}
                      y={y}
                      width={CELL_W - 1}
                      height={CELL_H - 1}
                      fill={rdbu(heatValueToT(v, mode))}
                    >
                      <title>{`Cluster ${id}, ${markers[marker] ?? `P${marker + 1}`}: median ${raw.toFixed(2)}, ${
                        mode === 'mem' ? 'MEM' : mode === 'zscore' ? 'z' : 'scaled'
                      } ${v.toFixed(2)}`}</title>
                    </rect>
                  )
                })}
                {/* biome-ignore lint/a11y/useSemanticElements: SVG row selection target */}
                <rect
                  x={0}
                  y={y}
                  width={width}
                  height={CELL_H}
                  fill="transparent"
                  className="fs-an-hit"
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSel}
                  aria-label={`Select cluster ${id}`}
                  onClick={() => onSelect(isSel ? null : id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      onSelect(isSel ? null : id)
                    }
                  }}
                />
              </g>
            )
          })}
          {colOrder.map((marker, ci) => (
            <text
              key={marker}
              className="fs-an-hlabel"
              textAnchor="end"
              data-testid="heatmap-col"
              transform={`translate(${gridX + ci * CELL_W + CELL_W / 2 + 4} ${gridY + rows * CELL_H + 10}) rotate(-50)`}
            >
              {markers[marker] ?? `P${marker + 1}`}
            </text>
          ))}
        </svg>
      </div>
      <div className="fs-an-legend">
        <span className="fs-an-gradient">
          <span className="fs-num">
            {mode === 'minmax' ? 'low' : mode === 'mem' ? '-10' : '-2.5'}
          </span>
          <span className="fs-an-gradbar fs-an-gradbar-rdbu" />
          <span className="fs-num">
            {mode === 'minmax' ? 'high' : mode === 'mem' ? '+10' : '+2.5'}
          </span>
        </span>
        <span className="fs-an-muted">
          {mode === 'zscore' && 'Median per marker, standardised across clusters.'}
          {mode === 'minmax' && 'Median per marker, scaled to the range across clusters.'}
          {mode === 'mem' &&
            'Marker enrichment (cytoMEM) of each cluster against all other events, on asinh(x/150) of the raw values (x/5 for mass).'}
        </span>
      </div>
    </section>
  )
}
