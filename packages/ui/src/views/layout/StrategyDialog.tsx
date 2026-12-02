import { type GroupDoc, scopeGroups, scopeSamples, useWorkspace } from '@flowstate/state'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { useMemo, useState } from 'react'
import { Modal, middleEllipsis } from '../../design-system/components'
import { selectedSampleAtom } from '../../shell/atoms'
import { treeRows } from '../gating/lib'
import { addStrategyPage, applyPageToAllSamples } from './actions'
import {
  activeLayoutAtom,
  activePageAtom,
  iterSampleAtom,
  layoutSelectionAtom,
  strategyOpenAtom,
} from './atoms'
import { DEFAULT_STRATEGY, orderedGates, type StrategyOptions, strategyPlots } from './strategy'
import { useActive } from './useActive'

/** Longest name shown in full in this dialog; longer ones keep their start and end. */
const NAME_CHARS = 48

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
  const { doc: full, layout, iter } = useActive()
  const setActive = useSetAtom(activeLayoutAtom)
  const setPage = useSetAtom(activePageAtom)
  const setIter = useSetAtom(iterSampleAtom)
  const setSelection = useSetAtom(layoutSelectionAtom)
  const [opts, setOpts] = useState<StrategyOptions>(DEFAULT_STRATEGY)
  const [perSample, setPerSample] = useState(false)
  /** Per-sample pages for every group's samples, not only the plotted sample's group. */
  const [allGroups, setAllGroups] = useState(false)
  const selSample = useAtomValue(selectedSampleAtom)
  const [picked, setPicked] = useState<string | null>(null)
  // The sample chosen here, else the one drawn in the layout, else the one selected in Gating,
  // else the first sample of a group that has gates.
  const gated = doc.sampleOrder.find(
    (id) => (doc.groups[doc.samples[id]?.groupId ?? '']?.gateOrder.length ?? 0) > 0,
  )
  const sampleId =
    [picked, iter, selSample, gated, doc.sampleOrder[0]].find((id) => !!id && doc.samples[id]) ?? ''
  const sample = doc.samples[sampleId]
  const group = sample ? doc.groups[sample.groupId] : undefined
  // The sample's group, known before any layout exists (first use offers per-sample pages too).
  const inGroup = sample
    ? doc.sampleOrder.filter((id) => doc.samples[id]?.groupId === sample.groupId)
    : []
  const inAll = sample ? scopeSamples(doc, sample.groupId, 'all') : []
  const manyGroups = inAll.length > inGroup.length
  const every = !perSample ? 'one' : allGroups && manyGroups ? 'all' : 'group'
  const rows = useMemo(() => (group ? treeRows(orderedGates(group), new Set()) : []), [group])
  const shown = useMemo(
    () => (group ? under(group, opts.start) : new Set<string>()),
    [group, opts.start],
  )
  const count = group ? strategyPlots(group, opts).length : 0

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
    const covers = full && scopeGroups(doc, full.groupId, full.scope).includes(sample.groupId)
    const made = addStrategyPage(
      sample,
      opts,
      covers ? full : null,
      layout?.pageId ?? null,
      every === 'group' ? inGroup : undefined,
    )
    setOpen(false)
    setPicked(null)
    if (!made) return
    if (every === 'all') {
      // the layout covers every group, then each sample gets its own copy of the page
      const { dispatch } = useWorkspace.getState()
      dispatch({ type: 'updateLayout', id: made.layoutId, patch: { scope: 'all' } })
      const fresh = useWorkspace.getState().doc.layouts[made.layoutId]
      if (fresh) applyPageToAllSamples(fresh, made.pageId, inAll, sample.id)
    }
    setActive(made.layoutId)
    setPage(made.pageId)
    setIter(sample.id)
    setSelection([])
  }

  return (
    <Modal
      title="Gating strategy"
      onClose={() => {
        setOpen(false)
        setPicked(null)
      }}
      testId="strategy-dialog"
      className="fs-lay-strategy"
    >
      <label className="fs-lay-menu-opt">
        Sample
        <select
          value={sample.id}
          aria-label="Strategy sample"
          title={sample.name}
          data-no-tip
          onChange={(e) => {
            setPicked(e.target.value)
            setOpts(DEFAULT_STRATEGY)
          }}
        >
          {doc.groupOrder.map((g) => {
            const ids = doc.sampleOrder.filter((id) => doc.samples[id]?.groupId === g)
            return ids.length === 0 ? null : (
              <optgroup key={g} label={middleEllipsis(doc.groups[g]?.name ?? g, NAME_CHARS)}>
                {ids.map((id) => (
                  <option key={id} value={id} title={doc.samples[id]?.name ?? id}>
                    {middleEllipsis(doc.samples[id]?.name ?? id, NAME_CHARS)}
                  </option>
                ))}
              </optgroup>
            )
          })}
        </select>
      </label>
      <p className="fs-hint">
        One plot per gate: its parent population on the gate's axes, in hierarchy order. Gates on
        the same axes share a plot.
      </p>
      <label className="fs-lay-menu-opt">
        Start from
        <select
          value={opts.start ?? ''}
          aria-label="Start population"
          data-no-tip
          onChange={(e) => setOpts((o) => ({ ...o, start: e.target.value || null, exclude: [] }))}
        >
          <option value="">All events</option>
          {rows.map(({ gate, depth }) => (
            <option key={gate.id} value={gate.id} title={gate.name}>
              {`${'· '.repeat(depth)}${middleEllipsis(gate.name, NAME_CHARS)}`}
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
        {shown.size === 0 && group.gateOrder.length > 0 && (
          <span className="fs-hint">No gates below this population.</span>
        )}
        {group.gateOrder.length === 0 && (
          <span className="fs-hint" data-testid="strategy-no-gates">
            The group “{middleEllipsis(group.name, NAME_CHARS)}” has no gates. Pick a sample from a
            gated group above.
          </span>
        )}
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
      {inAll.length > 1 && (
        <div className="fs-lay-strategy-pages" data-testid="strategy-pages">
          <label className="fs-lay-check">
            <input
              type="checkbox"
              checked={perSample}
              onChange={(e) => setPerSample(e.target.checked)}
            />{' '}
            One page per sample ({allGroups && manyGroups ? inAll.length : inGroup.length})
            <span className="fsx-faint">
              {' '}
              of {allGroups && manyGroups ? 'every group' : middleEllipsis(group.name, NAME_CHARS)}
            </span>
          </label>
          {manyGroups && (
            <label className="fs-lay-check" data-testid="strategy-all-groups">
              <input
                type="checkbox"
                checked={allGroups}
                onChange={(e) => {
                  setAllGroups(e.target.checked)
                  if (e.target.checked) setPerSample(true)
                }}
              />{' '}
              Cover every group ({inAll.length} samples; the layout then shows them all)
            </label>
          )}
        </div>
      )}
      <div className="fs-modal-actions">
        <span className="fsx-spacer" />
        <button
          type="button"
          className="fsx-btn"
          onClick={() => {
            setOpen(false)
            setPicked(null)
          }}
        >
          Cancel
        </button>
        {count > 0 && (
          <button
            type="button"
            className="fsx-btn fsx-btn-primary"
            data-testid="strategy-create"
            onClick={create}
          >
            Add page ({count} {count === 1 ? 'plot' : 'plots'})
          </button>
        )}
      </div>
    </Modal>
  )
}
