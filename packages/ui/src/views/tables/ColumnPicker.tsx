import type { GateDoc, TableColumn } from '@flowstate/state'
import { useMemo, useRef, useState } from 'react'
import { Modal } from '../../design-system/components'
import { treeRows } from '../gating/lib'
import {
  COLUMN_STATS,
  columnIdentity,
  combinationColumns,
  type ParamLabels,
  shortName,
} from './compute'

const ALL = '__all__'
/** Quick statistics of the picker: the ones nearly every table wants. */
const COMMON_STATS: { id: TableColumn['stat']; label: string }[] = [
  { id: 'percent_parent', label: '% of parent' },
  { id: 'count', label: 'Count' },
  { id: 'median', label: 'Median' },
]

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
          ({props.items.filter((i) => props.picked.has(i.id)).length}/{props.items.length})
        </span>
      </legend>
      <div className="fsx-cpick-tools">
        <button
          type="button"
          className="fsx-btn fsx-btn-ghost"
          onClick={() =>
            props.onChange(new Set([...props.picked, ...props.items.map((i) => i.id)]))
          }
        >
          All
        </button>
        <button
          type="button"
          className="fsx-btn fsx-btn-ghost"
          onClick={() => {
            const shown = new Set(props.items.map((i) => i.id))
            props.onChange(new Set([...props.picked].filter((id) => !shown.has(id))))
          }}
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
  const [query, setQuery] = useState('')
  const rows = useMemo(
    () =>
      treeRows(
        props.gateOrder.flatMap((id) => (props.gates[id] ? [props.gates[id] as GateDoc] : [])),
        new Set(),
      ),
    [props.gates, props.gateOrder],
  )
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const shows = (text: string) => words.every((w) => text.toLowerCase().includes(w))
  const allPopItems = [
    { id: ALL, text: 'All events', depth: 0, title: '' },
    ...rows.map(({ gate, depth }) => ({
      id: gate.id,
      text: shortName(props.gates, gate.id),
      depth: depth + 1,
      title: gate.name,
    })),
  ]
  const popItems = allPopItems.filter((i) => shows(i.text) || shows(i.title))
  const statItems = COLUMN_STATS.filter(
    (s) => s.id !== 'percent_ancestor' && s.id !== 'absolute_count',
  ).map((s) => ({
    id: s.id,
    text: s.label,
  }))
  const needsParam = [...stats].some((s) => COLUMN_STATS.find((x) => x.id === s)?.needsParam)
  const paramItems = props.paramNames
    .map((p) => ({ id: p, text: props.paramLabels[p] ?? p }))
    .filter((i) => shows(i.text) || shows(i.id))
  // ticked items stay in the result when the search hides them
  const order = (set: Set<string>, items: { id: string }[]) =>
    items.map((i) => i.id).filter((id) => set.has(id))
  const cols = combinationColumns(
    props.existing,
    order(pops, allPopItems).map((p) => (p === ALL ? null : p)),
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
      <div className="fsx-toolbar fsx-cpick-quick">
        <input
          className="fsx-input"
          type="search"
          aria-label="Search populations and parameters"
          placeholder="Search populations and parameters"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <span className="fsx-muted">Common statistics</span>
        {COMMON_STATS.map((c) => (
          <button
            key={c.id}
            type="button"
            className={`fsx-btn ${stats.has(c.id) ? 'fsx-btn-primary' : ''}`}
            aria-pressed={stats.has(c.id)}
            onClick={() =>
              setStats((cur) => {
                const next = new Set(cur)
                if (next.has(c.id)) next.delete(c.id)
                else next.add(c.id)
                return next
              })
            }
          >
            {c.label}
          </button>
        ))}
      </div>
      <div className="fsx-cpick">
        <CheckList label="Populations" items={popItems} picked={pops} onChange={setPops} />
        <CheckList label="Statistics" items={statItems} picked={stats} onChange={setStats} />
        <CheckList
          label="Parameters"
          items={paramItems}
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

/** A column the Find box can add: its words are matched against what the user types. */
export interface FoundColumn {
  key: string
  text: string
  col: Omit<TableColumn, 'id'>
}

const STAT_WORDS: Record<string, string> = {
  count: 'count events number',
  percent_parent: '% percent parent frequency',
  median: 'median mfi',
}

/**
 * Columns matching what was typed: words in any order against "<population> <statistic>
 * <parameter>" (`cd25 parent`, `b count`, `median cd69 cd4`). With nothing typed, the common
 * statistics of `focus` (the population picked in the bar): % of parent, count, median of each
 * marker. Columns the table already has are left out.
 */
export function findColumns(
  q: string,
  o: {
    gates: Record<string, GateDoc>
    gateOrder: string[]
    paramNames: string[]
    paramLabels: ParamLabels
    existing: TableColumn[]
    focus: string
  },
  limit = 8,
): FoundColumn[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const have = new Set(
    o.existing.map((c) => `${c.population ?? ''}|${c.stat}|${c.param ?? ''}|${c.space ?? ''}`),
  )
  const pops: (string | null)[] = [null, ...o.gateOrder.filter((g) => o.gates[g])]
  const out: FoundColumn[] = []
  const stats = ['percent_parent', 'count', 'median'] as const
  for (const pop of pops) {
    if (words.length === 0 && (pop ?? '') !== o.focus) continue
    const popName = pop ? shortName(o.gates, pop) : 'All events'
    const full = pop ? (o.gates[pop]?.name ?? '') : ''
    for (const stat of stats) {
      if (stat === 'percent_parent' && pop === null) continue
      for (const param of stat === 'median' ? o.paramNames : [null]) {
        const key = `${pop ?? ''}|${stat}|${param ?? ''}|`
        if (have.has(key)) continue
        const label = COLUMN_STATS.find((s) => s.id === stat)?.label ?? stat
        const pName = param ? (o.paramLabels[param] ?? param) : ''
        const col = { population: pop, stat, param, label: '' }
        // listed as the column header will read
        const text = columnIdentity({ ...col, id: '' }, o.gates, o.paramLabels)
        const hay =
          `${popName} ${full} ${label} ${STAT_WORDS[stat]} ${pName} ${param ?? ''}`.toLowerCase()
        if (!words.every((w) => hay.includes(w))) continue
        out.push({ key, text, col })
      }
    }
  }
  // names that start with the first word come first, then the statistic order above
  const w0 = words[0]
  if (w0)
    out.sort(
      (a, b) =>
        Number(b.text.toLowerCase().startsWith(w0)) - Number(a.text.toLowerCase().startsWith(w0)),
    )
  return out.slice(0, limit)
}
