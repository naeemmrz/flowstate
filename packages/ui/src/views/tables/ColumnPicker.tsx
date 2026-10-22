import type { GateDoc, TableColumn } from '@flowstate/state'
import { useMemo, useRef, useState } from 'react'
import { Modal } from '../../design-system/components'
import { treeRows } from '../gating/lib'
import { COLUMN_STATS, combinationColumns, type ParamLabels, shortName } from './compute'

const ALL = '__all__'

/**
 * A checklist where Shift+click ticks (or unticks) the whole range from the last clicked row, and
 * "All" / "None" set every row.
 */
function CheckList(props: {
  label: string
  items: { id: string; text: string; depth?: number; title?: string }[]
  picked: Set<string>
  onChange: (next: Set<string>) => void
  disabled?: boolean
}) {
  const last = useRef<number | null>(null)
  const click = (i: number, shift: boolean) => {
    const id = props.items[i]?.id as string
    const next = new Set(props.picked)
    const on = !next.has(id)
    const from = shift && last.current !== null ? Math.min(last.current, i) : i
    const to = shift && last.current !== null ? Math.max(last.current, i) : i
    for (let k = from; k <= to; k++) {
      const x = props.items[k]?.id as string
      if (on) next.add(x)
      else next.delete(x)
    }
    last.current = i
    props.onChange(next)
  }
  return (
    <fieldset className="fsx-cpick-list" aria-label={props.label} disabled={props.disabled}>
      <legend>
        {props.label}{' '}
        <span className="fsx-faint">
          ({props.picked.size}/{props.items.length})
        </span>
      </legend>
      <div className="fsx-cpick-tools">
        <button
          type="button"
          className="fsx-btn fsx-btn-ghost"
          onClick={() => props.onChange(new Set(props.items.map((i) => i.id)))}
        >
          All
        </button>
        <button
          type="button"
          className="fsx-btn fsx-btn-ghost"
          onClick={() => props.onChange(new Set())}
        >
          None
        </button>
      </div>
      <div className="fsx-cpick-items">
        {props.items.map((it, i) => (
          <label
            key={it.id}
            className="fsx-tcheck"
            style={{ paddingLeft: (it.depth ?? 0) * 12 }}
            title={it.title}
          >
            <input
              type="checkbox"
              checked={props.picked.has(it.id)}
              onClick={(e) => click(i, e.shiftKey)}
              readOnly
            />
            {it.text}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

/**
 * Add many columns at once: every ticked population × statistic × parameter (statistics without a
 * parameter once per population). Shift+click ticks a range.
 */
export function ColumnPicker(props: {
  gates: Record<string, GateDoc>
  gateOrder: string[]
  paramNames: string[]
  paramLabels: ParamLabels
  existing: TableColumn[]
  newId: () => string
  onAdd: (cols: TableColumn[]) => void
  onClose: () => void
}) {
  const [pops, setPops] = useState<Set<string>>(new Set())
  const [stats, setStats] = useState<Set<string>>(new Set())
  const [params, setParams] = useState<Set<string>>(new Set())
  const [space, setSpace] = useState<'data' | 'scale'>('data')
  const rows = useMemo(
    () =>
      treeRows(
        props.gateOrder.flatMap((id) => (props.gates[id] ? [props.gates[id] as GateDoc] : [])),
        new Set(),
      ),
    [props.gates, props.gateOrder],
  )
  const popItems = [
    { id: ALL, text: 'All events', depth: 0 },
    ...rows.map(({ gate, depth }) => ({
      id: gate.id,
      text: shortName(props.gates, gate.id),
      depth: depth + 1,
      title: gate.name,
    })),
  ]
  const statItems = COLUMN_STATS.filter((s) => s.id !== 'percent_ancestor').map((s) => ({
    id: s.id,
    text: s.label,
  }))
  const needsParam = [...stats].some((s) => COLUMN_STATS.find((x) => x.id === s)?.needsParam)
  const order = (set: Set<string>, items: { id: string }[]) =>
    items.map((i) => i.id).filter((id) => set.has(id))
  const cols = combinationColumns(
    props.existing,
    order(pops, popItems).map((p) => (p === ALL ? null : p)),
    order(stats, statItems) as TableColumn['stat'][],
    needsParam ? props.paramNames.filter((p) => params.has(p)) : [],
    props.newId,
    space === 'scale' ? 'scale' : undefined,
  )
  const blocked = needsParam && params.size === 0
  return (
    <Modal title="Add columns" onClose={props.onClose} wide testId="column-picker">
      <p className="fs-hint" style={{ marginTop: 0 }}>
        Tick populations, statistics and (for medians and so on) parameters: one column is added for
        every combination. Shift+click ticks a range. Columns the table already has are skipped.
      </p>
      <div className="fsx-cpick">
        <CheckList label="Populations" items={popItems} picked={pops} onChange={setPops} />
        <CheckList label="Statistics" items={statItems} picked={stats} onChange={setStats} />
        <CheckList
          label="Parameters"
          items={props.paramNames.map((p) => ({ id: p, text: props.paramLabels[p] ?? p }))}
          picked={params}
          onChange={setParams}
          disabled={!needsParam}
        />
      </div>
      {needsParam && (
        <label className="fsx-tcheck" style={{ marginTop: 8 }}>
          Space{' '}
          <select
            className="fsx-select"
            aria-label="Space"
            value={space}
            onChange={(e) => setSpace(e.target.value as 'data' | 'scale')}
          >
            <option value="data">data</option>
            <option value="scale">scale (as displayed)</option>
          </select>
        </label>
      )}
      <div className="fs-modal-actions">
        <span className="fsx-faint">
          {blocked ? 'Tick at least one parameter' : `${cols.length} new columns`}
        </span>
        <span className="fsx-spacer" />
        <button type="button" className="fsx-btn" onClick={props.onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
          data-testid="column-picker-add"
          disabled={cols.length === 0 || blocked}
          onClick={() => {
            props.onAdd(cols)
            props.onClose()
          }}
        >
          Add {cols.length} column{cols.length === 1 ? '' : 's'}
        </button>
      </div>
    </Modal>
  )
}
