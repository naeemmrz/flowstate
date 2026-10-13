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
  const [rows, setRows] = useState<Row[]>([])
  const seq = useRef(0)
  const key = JSON.stringify([p.engineId, p.compVersion, p.chain, p.pop, p.dims])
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

  return (
    <div className="fs-g-stats" role="status" aria-label="Population statistics">
      <span className="fs-g-statpath" title={p.path}>
        {p.path}
      </span>
      <span className="fs-g-stat">
        <b className="fs-num" data-testid="stat-count">
          {fmtCount(p.count)}
        </b>{' '}
        events
      </span>
      <span className="fs-g-stat">
        <b className="fs-num">{fmtPct(p.count, p.parentCount)}</b> of parent
      </span>
      <span className="fs-g-stat">
        <b className="fs-num">{fmtPct(p.count, p.total)}</b> of total
      </span>
      {rows.map((r) => (
        <span className="fs-g-stat" key={r.param}>
          {r.param}: median <b className="fs-num">{fmtNum(r.median)}</b> · mean{' '}
          <b className="fs-num">{fmtNum(r.mean)}</b>
        </span>
      ))}
    </div>
  )
}
