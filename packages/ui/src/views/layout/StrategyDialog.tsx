import { type GroupDoc, useWorkspace } from '@flowstate/state'
import { useAtom, useSetAtom } from 'jotai'
import { useEffect, useMemo, useRef, useState } from 'react'
import { treeRows } from '../gating/lib'
import { addStrategyPage } from './actions'
import {
  activeLayoutAtom,
  activePageAtom,
  iterSampleAtom,
  layoutSelectionAtom,
  strategyOpenAtom,
} from './atoms'
import { DEFAULT_STRATEGY, orderedGates, type StrategyOptions, strategyPlots } from './strategy'
import { useActive } from './useActive'

/** Gates at or below `start` (all gates for null). */
function under(group: GroupDoc, start: string | null): Set<string> {
  const out = new Set<string>()
  const walk = (p: string | null) => {
    for (const g of Object.values(group.gates))
      if (g.parent === p && !out.has(g.id)) {
        out.add(g.id)
        walk(g.id)
      }
  }
  walk(start)
  return out
}

/**
 * Options of the one-click "Gating strategy" page: start population, branches, plots per row and
 * plot type. Adds the page after the current one (or a new layout when there is none).
 */
export function StrategyDialog() {
  const [open, setOpen] = useAtom(strategyOpenAtom)
  const doc = useWorkspace((s) => s.doc)
  const { doc: full, layout, iter, sampleIds } = useActive()
  const setActive = useSetAtom(activeLayoutAtom)
  const setPage = useSetAtom(activePageAtom)
  const setIter = useSetAtom(iterSampleAtom)
  const setSelection = useSetAtom(layoutSelectionAtom)
  const [opts, setOpts] = useState<StrategyOptions>(DEFAULT_STRATEGY)
  const [every, setEvery] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const sample = doc.samples[iter ?? ''] ?? doc.samples[doc.sampleOrder[0] ?? '']
  const group = sample ? doc.groups[sample.groupId] : undefined
  const inGroup = full && sample && full.groupId === sample.groupId ? sampleIds : []
  const rows = useMemo(() => (group ? treeRows(orderedGates(group), new Set()) : []), [group])
  const shown = useMemo(
    () => (group ? under(group, opts.start) : new Set<string>()),
    [group, opts.start],
  )
  const count = group ? strategyPlots(group, opts).length : 0

  useEffect(() => {
    if (!open) return
    ref.current?.querySelector<HTMLElement>('select,input,button')?.focus()
    const down = (e: PointerEvent) => {
      const t = e.target as HTMLElement
      // The buttons that open it toggle it themselves.
      if (!ref.current?.contains(t) && !t.closest?.('[data-strategy-trigger]')) setOpen(false)
    }
    document.addEventListener('pointerdown', down, true)
    return () => document.removeEventListener('pointerdown', down, true)
  }, [open, setOpen])

  if (!open || !sample || !group) return null
  const excluded = new Set(opts.exclude)
  const hiddenBy = (id: string): boolean => {
    for (let p = group.gates[id]?.parent ?? null; p; p = group.gates[p]?.parent ?? null)
      if (excluded.has(p)) return true
    return false
  }
  const toggle = (id: string) =>
    setOpts((o) => ({
      ...o,
      exclude: o.exclude.includes(id) ? o.exclude.filter((x) => x !== id) : [...o.exclude, id],
    }))

  const create = () => {
    const made = addStrategyPage(
      sample,
      opts,
      full && full.groupId === sample.groupId ? full : null,
      layout?.pageId ?? null,
      every ? inGroup : undefined,
    )
    setOpen(false)
    if (!made) return
    setActive(made.layoutId)
    setPage(made.pageId)
    setIter(sample.id)
    setSelection([])
  }

  return (
    <div
      ref={ref}
      className="fs-lay-strategy"
      role="dialog"
      aria-label="Gating strategy"
      data-testid="strategy-dialog"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          setOpen(false)
        }
      }}
    >
      <header className="fs-lay-ih">
        <strong>Gating strategy</strong>
        <span className="fs-lay-muted">{sample.name}</span>
      </header>
      <p className="fs-hint">
        One plot per gate: its parent population on the gate's axes, in hierarchy order. Gates on
        the same axes share a plot.
      </p>
      <label className="fs-lay-menu-opt">
        Start from
        <select
          value={opts.start ?? ''}
          aria-label="Start population"
          onChange={(e) => setOpts((o) => ({ ...o, start: e.target.value || null, exclude: [] }))}
        >
          <option value="">All events</option>
          {rows.map(({ gate, depth }) => (
            <option key={gate.id} value={gate.id}>
              {`${'· '.repeat(depth)}${gate.name}`}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="fs-lay-strategy-tree" aria-label="Branches to include">
        <legend>Include</legend>
        {rows
          .filter(({ gate }) => shown.has(gate.id))
          .map(({ gate, depth }) => (
            <label
              key={gate.id}
              className="fs-lay-check"
              style={{ paddingLeft: depth * 12 }}
              title="Leave this gate and everything below it out"
            >
              <input
                type="checkbox"
                checked={!excluded.has(gate.id) && !hiddenBy(gate.id)}
                disabled={hiddenBy(gate.id)}
                onChange={() => toggle(gate.id)}
              />{' '}
              {gate.name}
            </label>
          ))}
        {shown.size === 0 && <span className="fs-hint">No gates below this population.</span>}
      </fieldset>
      <label className="fs-lay-menu-opt">
        Plots per row
        <select
          value={opts.cols}
          aria-label="Plots per row"
          onChange={(e) => setOpts((o) => ({ ...o, cols: Number(e.target.value) }))}
        >
          <option value={0}>Auto</option>
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <label className="fs-lay-menu-opt">
        Plot type
        <select
          value={opts.kind}
          aria-label="Strategy plot type"
          onChange={(e) =>
            setOpts((o) => ({ ...o, kind: e.target.value as StrategyOptions['kind'] }))
          }
        >
          <option value="density">Density</option>
          <option value="contour">Contour</option>
          <option value="dot">Dot</option>
        </select>
      </label>
      {inGroup.length > 1 && (
        <label className="fs-lay-check">
          <input type="checkbox" checked={every} onChange={(e) => setEvery(e.target.checked)} /> One
          page per sample ({inGroup.length})
        </label>
      )}
      <div className="fs-lay-row">
        <button type="button" className="fs-lay-btn" onClick={() => setOpen(false)}>
          Cancel
        </button>
        <button
          type="button"
          className="fs-lay-btn fs-lay-primary"
          data-testid="strategy-create"
          disabled={count === 0}
          onClick={create}
        >
          Add page ({count} {count === 1 ? 'plot' : 'plots'})
        </button>
      </div>
    </div>
  )
}
