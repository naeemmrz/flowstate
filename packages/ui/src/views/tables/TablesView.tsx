import {
  DEFAULT_GROUP_ID,
  newId,
  type SampleDoc,
  type TableColumn,
  useWorkspace,
} from '@flowstate/state'
import { useAtom } from 'jotai'
import { Copy, Download, Plus, Table2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { downloadBytes, safeFileName, withBom } from '../../project'
import '../../project/ui.css'
import {
  buildRows,
  COLUMN_STATS,
  columnLabel,
  formatCell,
  isMetaColumn,
  metaColumn,
  serializeTable,
  sortRows,
  templateCountsAndParent,
} from './compute'
import { selectedTableAtom } from './state'
import './tables.css'
import { useTableStats } from './useTableStats'

export function TablesView() {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const [selected, setSelected] = useAtom(selectedTableAtom)
  const table = selected ? doc.tables[selected] : undefined
  const group = table ? doc.groups[table.groupId] : undefined
  const [sort, setSort] = useState<{ col: number | null; dir: 'asc' | 'desc' }>({
    col: null,
    dir: 'asc',
  })
  const [copied, setCopied] = useState(false)

  const samples = useMemo(
    () =>
      table
        ? doc.sampleOrder.flatMap((id) =>
            doc.samples[id]?.groupId === table.groupId ? [doc.samples[id] as SampleDoc] : [],
          )
        : [],
    [doc.sampleOrder, doc.samples, table],
  )
  const sampleIds = useMemo(() => samples.map((s) => s.id), [samples])
  const stats = useTableStats(table, sampleIds)
  const gates = group?.gates ?? {}
  const rows = useMemo(
    () => (table ? sortRows(buildRows(table, samples, stats.data, gates), sort.col, sort.dir) : []),
    [table, samples, stats.data, gates, sort],
  )

  const create = (template: 'blank' | 'counts', groupId: string) => {
    const g = doc.groups[groupId]
    const id = newId()
    dispatch({
      type: 'addTable',
      table: {
        id,
        name: template === 'counts' ? 'Counts and % parent' : 'Untitled table',
        groupId,
        columns:
          template === 'counts' && g ? templateCountsAndParent(g.gates, g.gateOrder, newId) : [],
      },
    })
    setSelected(id)
  }

  const addColumn = (c: Omit<TableColumn, 'id'>) => {
    if (table)
      dispatch({
        type: 'updateTable',
        table: { ...table, columns: [...table.columns, { ...c, id: newId() }] },
      })
  }

  const exportCsv = (excel: boolean) => {
    if (!table) return
    const csv = serializeTable(table, rows, gates)
    downloadBytes(
      `${safeFileName(table.name)}.csv`,
      excel ? withBom(csv) : csv,
      'text/csv;charset=utf-8',
    )
  }
  const copyTsv = async () => {
    if (!table) return
    await navigator.clipboard.writeText(serializeTable(table, rows, gates, '\t'))
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const defaultGroup = doc.groupOrder[0] ?? DEFAULT_GROUP_ID

  return (
    <div className="fsx-tbl">
      <nav className="fsx-tbl-list" aria-label="Tables">
        <div className="fsx-toolbar">
          <strong>Tables</strong>
          <span className="fsx-spacer" />
          <button
            type="button"
            className="fsx-btn fsx-btn-ghost"
            aria-label="New blank table"
            onClick={() => create('blank', table?.groupId ?? defaultGroup)}
          >
            <Plus size={14} />
          </button>
        </div>
        <div role="listbox" aria-label="Tables">
          {doc.tableOrder.map((id) => {
            const t = doc.tables[id]
            if (!t) return null
            return (
              <div
                key={id}
                role="option"
                tabIndex={0}
                className="fsx-tbl-item"
                aria-selected={selected === id}
                onClick={() => setSelected(id)}
                onKeyDown={(e) => e.key === 'Enter' && setSelected(id)}
              >
                <span style={{ fontWeight: 500 }}>{t.name}</span>
                <span className="fsx-faint">
                  {t.columns.length} columns · {doc.groups[t.groupId]?.name ?? '?'}
                </span>
              </div>
            )
          })}
        </div>
        <div style={{ padding: 8, borderTop: '1px solid var(--fs-border)' }}>
          <button
            type="button"
            className="fsx-btn"
            style={{ width: '100%' }}
            onClick={() => create('counts', table?.groupId ?? defaultGroup)}
            title="One column of count and % of parent per gate in the group"
          >
            <Table2 size={14} /> Counts &amp; % parent template
          </button>
        </div>
      </nav>

      <div className="fsx-tbl-main">
        {!table ? (
          <div className="fs-empty">
            <h2>{doc.tableOrder.length ? 'Select a table' : 'No tables yet'}</h2>
            <p>
              A table has one row per sample and one column per population statistic. Start from the
              template, then add columns for medians, percentages or keywords.
            </p>
            <button
              type="button"
              className="fsx-btn fsx-btn-primary"
              onClick={() => create('counts', defaultGroup)}
            >
              Create counts &amp; % parent table
            </button>
          </div>
        ) : (
          <>
            <AddColumnBar
              gates={gates}
              gateOrder={group?.gateOrder ?? []}
              paramNames={samples[0]?.params.map((p) => p.name) ?? []}
              keywords={[...new Set(samples.flatMap((s) => Object.keys(s.keywords)))].sort()}
              tags={[...new Set(samples.flatMap((s) => Object.keys(s.tags)))].sort()}
              onAdd={addColumn}
            />
            <div className="fsx-toolbar">
              <button type="button" className="fsx-btn" onClick={() => void copyTsv()}>
                <Copy size={14} /> {copied ? 'Copied' : 'Copy as TSV'}
              </button>
              <button type="button" className="fsx-btn" onClick={() => exportCsv(false)}>
                <Download size={14} /> CSV
              </button>
              <button
                type="button"
                className="fsx-btn"
                onClick={() => exportCsv(true)}
                title="UTF-8 with byte order mark so Excel reads it correctly"
              >
                <Download size={14} /> Excel CSV
              </button>
              <span className="fsx-spacer" />
              <span className="fsx-muted fs-num">
                {stats.total > 0 && stats.done < stats.total
                  ? `Computing ${stats.done}/${stats.total}…`
                  : `${samples.length} samples`}
              </span>
            </div>
            {stats.total > 0 && stats.done < stats.total && (
              <div
                className="fsx-tbl-progress"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={stats.total}
                aria-valuenow={stats.done}
                style={{ transform: `scaleX(${stats.done / stats.total})` }}
              />
            )}
            {Object.keys(stats.errors).length > 0 && (
              <div className="fsx-error" role="alert" style={{ padding: '6px 12px' }}>
                {Object.entries(stats.errors).map(([id, m]) => (
                  <div key={id}>
                    {doc.samples[id]?.name}: {m}
                  </div>
                ))}
              </div>
            )}
            <div className="fsx-scroll" style={{ flex: 1 }}>
              {table.columns.length === 0 ? (
                <div className="fs-empty" style={{ height: 200 }}>
                  <p>
                    Add a column above: pick a population, a statistic and (for medians and so on) a
                    parameter.
                  </p>
                </div>
              ) : samples.length === 0 ? (
                <div className="fs-empty" style={{ height: 200 }}>
                  <p>The group “{group?.name}” has no samples.</p>
                </div>
              ) : (
                <table className="fsx-tbl-grid" aria-label={table.name}>
                  <thead>
                    <tr>
                      <th
                        onClick={() =>
                          setSort((s) => ({
                            col: -1,
                            dir: s.col === -1 && s.dir === 'asc' ? 'desc' : 'asc',
                          }))
                        }
                      >
                        Sample
                      </th>
                      {table.columns.map((c, i) => (
                        <th
                          key={c.id}
                          title={columnLabel(c, gates)}
                          onClick={() =>
                            setSort((s) => ({
                              col: i,
                              dir: s.col === i && s.dir === 'asc' ? 'desc' : 'asc',
                            }))
                          }
                          aria-sort={
                            sort.col === i
                              ? sort.dir === 'asc'
                                ? 'ascending'
                                : 'descending'
                              : 'none'
                          }
                        >
                          {columnLabel(c, gates)}
                          {sort.col === i ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.sample.id}>
                        <td>{r.sample.name}</td>
                        {table.columns.map((c, i) => {
                          const v = r.cells[i] ?? null
                          return (
                            <td key={c.id} data-meta={isMetaColumn(c)}>
                              {isMetaColumn(c)
                                ? String(v ?? '')
                                : formatCell(c, typeof v === 'number' ? v : null)}
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function AddColumnBar(props: {
  gates: Record<string, { name: string }>
  gateOrder: string[]
  paramNames: string[]
  keywords: string[]
  tags: string[]
  onAdd: (c: Omit<TableColumn, 'id'>) => void
}) {
  const [pop, setPop] = useState<string>('')
  const [stat, setStat] = useState<TableColumn['stat']>('count')
  const [param, setParam] = useState<string>(props.paramNames[0] ?? '')
  const needsParam = COLUMN_STATS.find((s) => s.id === stat)?.needsParam ?? false
  const popValid = !(stat === 'percent_parent' && pop === '')
  return (
    <div className="fsx-toolbar" role="toolbar" aria-label="Add column">
      <select
        className="fsx-select"
        aria-label="Population"
        value={pop}
        onChange={(e) => setPop(e.target.value)}
      >
        <option value="">All events</option>
        {props.gateOrder.map((id) => (
          <option key={id} value={id}>
            {props.gates[id]?.name ?? id}
          </option>
        ))}
      </select>
      <select
        className="fsx-select"
        aria-label="Statistic"
        value={stat}
        onChange={(e) => setStat(e.target.value as TableColumn['stat'])}
      >
        {COLUMN_STATS.map((s) => (
          <option key={s.id} value={s.id}>
            {s.label}
          </option>
        ))}
      </select>
      {needsParam && (
        <select
          className="fsx-select"
          aria-label="Parameter"
          value={param}
          onChange={(e) => setParam(e.target.value)}
        >
          {props.paramNames.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
      )}
      <button
        type="button"
        className="fsx-btn fsx-btn-primary"
        disabled={!popValid || (needsParam && !param)}
        title={popValid ? undefined : '% of parent needs a gated population'}
        onClick={() =>
          props.onAdd({
            population: pop || null,
            stat,
            param: needsParam ? param : null,
            label: '',
          })
        }
      >
        <Plus size={14} /> Add column
      </button>
      <span className="fsx-faint">|</span>
      <select
        className="fsx-select"
        aria-label="Add keyword column"
        value=""
        onChange={(e) => {
          const v = e.target.value
          if (!v) return
          const [kind, key] = [v.slice(0, v.indexOf(':')), v.slice(v.indexOf(':') + 1)]
          props.onAdd(metaColumn('', kind as 'kw' | 'tag', key))
        }}
      >
        <option value="">+ keyword / tag…</option>
        {props.keywords.map((k) => (
          <option key={`kw:${k}`} value={`kw:${k}`}>
            {k}
          </option>
        ))}
        {props.tags.map((k) => (
          <option key={`tag:${k}`} value={`tag:${k}`}>
            # {k}
          </option>
        ))}
      </select>
    </div>
  )
}
