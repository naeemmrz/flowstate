import { newId, type SampleDoc, type TableColumn, useWorkspace } from '@flowstate/state'
import { zipSync } from 'fflate'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { Copy, Download, PanelLeftClose, PanelLeftOpen, Plus, Table2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { commands } from '../../commands/registry'
import { EmptyState, IconButton, PanelHeader } from '../../design-system/components'
import { downloadBytes, safeFileName, withBom } from '../../project'
import '../../project/ui.css'
import {
  LEFT_DEFAULTS,
  leftWidthsAtom,
  selectedGroupAtom,
  selectedSampleAtom,
  viewAtom,
} from '../../shell/atoms'
import {
  buildRows,
  COLUMN_STATS,
  COUNTS_TABLE_NAME,
  columnIdentity,
  columnPath,
  columnTitle,
  DECIMALS,
  formatCell,
  isMetaColumn,
  isMissingColumn,
  metaColumn,
  type ParamLabels,
  paramLabelsOf,
  pickTableGroup,
  plainFileName,
  rankKeywords,
  serializeLong,
  serializePrism,
  serializeTable,
  sortRows,
  subsampleText,
  templateCountsAndParent,
  uniqueTableName,
} from './compute'
import { KeywordPicker } from './KeywordPicker'
import { selectedTableAtom } from './state'
import './tables.css'
import { groupLabel } from '../workspace/samples'
import { useTableStats } from './useTableStats'

type ExportFormat = 'csv' | 'excel' | 'long' | 'prism'
const lastTableKey = (docId: string) => `fs.tables.last.${docId}`
const LEFT_PREV_KEY = 'fs.tables.leftPrev'
const LEFT_DEFAULT = LEFT_DEFAULTS.tables ?? 240
/** `Counts and % parent`, or a numbered copy of it. */
const isCountsName = (n: string) =>
  n.startsWith(COUNTS_TABLE_NAME) && /^( \(\d+\))?$/.test(n.slice(COUNTS_TABLE_NAME.length))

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
  const setView = useSetAtom(viewAtom)
  /** A table was just created: move focus to it once it is on screen. */
  const focusNew = useRef(false)
  const gridRef = useRef<HTMLElement>(null)

  // The last table shown in this workspace comes back after a reload; else (a project just
  // opened, say) its first table is shown.
  useEffect(() => {
    if (selected && doc.tables[selected]) {
      try {
        localStorage.setItem(lastTableKey(doc.id), selected)
      } catch {
        // storage unavailable: nothing is remembered
      }
      return
    }
    let last: string | null = null
    try {
      last = localStorage.getItem(lastTableKey(doc.id))
    } catch {
      // storage unavailable: fall back to the first table
    }
    const next = last && doc.tables[last] ? last : doc.tableOrder.find((id) => doc.tables[id])
    if (next && next !== selected) setSelected(next)
  }, [selected, doc.id, doc.tables, doc.tableOrder, setSelected])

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
  const pl = useMemo(() => paramLabelsOf(samples), [samples])
  const rows = useMemo(
    () =>
      table
        ? sortRows(
            buildRows(table, samples, stats.data, gates, group?.tailored),
            sort.col,
            sort.dir,
          )
        : [],
    [table, samples, stats.data, gates, group?.tailored, sort],
  )

  const wsGroup = useAtomValue(selectedGroupAtom)
  const wsSample = useAtomValue(selectedSampleAtom)
  /** New tables bind to the group being worked on, never to an empty group. */
  const workGroup = () => pickTableGroup(doc, [wsGroup, doc.samples[wsSample ?? '']?.groupId])

  const create = (template: 'blank' | 'counts') => {
    const groupId = workGroup()
    const g = doc.groups[groupId]
    const tables = doc.tableOrder.flatMap((t) => (doc.tables[t] ? [doc.tables[t]] : []))
    if (template === 'counts') {
      // A second click shows the group's existing table instead of a same-named copy.
      const same = tables.find((t) => t.groupId === groupId && isCountsName(t.name))
      if (same) {
        if (same.id === selected) gridRef.current?.focus()
        else {
          focusNew.current = true
          setSelected(same.id)
        }
        return
      }
    }
    const id = newId()
    dispatch({
      type: 'addTable',
      table: {
        id,
        name: uniqueTableName(tables, template === 'counts' ? COUNTS_TABLE_NAME : 'Untitled table'),
        groupId,
        columns:
          template === 'counts' && g ? templateCountsAndParent(g.gates, g.gateOrder, newId) : [],
      },
    })
    focusNew.current = true
    setSelected(id)
  }

  useEffect(() => {
    if (!focusNew.current || !table) return
    focusNew.current = false
    gridRef.current?.focus()
  }, [table])

  const addColumn = (c: Omit<TableColumn, 'id'>) => {
    if (table)
      dispatch({
        type: 'updateTable',
        table: { ...table, columns: [...table.columns, { ...c, id: newId() }] },
      })
  }

  const exportCsv = (format: ExportFormat) => {
    if (!table) return
    const base = table.name.trim() || 'table'
    if (format === 'prism') {
      // One grouped table per statistic (Prism imports one table per file); several are zipped.
      const parts = serializePrism(table, rows, gates, pl)
      const stem = `${plainFileName(base)}_prism`
      if (parts.length === 0) return
      if (parts.length === 1) {
        downloadBytes(`${stem}.csv`, withBom(parts[0]?.csv ?? ''), 'text/csv;charset=utf-8')
        return
      }
      const enc = new TextEncoder()
      const files: Record<string, Uint8Array> = {}
      for (const p of parts) {
        let name = `${stem}_${plainFileName(p.statistic)}.csv`
        for (let i = 2; files[name]; i++) name = `${stem}_${plainFileName(p.statistic)}_${i}.csv`
        files[name] = enc.encode(withBom(p.csv))
      }
      downloadBytes(`${stem}.zip`, zipSync(files, { level: 6 }), 'application/zip')
      return
    }
    const csv =
      format === 'long'
        ? serializeLong(table, rows, gates, pl)
        : serializeTable(table, rows, gates, ',', pl)
    downloadBytes(
      `${safeFileName(base)}${format === 'long' ? '_long' : ''}.csv`,
      // Headers hold "·": a BOM lets Excel read every variant as UTF-8 (R and pandas skip it).
      withBom(csv),
      'text/csv;charset=utf-8',
    )
  }
  const copyTsv = async () => {
    if (!table) return
    await navigator.clipboard.writeText(serializeTable(table, rows, gates, '\t', pl))
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  // Left panel: collapsible, the width it had is restored on reopening.
  const [lefts, setLefts] = useAtom(leftWidthsAtom)
  const collapsed = lefts.tables === 0
  const toggleLeft = () => {
    try {
      if (collapsed)
        setLefts({ tables: Number(localStorage.getItem(LEFT_PREV_KEY)) || LEFT_DEFAULT })
      else {
        localStorage.setItem(LEFT_PREV_KEY, String(lefts.tables ?? LEFT_DEFAULT))
        setLefts({ tables: 0 })
      }
    } catch {
      setLefts({ tables: collapsed ? LEFT_DEFAULT : 0 })
    }
  }

  // Palette commands while this view is open (the shell navigates here and runs them).
  const live = useRef({ create, exportCsv, table })
  live.current = { create, exportCsv, table }
  useEffect(
    () =>
      commands.registerAll([
        {
          id: 'tables.create',
          title: `Create table (${COUNTS_TABLE_NAME})`,
          group: 'Workspace',
          run: () => live.current.create('counts'),
        },
        {
          id: 'tables.exportCsv',
          title: 'Export table as CSV',
          group: 'Workspace',
          when: () => !!live.current.table,
          run: () => live.current.exportCsv('csv'),
        },
      ]),
    [],
  )

  if (doc.sampleOrder.length === 0 && doc.tableOrder.length === 0)
    return (
      <EmptyState
        icon={Table2}
        title="No samples yet"
        hint="Import FCS files and gate populations, then build tables of counts and statistics here."
        action={{ label: 'Go to Workspace', onClick: () => setView('workspace') }}
      />
    )

  return (
    <div className="fsx-tbl" data-collapsed={collapsed || undefined}>
      <nav className="fsx-tbl-list" aria-label="Tables" hidden={collapsed}>
        <PanelHeader title="Tables">
          <IconButton icon={Plus} label="New blank table" onClick={() => create('blank')} />
          <IconButton icon={PanelLeftClose} label="Hide tables list" onClick={toggleLeft} />
        </PanelHeader>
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
                <span className="fsx-muted">
                  {t.columns.length} column{t.columns.length === 1 ? '' : 's'} ·{' '}
                  {groupLabel(doc.groups[t.groupId]?.name ?? '?')}
                </span>
              </div>
            )
          })}
        </div>
        {doc.tableOrder.length > 0 && (
          <div style={{ padding: 8, borderTop: '1px solid var(--fs-border)' }}>
            <button
              type="button"
              className="fsx-btn"
              style={{
                width: '100%',
                boxSizing: 'border-box',
                height: 'auto',
                minHeight: 28,
                whiteSpace: 'normal',
                justifyContent: 'center',
              }}
              onClick={() => create('counts')}
              title="New table: count and % of parent of every gate, for the group you are working in (shows the group's table if it exists)"
            >
              <Plus size={14} /> {COUNTS_TABLE_NAME}
            </button>
          </div>
        )}
      </nav>

      <div className="fsx-tbl-main">
        {!table ? (
          <EmptyState
            icon={Table2}
            title={doc.tableOrder.length ? 'Select a table' : 'No tables yet'}
            hint="A table has one row per sample and one column per population statistic. Start with counts and % parent, then add medians, percentages or keywords."
            action={{
              label: `Create ${COUNTS_TABLE_NAME.toLowerCase()} table`,
              onClick: () => create('counts'),
            }}
            secondary={
              collapsed && (
                <button type="button" className="fsx-btn fsx-btn-ghost" onClick={toggleLeft}>
                  <PanelLeftOpen size={14} /> Show tables list
                </button>
              )
            }
          />
        ) : (
          <>
            <AddColumnBar
              gates={gates}
              gateOrder={group?.gateOrder ?? []}
              paramNames={samples[0]?.params.map((p) => p.name) ?? []}
              paramLabels={pl}
              keywords={rankKeywords(samples)}
              tags={[...new Set(samples.flatMap((s) => Object.keys(s.tags)))].sort()}
              onAdd={addColumn}
            />
            <div className="fsx-toolbar">
              {collapsed && (
                <IconButton icon={PanelLeftOpen} label="Show tables list" onClick={toggleLeft} />
              )}
              <label className="fsx-muted" htmlFor="tbl-decimals">
                Decimals
              </label>
              <select
                id="tbl-decimals"
                className="fsx-select"
                value={table.decimals ?? 'auto'}
                title="Places after the decimal point in the table and every export; counts are whole numbers. Auto: 4 significant digits."
                onChange={(e) => {
                  const { decimals: _, ...rest } = table
                  const v = e.target.value
                  dispatch({
                    type: 'updateTable',
                    table: v === 'auto' ? rest : { ...rest, decimals: Number(v) },
                  })
                }}
              >
                <option value="auto">Auto</option>
                {DECIMALS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
              <button type="button" className="fsx-btn" onClick={() => void copyTsv()}>
                <Copy size={14} /> {copied ? 'Copied' : 'Copy as TSV'}
              </button>
              <button
                type="button"
                className="fsx-btn"
                onClick={() => exportCsv('csv')}
                title="One row per sample, one column per statistic"
              >
                <Download size={14} /> CSV
              </button>
              <select
                className="fsx-select fsx-tbl-export"
                aria-label="Export in another format"
                value=""
                onChange={(e) => {
                  if (e.target.value) exportCsv(e.target.value as ExportFormat)
                }}
              >
                <option value="">More formats…</option>
                <option value="excel">CSV for Excel (UTF-8 with BOM)</option>
                <option value="long">Long CSV (one row per sample and statistic)</option>
                <option value="prism">
                  Prism (grouped tables: one CSV per statistic, zipped if several)
                </option>
              </select>
              <span className="fsx-spacer" />
              <span className="fsx-muted fs-num">
                {stats.total > 0 && stats.done < stats.total
                  ? `Computing ${stats.done}/${stats.total}…`
                  : `${samples.length} sample${samples.length === 1 ? '' : 's'}`}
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
            <section
              className="fsx-scroll"
              style={{ flex: 1 }}
              ref={gridRef}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: the scrolling table must be reachable by keyboard
              tabIndex={0}
              aria-label={`Table ${table.name}`}
              data-testid="table-scroll"
            >
              {table.columns.length === 0 ? (
                <EmptyState
                  title="No columns yet"
                  hint="Pick a population, a statistic and (for medians and so on) a parameter above."
                  style={{ height: 200 }}
                />
              ) : samples.length === 0 ? (
                <EmptyState
                  title={`The group “${group?.name}” has no samples`}
                  hint="Add samples to the group in the Workspace."
                  action={{ label: 'Go to Workspace', onClick: () => setView('workspace') }}
                  style={{ height: 200 }}
                />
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
                      {table.columns.map((c, i) => {
                        const missing = isMissingColumn(c, gates)
                        return (
                          <th
                            key={c.id}
                            data-missing={missing || undefined}
                            title={
                              missing
                                ? `Missing population: ${c.missing ?? 'its gate'} was deleted`
                                : columnPath(c, gates, pl)
                            }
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
                            {columnTitle(c, gates, pl)}
                            {sort.col === i ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
                            {(c.label || missing) && (
                              <span className="fsx-th-sub">
                                {missing ? 'missing population' : columnIdentity(c, gates, pl)}
                              </span>
                            )}
                          </th>
                        )
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.sample.id}>
                        <td
                          title={
                            r.sample.every
                              ? `${r.sample.name}: subsample, ${subsampleText(r.sample.every)}`
                              : r.sample.name
                          }
                        >
                          {r.sample.name}
                          {r.sample.every && (
                            <sup className="fsx-tbl-tailored" data-testid="table-subsample">
                              ‡
                            </sup>
                          )}
                        </td>
                        {table.columns.map((c, i) => {
                          const v = r.cells[i] ?? null
                          if (isMissingColumn(c, gates))
                            return <td key={c.id} data-missing aria-label="missing population" />
                          const mine = r.tailored?.[i] ?? []
                          return (
                            <td
                              key={c.id}
                              data-meta={isMetaColumn(c)}
                              data-tailored={mine.length > 0 || undefined}
                              title={
                                mine.length > 0
                                  ? `Gate tailored for this sample: ${mine.join(', ')}`
                                  : undefined
                              }
                            >
                              {isMetaColumn(c)
                                ? String(v ?? '')
                                : formatCell(c, typeof v === 'number' ? v : null, table.decimals)}
                              {mine.length > 0 && (
                                <sup className="fsx-tbl-tailored" data-testid="table-tailored">
                                  †
                                </sup>
                              )}
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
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
  paramLabels: ParamLabels
  keywords: ReturnType<typeof rankKeywords>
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
            <option key={p} value={p}>
              {props.paramLabels[p] ?? p}
            </option>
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
      <KeywordPicker
        keywords={props.keywords}
        tags={props.tags}
        onPick={(kind, key) => props.onAdd(metaColumn('', kind, key))}
      />
    </div>
  )
}
