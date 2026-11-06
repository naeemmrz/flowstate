import { useAtom } from 'jotai'
import { Copy } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { copyTextOrSave } from '../../design-system/clipboard'
import { heatmapOptionsAtom } from './atoms'
import {
  type ClusterSummaryView,
  categoricalColor,
  cellText,
  clip,
  dendrogramSegments,
  type HeatMode,
  hac,
  heatMatrix,
  heatValueToT,
  memLabel,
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
/** Label column when clusters carry names. */
const LABEL_W_NAMED = 236
const DENDRO = 56
const TOP = 8

export interface HeatmapProps {
  markers: string[]
  summary: ClusterSummaryView
  selected: number | null
  onSelect: (cluster: number | null) => void
  /** Cluster ids (1-based) left out (near-empty clusters). */
  hidden?: number[]
  /** Hidden ids that are merged into another cluster (not near-empty). */
  merged?: number[]
  /** Names of the cluster gates, by cluster id. */
  names?: ReadonlyMap<number, string> | undefined
  /** `Cluster` or `Metacluster`. */
  unit?: string
}

/** Clusters x markers: median expression (z-score or min-max per marker) or MEM enrichment scores. */
export function Heatmap({
  markers,
  summary,
  selected,
  onSelect,
  hidden = [],
  merged = [],
  names,
  unit = 'Cluster',
}: HeatmapProps) {
  const [opts, setOpts] = useAtom(heatmapOptionsAtom)
  const { mode, order, dendro, values, labelMin } = opts
  const set =
    <K extends keyof typeof opts>(k: K) =>
    (v: (typeof opts)[K]) =>
      setOpts((o) => ({ ...o, [k]: v }))
  const setMode = set('mode') as (v: HeatMode) => void
  const setOrder = set('order')
  const setDendro = set('dendro')
  const setValues = set('values')
  const setLabelMin = set('labelMin')
  const [copied, setCopied] = useState(false)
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

  const hide = new Set(hidden)
  const away = new Set(merged)
  const nEmpty = hidden.filter((c) => !away.has(c)).length
  const labelW = names && names.size > 0 ? LABEL_W_NAMED : LABEL_W
  // near-empty clusters are left out of the drawing (the dendrogram is then hidden too)
  const rowOrder = (rowH?.order ?? Array.from({ length: rows }, (_, i) => i)).filter(
    (c) => !hide.has(c + 1),
  )
  const shown = rowOrder.length
  const colOrder = colH?.order ?? Array.from({ length: cols }, (_, j) => j)
  const total = summary.counts.reduce((a, b) => a + b, 0) || 1

  const rowDendro = dendro && rowH && hide.size === 0
  const leftPad = rowDendro ? DENDRO : 0
  const topPad = dendro && colH ? DENDRO : 0
  const gridX = labelW + leftPad
  const gridY = TOP + topPad
  // Fill the available width; labels are rotated so they extend down-left of their column.
  const CELL_W = Math.max(MIN_CELL_W, Math.min(MAX_CELL_W, Math.floor((avail - gridX - 8) / cols)))
  const longest = Math.max(4, ...Array.from({ length: cols }, (_, j) => (markers[j] ?? '').length))
  const bottom = Math.ceil(longest * CHAR_W * SIN) + 18
  const overhangLeft = Math.max(0, longest * CHAR_W * COS - gridX - CELL_W / 2)
  const width = gridX + cols * CELL_W + 8
  const height = gridY + shown * CELL_H + bottom

  const rowSegs = rowDendro && rowH ? dendrogramSegments(rowH) : []
  const memRows = hasMem
    ? rowOrder.map((c) => ({
        id: c + 1,
        text: memLabel(
          Array.from({ length: cols }, (_, j) => summary.mem[c * summary.d + j] ?? 0),
          markers.slice(0, cols),
          labelMin,
        ),
      }))
    : []
  const copyLabels = () => {
    const text = memRows
      .map((r) => `${unit} ${r.id}\t${names?.size ? `${names.get(r.id) ?? ''}\t` : ''}${r.text}`)
      .join('\n')
    void copyTextOrSave(text, { fileName: 'cluster-phenotypes.tsv' }).then(setCopied)
  }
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
          <label className="fs-an-check">
            <input type="checkbox" checked={values} onChange={(e) => setValues(e.target.checked)} />
            <span>Values</span>
          </label>
        </div>
      </header>
      <div className="fs-an-scroll" ref={scroller}>
        <svg
          width={width + overhangLeft}
          height={height}
          viewBox={`${-overhangLeft} 0 ${width + overhangLeft} ${height}`}
          role="img"
          aria-label={`Heatmap of ${shown} clusters by ${cols} markers`}
          data-testid="heatmap"
        >
          <title>{`Heatmap of ${shown} clusters by ${cols} markers`}</title>
          {rowSegs.map((s) => (
            <line
              key={`r${s.x1}-${s.y1}-${s.x2}-${s.y2}`}
              className="fs-an-dendro"
              x1={labelW + (1 - s.x1) * (DENDRO - 6)}
              x2={labelW + (1 - s.x2) * (DENDRO - 6)}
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
                  x={labelW - 8}
                  y={y + CELL_H / 2 + 4}
                  textAnchor="end"
                  className="fs-an-hlabel"
                >
                  <title>{`${unit} ${id}${names?.get(id) ? `: ${names.get(id)}` : ''}`}</title>
                  <tspan>{`${id}`}</tspan>
                  {names?.get(id) && (
                    <tspan dx="6" data-testid="heatmap-name">
                      {clip(names.get(id) ?? '', 24)}
                    </tspan>
                  )}
                  <tspan
                    className="fs-an-muted"
                    dx="6"
                  >{`${((100 * (summary.counts[cluster] ?? 0)) / total).toFixed(1)}%`}</tspan>
                </text>
                <rect
                  x={labelW - 4}
                  y={y + 3}
                  width={3}
                  height={CELL_H - 6}
                  fill={categoricalColor(cluster)}
                  rx={1}
                />
                {colOrder.map((marker, ci) => {
                  const v = matrix[cluster * cols + marker] ?? 0
                  const raw = summary.medians[cluster * summary.d + marker] ?? 0
                  const t = heatValueToT(v, mode)
                  return (
                    <g key={marker}>
                      <rect
                        x={gridX + ci * CELL_W}
                        y={y}
                        width={CELL_W - 1}
                        height={CELL_H - 1}
                        fill={rdbu(t)}
                      >
                        <title>{`${unit} ${id}${names?.get(id) ? ` ${names.get(id)}` : ''}, ${markers[marker] ?? `P${marker + 1}`}: median ${raw.toFixed(2)}, ${
                          mode === 'mem' ? 'MEM' : mode === 'zscore' ? 'z' : 'scaled'
                        } ${v.toFixed(2)}`}</title>
                      </rect>
                      {values && (
                        <text
                          x={gridX + ci * CELL_W + (CELL_W - 1) / 2}
                          y={y + CELL_H / 2 + 3.5}
                          textAnchor="middle"
                          className={`fs-an-hval${Math.abs(t - 0.5) > 0.3 ? ' is-dark' : ''}`}
                          data-testid="heatmap-value"
                        >
                          {cellText(v, mode)}
                        </text>
                      )}
                    </g>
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
                  aria-label={`Select cluster ${id}${names?.get(id) ? ` (${names.get(id)})` : ''}`}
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
              transform={`translate(${gridX + ci * CELL_W + CELL_W / 2 + 4} ${gridY + shown * CELL_H + 10}) rotate(-50)`}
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
            "Marker enrichment (cytoMEM: |median| and IQR of each cluster against all other events, IQR floor 0.5, scaled so the largest |MEM| is 10) on the run's transformed compensated values (asinh/150 by default, asinh/5 for mass)."}
          {nEmpty > 0 &&
            ` ${nEmpty} near-empty ${unit.toLowerCase()}${nEmpty === 1 ? '' : 's'} hidden.`}
          {away.size > 0 && ` Merged ${unit.toLowerCase()}s are shown under their lowest id.`}
        </span>
      </div>
      {mode === 'mem' && memRows.length > 0 && (
        <div className="fs-an-memlabels" data-testid="mem-labels">
          <div className="fs-an-inline">
            <label className="fs-an-field-inline">
              <span>Show markers with |MEM| ≥</span>
              <input
                className="fs-an-input fs-an-input-narrow"
                type="number"
                min={0}
                max={10}
                step={1}
                aria-label="MEM label threshold"
                value={labelMin}
                onChange={(e) => {
                  const v = Number(e.target.value)
                  if (Number.isFinite(v)) setLabelMin(Math.max(0, Math.min(10, v)))
                }}
              />
            </label>
            <button type="button" className="fs-an-btn" onClick={copyLabels}>
              <Copy size={14} /> {copied ? 'Copied' : 'Copy labels'}
            </button>
          </div>
          <ul className="fs-an-memlist">
            {memRows.map((r) => (
              <li key={r.id}>
                <span className="fs-an-dot" style={{ background: categoricalColor(r.id - 1) }} />
                <span className="fs-an-memid fs-num">{`${unit} ${r.id}`}</span>
                {names?.get(r.id) && <span className="fs-an-muted">{names.get(r.id)}</span>}
                <code className="fs-an-memtext" data-testid="mem-label">
                  {r.text}
                </code>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
