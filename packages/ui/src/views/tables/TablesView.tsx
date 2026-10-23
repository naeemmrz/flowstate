import {
  type GateDoc,
  newId,
  type SampleDoc,
  scopeGroups,
  scopeSamples,
  type TableColumn,
  type TableDoc,
  useWorkspace,
} from '@flowstate/state'
import { zipSync } from 'fflate'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { Copy, Download, ListPlus, PanelLeftClose, PanelLeftOpen, Plus, Table2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { commands } from '../../commands/registry'
import { copyTextOrSave } from '../../design-system/clipboard'
import { EmptyState, IconButton, PanelHeader, TabStrip } from '../../design-system/components'
import { downloadBytes, safeFileName, withBom } from '../../project'
import '../../project/ui.css'
import {
  LEFT_DEFAULTS,
  leftWidthsAtom,
  selectedGroupAtom,
  selectedSampleAtom,
  viewAtom,
} from '../../shell/atoms'
import { ChartsPanel } from '../charts/ChartsPanel'
import { defaultChart } from '../charts/data'
import { ColumnPicker, findColumns } from './ColumnPicker'
import {
  buildRows,
  COLUMN_STATS,
  COUNTS_TABLE_NAME,
  columnIdentity,
  columnPath,
  columnTitle,
  compileFormula,
  DECIMALS,
  defaultScope,
  formatCell,
  geomeanBasis,
  geomeanCellNote,
  groupViews,
  isMetaColumn,
  isMissingColumn,
  metaColumn,
  type ParamLabels,
  paramLabelsOf,
  pickTableGroup,
  plainFileName,
  prismGroupKey,
  rankKeywords,
  type SampleStats,
  STAT_HELP,
  serializeLong,
  serializePrism,
  serializeTable,
  shortName,
  sortRows,
  subsampleText,
  templateCountsAndParent,
  uniqueTableName,
} from './compute'
import { KeywordPicker } from './KeywordPicker'
import { selectedChartAtom, selectedTableAtom, tablesModeAtom } from './state'
import './tables.css'
import { groupLabel } from '../workspace/samples'
import { type TableStatsState, useTableStats } from './useTableStats'

type ExportFormat = 'csv' | 'excel' | 'long' | 'prism'
const lastTableKey = (docId: string) => `fs.tables.last.${docId}`
const LEFT_PREV_KEY = 'fs.tables.leftPrev'
const LEFT_DEFAULT = LEFT_DEFAULTS.tables ?? 240
/** `Counts and % parent`, or a numbered copy of it. */
const isCountsName = (n: string) =>
  n.startsWith(COUNTS_TABLE_NAME) && /^( \(\d+\))?$/.test(n.slice(COUNTS_TABLE_NAME.length))

/** Samples whose statistics could not be computed, why, and a way to run them again. */
function StatsErrors({
  stats,
  names,
}: {
  stats: TableStatsState
  names: Record<string, { name: string } | undefined>
}) {
  const ids = Object.keys(stats.errors)
  if (ids.length === 0) return null
  return (
    <div className="fsx-error" role="alert" style={{ padding: '6px 12px' }}>
      {ids.map((id) => (
        <div key={id}>
          {names[id]?.name ?? id}: {stats.errors[id]}
        </div>
      ))}
      <button type="button" className="fsx-btn" data-testid="stats-retry" onClick={stats.retry}>
        Retry
      </button>
    </div>
  )
}

export function TablesView() {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const [selected, setSelected] = useAtom(selectedTableAtom)
  const [mode, setMode] = useAtom(tablesModeAtom)
  const setSelectedChart = useSetAtom(selectedChartAtom)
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

  // Rows: the samples of every group in the table's scope, group by group.
  const samples = useMemo(
    () =>
      table
        ? scopeSamples(doc, table.groupId, table.scope).flatMap((id) =>
            doc.samples[id] ? [doc.samples[id] as SampleDoc] : [],
          )
        : [],
    [doc, table],
  )
  const sampleIds = useMemo(() => samples.map((s) => s.id), [samples])
  // Each group sees the columns re-bound to its own gates by population path.
  const { groups, groupOrder } = doc
  const views = useMemo(
    () => (table ? groupViews({ groups, groupOrder }, table) : undefined),
    [groups, groupOrder, table],
  )
  const stats = useTableStats(table, sampleIds, views)
  const gates = group?.gates ?? {}
  const pl = useMemo(() => paramLabelsOf(samples), [samples])
  const multi = new Set(samples.map((s) => s.groupId)).size > 1
  const rows = useMemo(
    () =>
      table
        ? sortRows(
            buildRows(table, samples, stats.data, gates, group?.tailored, views),
            sort.col,
            sort.dir,
          )
        : [],
    [table, samples, stats.data, gates, group?.tailored, sort, views],
  )
  const [picking, setPicking] = useState(false)
  /** Geometric-mean basis ("of events > 0 (n = …, 94.9 %)") over the samples, per column and overall. */
  const gmean = useMemo(() => {
    const cellsOf = (i: number) =>
      samples.flatMap((s): [TableColumn, SampleStats | undefined][] => {
        const c = views?.[s.groupId]?.columns[i] ?? table?.columns[i]
        return c?.stat === 'geomean' ? [[c, stats.data[s.id]]] : []
      })
    const per = (table?.columns ?? []).map((_, i) => geomeanBasis(cellsOf(i)))
    const all = geomeanBasis((table?.columns ?? []).flatMap((_, i) => cellsOf(i)))
    return { per, all }
  }, [table, samples, views, stats.data])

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
    const columns =
      template === 'counts' && g ? templateCountsAndParent(g.gates, g.gateOrder, newId) : []
    // rows from every group that shares the gate tree; "Rows from groups" narrows them
    const scope = defaultScope(doc, groupId, columns)
    dispatch({
      type: 'addTable',
      table: {
        id,
        name: uniqueTableName(tables, template === 'counts' ? COUNTS_TABLE_NAME : 'Untitled table'),
        groupId,
        ...(scope ? { scope } : {}),
        columns,
      },
    })
    focusNew.current = true
    setSelected(id)
  }

  /** The groups a table's rows come from: the group's name, or how many groups and samples. */
  const spanText = (t: TableDoc) => {
    const gs = scopeGroups(doc, t.groupId, t.scope)
    const n = scopeSamples(doc, t.groupId, t.scope).length
    const first = groupLabel(doc.groups[gs[0] ?? t.groupId]?.name ?? '?')
    return gs.length > 1
      ? `${gs.length} groups · ${n} sample${n === 1 ? '' : 's'}`
      : `${first} · ${n} sample${n === 1 ? '' : 's'}`
  }

  /** A new chart of the selected table, shown in the Charts tab. */
  const newChart = () => {
    if (!table) return
    const id = newId()
    const n = (doc.chartOrder ?? []).filter((c) => doc.charts?.[c]?.tableId === table.id).length
    dispatch({
      type: 'addChart',
      chart: defaultChart(id, `Chart ${n + 1}`, table, multi),
    })
    setSelectedChart(id)
    setMode('charts')
  }
  const groupName = useMemo(() => (id: string) => groupLabel(groups[id]?.name ?? id), [groups])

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
  const addColumns = (cols: TableColumn[]) => {
    if (table && cols.length)
      dispatch({ type: 'updateTable', table: { ...table, columns: [...table.columns, ...cols] } })
  }

  const exportCsv = (format: ExportFormat) => {
    if (!table) return
    const base = table.name.trim() || 'table'
    if (format === 'prism') {
      // One grouped table per statistic (Prism imports one table per file); several are zipped.
      const by = table.prismGroupBy
      const parts = serializePrism(
        table,
        rows,
        gates,
        pl,
        undefined,
        by ? prismGroupKey(by, (s) => doc.groups[s.groupId]?.name ?? '') : undefined,
      )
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
    const tsv = serializeTable(table, rows, gates, '\t', pl)
    // a refusal saves the same text as a file, with a plain toast
    const ok = await copyTextOrSave(tsv, { fileName: `${safeFileName(table.name || 'table')}.tsv` })
    if (!ok) return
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
  const live = useRef({ create, exportCsv, table, newChart })
  live.current = { create, exportCsv, table, newChart }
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
        {
          id: 'charts.new',
          title: 'New statistics chart (box / bar / strip, with tests)',
          group: 'Tables',
          when: () => !!live.current.table,
          run: () => live.current.newChart(),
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
                  {t.columns.length} column{t.columns.length === 1 ? '' : 's'} · {spanText(t)}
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
            <div className="fsx-toolbar fsx-tbl-modes">
              {collapsed && (
                <IconButton icon={PanelLeftOpen} label="Show tables list" onClick={toggleLeft} />
              )}
              <TabStrip
                label="Table view"
                value={mode}
                onChange={setMode}
                tabs={[
                  ['table', 'Table'],
                  ['charts', 'Charts'],
                ]}
                idPrefix="tbl-mode"
              />
            </div>
            {mode === 'charts' ? (
              <>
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
                <StatsErrors stats={stats} names={doc.samples} />
                <ChartsPanel
                  table={table}
                  samples={samples}
                  rows={rows}
                  gates={gates}
                  pl={pl}
                  groupName={groupName}
                  multiGroup={multi}
                  busy={stats.total > 0 && stats.done < stats.total}
                  onNew={newChart}
                />
              </>
            ) : (
              <>
                <AddColumnBar
                  gates={gates}
                  gateOrder={group?.gateOrder ?? []}
                  paramNames={[...new Set(samples.flatMap((s) => s.params.map((p) => p.name)))]}
                  paramLabels={pl}
                  keywords={rankKeywords(samples)}
                  tags={[...new Set(samples.flatMap((s) => Object.keys(s.tags)))].sort()}
                  columns={table.columns}
                  onAdd={addColumn}
                  onMany={() => setPicking(true)}
                />
                {picking && (
                  <ColumnPicker
                    gates={gates}
                    gateOrder={group?.gateOrder ?? []}
                    paramNames={[...new Set(samples.flatMap((s) => s.params.map((p) => p.name)))]}
                    paramLabels={pl}
                    existing={table.columns}
                    newId={newId}
                    onAdd={addColumns}
                    onClose={() => setPicking(false)}
                  />
                )}
                <div className="fsx-toolbar">
                  <label className="fsx-muted" htmlFor="tbl-decimals">
                    Decimals
                  </label>
                  <select
                    id="tbl-decimals"
                    className="fsx-select"
                    value={table.decimals ?? 'auto'}
                    title="Places after the decimal point in the table and every export; counts are whole numbers. Auto: 4 significant digits on screen only; copies and exports then carry the full-precision value."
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
                  <button
                    type="button"
                    className="fsx-btn"
                    title={
                      table.decimals === undefined
                        ? 'Copy the table as tab-separated text. With Decimals on Auto the values are full precision (the rounding is for the screen only).'
                        : `Copy the table as tab-separated text, rounded to ${table.decimals} decimals`
                    }
                    onClick={() => void copyTsv()}
                  >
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
                <StatsErrors stats={stats} names={doc.samples} />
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
                          {multi && (
                            <th
                              onClick={() =>
                                setSort((s) => ({
                                  col: -2,
                                  dir: s.col === -2 && s.dir === 'asc' ? 'desc' : 'asc',
                                }))
                              }
                              aria-sort={
                                sort.col === -2
                                  ? sort.dir === 'asc'
                                    ? 'ascending'
                                    : 'descending'
                                  : 'none'
                              }
                              title="Sort rows by group"
                            >
                              Group{sort.col === -2 ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
                            </th>
                          )}
                          {table.columns.map((c, i) => {
                            const missing = isMissingColumn(c, gates)
                            return (
                              <th
                                key={c.id}
                                data-missing={missing || undefined}
                                title={
                                  missing
                                    ? `Missing population: ${c.missing ?? 'its gate'} was deleted`
                                    : [
                                        columnPath(c, gates, pl),
                                        c.stat !== 'count' ? STAT_HELP[c.stat] : undefined,
                                        c.stat === 'geomean' && gmean.per[i]
                                          ? `Geometric mean ${gmean.per[i]}`
                                          : undefined,
                                        c.space === 'scale'
                                          ? 'Computed on the displayed (transformed) scale'
                                          : undefined,
                                      ]
                                        .filter(Boolean)
                                        .join('\n')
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
                            {multi && <td data-meta>{r.group}</td>}
                            {table.columns.map((c, i) => {
                              const v = r.cells[i] ?? null
                              const absent = r.absent?.[i]
                              if (absent)
                                return (
                                  <td key={c.id} data-absent title={absent} aria-label={absent}>
                                    —
                                  </td>
                                )
                              if (isMissingColumn(c, gates) && !r.group)
                                return (
                                  <td key={c.id} data-missing aria-label="missing population" />
                                )
                              const mine = r.tailored?.[i] ?? []
                              const cc = views?.[r.sample.groupId]?.columns[i] ?? c
                              const gnote = geomeanCellNote(cc, stats.data[r.sample.id])
                              const tip = [
                                mine.length > 0
                                  ? `Gate tailored for this sample: ${mine.join(', ')}`
                                  : undefined,
                                gnote ?? undefined,
                              ]
                                .filter(Boolean)
                                .join('\n')
                              return (
                                <td
                                  key={c.id}
                                  data-meta={isMetaColumn(c)}
                                  data-tailored={mine.length > 0 || undefined}
                                  data-geomean-excluded={gnote ? true : undefined}
                                  title={tip || undefined}
                                >
                                  {isMetaColumn(c)
                                    ? String(v ?? '')
                                    : formatCell(
                                        c,
                                        typeof v === 'number' ? v : null,
                                        table.decimals,
                                      )}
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
                  {gmean.all && (
                    <p className="fsx-tbl-foot fsx-faint" data-testid="table-footnote">
                      Geometric mean {gmean.all}; events at or below 0 are left out.
                    </p>
                  )}
                </section>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}

const LETTERS = 'ABCD'

function AddColumnBar(props: {
  gates: Record<string, GateDoc>
  gateOrder: string[]
  paramNames: string[]
  paramLabels: ParamLabels
  keywords: ReturnType<typeof rankKeywords>
  tags: string[]
  columns: TableColumn[]
  onAdd: (c: Omit<TableColumn, 'id'>) => void
  onMany: () => void
}) {
  const [pop, setPop] = useState<string>('')
  const [stat, setStat] = useState<TableColumn['stat']>('count')
  const [param, setParam] = useState<string>(props.paramNames[0] ?? '')
  const [ancestor, setAncestor] = useState<string>('')
  const [space, setSpace] = useState<'data' | 'scale'>('data')
  const [formula, setFormula] = useState('A/B')
  const [refs, setRefs] = useState<string[]>([])
  const [find, setFind] = useState('')
  const [finding, setFinding] = useState(false)
  const found = finding
    ? findColumns(find, {
        gates: props.gates,
        gateOrder: props.gateOrder,
        paramNames: props.paramNames,
        paramLabels: props.paramLabels,
        existing: props.columns,
        focus: pop,
      })
    : []
  const needsParam = COLUMN_STATS.find((s) => s.id === stat)?.needsParam ?? false
  const popValid = !(
    (stat === 'percent_parent' || stat === 'percent_grandparent' || stat === 'percent_ancestor') &&
    pop === ''
  )
  // Ancestors of the chosen population (nearest first), for "% of ancestor".
  const ancestors: string[] = []
  for (let g = props.gates[pop]?.parent ?? null, k = 0; g && k < 64; k++) {
    ancestors.push(g)
    g = props.gates[g]?.parent ?? null
  }
  const label = (id: string) => (props.gates[id] ? shortName(props.gates, id) : id)
  const refCols = props.columns.filter((c) => !isMetaColumn(c))
  const compiled = compileFormula(formula)
  const used = compiled?.vars ?? []
  const refAt = (k: number) => refs[k] ?? refCols[k]?.id ?? ''
  const formulaOk =
    !!compiled && used.length > 0 && used.every((k) => k < LETTERS.length && refAt(k) !== '')
  const isFormula = stat === 'formula'
  const colName = (id: string) => {
    const c = props.columns.find((x) => x.id === id)
    return c ? c.label || columnIdentity(c, props.gates, props.paramLabels) : '?'
  }
  return (
    <div className="fsx-toolbar fsx-tbl-add" role="toolbar" aria-label="Add column">
      <div className="fsx-tbl-find">
        <input
          className="fsx-input"
          aria-label="Find column"
          placeholder="Find a column: cd25 parent, b count, median cd69"
          title="Type words from the population, statistic and marker; Enter adds the first match. Focus it empty for common statistics."
          value={find}
          onFocus={() => setFinding(true)}
          onBlur={() => setTimeout(() => setFinding(false), 150)}
          onChange={(e) => setFind(e.target.value)}
          onKeyDown={(e) => {
            const first = found[0]
            if (e.key === 'Enter' && first) {
              e.preventDefault()
              props.onAdd(first.col)
              setFind('')
            } else if (e.key === 'Escape') setFinding(false)
          }}
        />
        {found.length > 0 && (
          <ul className="fsx-tbl-find-list" aria-label="Matching columns">
            {found.map((f) => (
              <li key={f.key}>
                <button
                  type="button"
                  className="fsx-btn fsx-btn-ghost"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    props.onAdd(f.col)
                    setFind('')
                  }}
                >
                  {f.text}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {!isFormula && (
        <select
          className="fsx-select"
          aria-label="Population"
          value={pop}
          onChange={(e) => {
            setPop(e.target.value)
            setAncestor('')
          }}
        >
          <option value="">All events</option>
          {props.gateOrder.map((id) => (
            <option key={id} value={id} title={props.gates[id]?.name}>
              {label(id)}
            </option>
          ))}
        </select>
      )}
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
        <option value="formula">Ratio / formula of columns…</option>
      </select>
      {stat === 'percent_ancestor' && (
        <select
          className="fsx-select"
          aria-label="Ancestor"
          value={ancestor}
          onChange={(e) => setAncestor(e.target.value)}
        >
          <option value="">All events</option>
          {ancestors.map((id) => (
            <option key={id} value={id}>
              {label(id)}
            </option>
          ))}
        </select>
      )}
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
      {needsParam && (
        <select
          className="fsx-select"
          aria-label="Space"
          title="Data: the values in the parameter's own units (compensated). Scale: the values as displayed (log, logicle, biexponential, arcsinh)."
          value={space}
          onChange={(e) => setSpace(e.target.value as 'data' | 'scale')}
        >
          <option value="data">Space: data</option>
          <option value="scale">Space: scale (as displayed)</option>
        </select>
      )}
      {isFormula && (
        <>
          <input
            className="fsx-input"
            aria-label="Formula"
            style={{ width: 90 }}
            value={formula}
            aria-invalid={!compiled}
            title="Use A, B, C, D for the columns picked next to it, numbers and + - * / ( ), e.g. A/B, A-B, A*100/B"
            onChange={(e) => setFormula(e.target.value)}
          />
          {used
            .filter((k) => k < LETTERS.length)
            .map((k) => (
              <select
                key={k}
                className="fsx-select"
                aria-label={`Column ${LETTERS[k]}`}
                value={refAt(k)}
                onChange={(e) =>
                  setRefs((r) => {
                    const n = [...r]
                    n[k] = e.target.value
                    return n
                  })
                }
              >
                {refCols.map((c) => (
                  <option key={c.id} value={c.id}>
                    {LETTERS[k]} = {c.label || columnIdentity(c, props.gates, props.paramLabels)}
                  </option>
                ))}
              </select>
            ))}
        </>
      )}
      <button
        type="button"
        className="fsx-btn fsx-btn-primary"
        disabled={isFormula ? !formulaOk : !popValid || (needsParam && !param)}
        title={
          isFormula
            ? formulaOk
              ? undefined
              : 'Type a formula over A, B… and pick the columns'
            : popValid
              ? undefined
              : 'This statistic needs a gated population'
        }
        onClick={() => {
          if (isFormula) {
            const text = formula.replace(/\s+/g, '').toUpperCase()
            const name = [...text]
              .map((ch) => {
                const k = LETTERS.indexOf(ch)
                return k >= 0 && used.includes(k) ? `[${colName(refAt(k))}]` : ch
              })
              .join('')
            props.onAdd({
              population: null,
              stat: 'formula',
              param: null,
              label: name,
              formula: formula.trim().toUpperCase(),
              refs: Array.from({ length: Math.max(...used) + 1 }, (_, k) => refAt(k)),
            })
            return
          }
          props.onAdd({
            population: pop || null,
            stat,
            param: needsParam ? param : null,
            label: '',
            ...(needsParam && space === 'scale' ? { space: 'scale' as const } : {}),
            ...(stat === 'percent_ancestor' ? { ancestor: ancestor || null } : {}),
          })
        }}
      >
        <Plus size={14} /> Add column
      </button>
      <button
        type="button"
        className="fsx-btn"
        onClick={props.onMany}
        title="Pick several populations, statistics and parameters; adds every combination"
      >
        <ListPlus size={14} /> Add several…
      </button>
      <KeywordPicker
        keywords={props.keywords}
        tags={props.tags}
        onPick={(kind, key) => props.onAdd(metaColumn('', kind, key))}
      />
    </div>
  )
}
