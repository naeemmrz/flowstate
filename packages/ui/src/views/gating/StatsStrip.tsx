import type { Engine } from '@flowstate/engine'
import { shortenMiddle } from '@flowstate/plot-engine'
import type { Dim, Gate } from '@flowstate/schemas'
import { useAtom } from 'jotai'
import { useEffect, useRef, useState } from 'react'
import { stripScaleAtom } from './atoms'
import { fmtCount, fmtNum, fmtPct } from './lib'
import { SignedName } from './SignedName'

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
export function StatsStrip(props: Props) {
  // one entry per parameter: a plot with the same parameter on both axes shows it once (two entries
  // with one key would leave a stale one behind)
  const p = {
    ...props,
    dims: props.dims.filter((d, i) => props.dims.findIndex((e) => e.param === d.param) === i),
  }
  // Stats are kept with the population + axes they were computed for: never shown for another.
  const [got, setGot] = useState<{ key: string; rows: Row[] }>({ key: '', rows: [] })
  const [scaled, setScaled] = useAtom(stripScaleAtom)
  const seq = useRef(0)
  const key = JSON.stringify([p.engineId, p.compVersion, p.chain, p.pop, p.dims, scaled])
  const setRows = (rows: Row[]) => setGot({ key, rows })
  // biome-ignore lint/correctness/useExhaustiveDependencies: key encodes the inputs
  useEffect(() => {
    if (!p.engine || !p.engineId || p.dims.length === 0) return setRows([])
    const mine = ++seq.current
    const engine = p.engine
    const t = setTimeout(() => {
      // Data values and (for the entries switched to it) the displayed scale: one request each.
      const ask = (space: 'raw' | 'scale') => {
        const want = p.dims.filter((d) =>
          (['median', 'mean'] as const).some(
            (s) => !!scaled[`${s}|${d.param}`] === (space === 'scale'),
          ),
        )
        return want.length === 0
          ? Promise.resolve(null)
          : engine.stats({
              sample: p.engineId as string,
              gates: p.chain,
              populations: [p.pop],
              params: want,
              stats: ['median', 'mean'],
              space,
            })
      }
      Promise.all([ask('raw'), ask('scale')])
        .then(([raw, scale]) => {
          if (mine !== seq.current) return
          const k = p.pop ?? '__all__'
          const pick = (s: 'median' | 'mean', param: string) =>
            ((scaled[`${s}|${param}`] ? scale : raw)?.results[k]?.params[param]?.[s] ?? null) as
              | number
              | null
          setRows(
            p.dims.map((d) => ({
              param: d.param,
              median: pick('median', d.param),
              mean: pick('mean', d.param),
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
  // a population with no events has no median or mean (never another population's value)
  const empty = p.count === 0
  const num = (v: number | null) => (empty ? '–' : fresh ? fmtNum(v) : '…')
  const tag = (s: string, param: string) => (scaled[`${s}|${param}`] ? ' (scale)' : '')
  /** Switch one entry between data values and the displayed scale. */
  const spaceBtn = (s: 'median' | 'mean', param: string) => {
    const on = !!scaled[`${s}|${param}`]
    return (
      <button
        type="button"
        className="fs-g-spacebtn"
        data-testid={`stat-space-${s}`}
        aria-label={`${param} ${s}: ${on ? 'scale (as displayed)' : 'data'}; click to use ${on ? 'data' : 'scale'}`}
        title={`Space: ${on ? 'scale (as displayed)' : 'data'}. Click for ${on ? 'data values' : 'the displayed (transformed) scale'}.`}
        onClick={() =>
          setScaled((o) => {
            const { [`${s}|${param}`]: was, ...rest } = o
            return was ? rest : { ...rest, [`${s}|${param}`]: true }
          })
        }
      >
        {on ? 'scale' : 'data'}
      </button>
    )
  }
  const events = p.count === 1 ? 'event' : 'events'
  const path = p.path.replace(/^\//, '')
  const parts = [
    path,
    `${fmtCount(p.count)} ${events}`,
    `${fmtPct(p.count, p.parentCount)} of parent`,
    `${fmtPct(p.count, p.total)} of total`,
    ...rows.map(
      (r) =>
        `${r.param}: median ${num(r.median)}${tag('median', r.param)} · mean ${num(r.mean)}${tag('mean', r.param)}`,
    ),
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
      <span className="fs-g-statpath" title={path}>
        <SignedName name={shortenMiddle(path, 40)} />
      </span>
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
          aria-busy={!fresh && !empty}
        >
          {r.param}: median <b className="fs-num">{num(r.median)}</b> {spaceBtn('median', r.param)}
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
          aria-busy={!fresh && !empty}
        >
          {r.param}: mean <b className="fs-num">{num(r.mean)}</b> {spaceBtn('mean', r.param)}
        </span>
      ))}
    </div>
  )
}
