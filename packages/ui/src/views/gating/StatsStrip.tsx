import type { Engine } from '@flowstate/engine'
import type { Dim, Gate } from '@flowstate/schemas'
import { useEffect, useRef, useState } from 'react'
import { fmtCount, fmtNum, fmtPct } from './lib'

interface Props {
  engine: Engine | null
  engineId: string | undefined
  compVersion: number
  /** Gate chain needed to evaluate `pop`. */
  chain: Gate[]
  pop: string | null
  path: string
  count: number | undefined
  parentCount: number | undefined
  total: number | undefined
  dims: Dim[]
}

type Row = { param: string; median: number | null; mean: number | null }

/** Bottom strip: counts for the selected population and median/mean of the plotted parameters. */
export function StatsStrip(p: Props) {
  // Stats are kept with the population + axes they were computed for: never shown for another.
  const [got, setGot] = useState<{ key: string; rows: Row[] }>({ key: '', rows: [] })
  const seq = useRef(0)
  const key = JSON.stringify([p.engineId, p.compVersion, p.chain, p.pop, p.dims])
  const setRows = (rows: Row[]) => setGot({ key, rows })
  // biome-ignore lint/correctness/useExhaustiveDependencies: key encodes the inputs
  useEffect(() => {
    if (!p.engine || !p.engineId || p.dims.length === 0) return setRows([])
    const mine = ++seq.current
    const engine = p.engine
    const t = setTimeout(() => {
      engine
        .stats({
          sample: p.engineId as string,
          gates: p.chain,
          populations: [p.pop],
          params: p.dims,
          stats: ['median', 'mean'],
          space: 'raw',
        })
        .then((r) => {
          if (mine !== seq.current) return
          const res = r.results[p.pop ?? '__all__']
          setRows(
            p.dims.map((d) => ({
              param: d.param,
              median: res?.params[d.param]?.median ?? null,
              mean: res?.params[d.param]?.mean ?? null,
            })),
          )
        })
        .catch(() => mine === seq.current && setRows([]))
    }, 80)
    return () => clearTimeout(t)
  }, [key])

  const fresh = got.key === key
  // until the stats of this population and these axes arrive: its parameters with placeholders
  const rows: Row[] = fresh
    ? got.rows
    : p.engineId && p.dims.length > 0
      ? p.dims.map((d) => ({ param: d.param, median: null, mean: null }))
      : []
  const num = (v: number | null) => (fresh ? fmtNum(v) : '…')
  const events = p.count === 1 ? 'event' : 'events'
  const path = p.path.replace(/^\//, '')
  const parts = [
    path,
    `${fmtCount(p.count)} ${events}`,
    `${fmtPct(p.count, p.parentCount)} of parent`,
    `${fmtPct(p.count, p.total)} of total`,
    ...rows.map((r) => `${r.param}: median ${num(r.median)} · mean ${num(r.mean)}`),
  ]
  // One line, by priority: the name (cut last), count, % of parent, the medians, % of total, then
  // the means. Whole items that do not fit drop out (the strip wraps into a hidden second line);
  // the whole text is always in the tooltip.
  return (
    <div
      className="fs-g-stats"
      role="status"
      aria-label="Population statistics"
      data-tip={parts.join('  ·  ')}
    >
      <span className="fs-g-statpath">{path}</span>
      <span className="fs-g-stat">
        <b className="fs-num" data-testid="stat-count">
          {fmtCount(p.count)}
        </b>{' '}
        {events}
      </span>
      <span className="fs-g-stat">
        <b className="fs-num">{fmtPct(p.count, p.parentCount)}</b> of parent
      </span>
      {rows.map((r) => (
        <span
          className="fs-g-stat fs-g-stat-param"
          key={`m-${r.param}`}
          data-testid="stat-param"
          aria-busy={!fresh}
        >
          {r.param}: median <b className="fs-num">{num(r.median)}</b>
        </span>
      ))}
      <span className="fs-g-stat">
        <b className="fs-num">{fmtPct(p.count, p.total)}</b> of total
      </span>
      {rows.map((r) => (
        <span
          className="fs-g-stat fs-g-stat-param"
          key={`a-${r.param}`}
          data-testid="stat-mean"
          aria-busy={!fresh}
        >
          {r.param}: mean <b className="fs-num">{num(r.mean)}</b>
        </span>
      ))}
    </div>
  )
}
