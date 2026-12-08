import {
  type GateDoc,
  newId,
  type SampleDoc,
  scopeGroups,
  scopeSamples,
  type TableColumn,
  type TableDoc,
  transformFor,
  useWorkspace,
} from '@flowstate/state'
import { zipSync } from 'fflate'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { Copy, Download, ListPlus, PanelLeftClose, PanelLeftOpen, Plus, Table2 } from 'lucide-react'
import {
  type KeyboardEvent as RKeyboardEvent,
  type MouseEvent as RMouseEvent,
  type PointerEvent as RPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { commands } from '../../commands/registry'
import { copyTextOrSave } from '../../design-system/clipboard'
import {
  EmptyState,
  IconButton,
  MiddleName,
  PanelHeader,
  TabStrip,
} from '../../design-system/components'
import { tableSheet, xlsxWorkbook } from '../../export/xlsx'
import { downloadBytes, safeFileName, withBom } from '../../project'
import '../../project/ui.css'
import { useSteps } from '../../runtime'
import {
  LEFT_DEFAULTS,
  leftWidthsAtom,
  selectedGroupAtom,
  selectedSampleAtom,
  toastAtom,
  viewAtom,
} from '../../shell/atoms'
import { ChartsPanel } from '../charts/ChartsPanel'
import { defaultChart } from '../charts/data'
import { qcFlags } from '../qc/qcLib'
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
  exportOptions,
  formatCell,
  geomeanBasis,
  geomeanCellNote,
  groupViews,
  isMetaColumn,
  isMissingColumn,
  metaColumn,
  type ParamLabels,
  paramLabelsOf,
  pickGatedGroup,
  pickTableGroup,
  plainFileName,
  prismGroupKey,
  QC_PARAM,
  qcColumn,
  rankKeywords,
  type SampleStats,
  STAT_HELP,
  samplesWith,
  serializeLong,
  serializeNotes,
  serializePrism,
  serializeTable,
  shortName,
  sortRows,
  subsampleText,
  templateCountsAndParent,
  uniqueTableName,
  withoutScaleColumns,
  withScaleNames,
} from './compute'
import { KeywordPicker } from './KeywordPicker'
import { selectedChartAtom, selectedTableAtom, tablesModeAtom } from './state'
import './tables.css'
import { groupLabel, rangeBetween } from '../workspace/samples'
import { type TableStatsState, useTableStats } from './useTableStats'

type ExportFormat =
  | 'csv'
  | 'tsv'
  | 'excel'
  | 'xlsx'
  | 'lims'
  | 'lims-scale'
  | 'long'
  | 'prism'
  | 'notes'
const lastTableKey = (docId: string) => `fs.tables.last.${docId}`
const LEFT_PREV_KEY = 'fs.tables.leftPrev'
const LEFT_DEFAULT = LEFT_DEFAULTS.tables ?? 240
/** Column widths of a table (by column id; `sample` and `group` for the fixed columns). */
const widthsKey = (tableId: string) => `fs.tables.widths.${tableId}`
const MIN_COL_W = 48
const MAX_COL_W = 800
/** Width of a column added after the widths were set by hand. */
const NEW_COL_W = 110
const clampW = (w: number) => Math.min(MAX_COL_W, Math.max(MIN_COL_W, Math.round(w)))
const readWidths = (tableId: string): Record<string, number> => {
  try {
    const raw = localStorage.getItem(widthsKey(tableId))
    const v: unknown = raw ? JSON.parse(raw) : null
    if (!v || typeof v !== 'object') return {}
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).flatMap(([k, w]) =>
        typeof w === 'number' && Number.isFinite(w) ? [[k, clampW(w)]] : [],
      ),
    )
  } catch {
    return {}
  }
}
const typing = () => {
  const a = document.activeElement
  return (
    a instanceof HTMLElement && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))
  )
}

/**
 * Drag handle on a column header's right edge. Dragging sets the column's width (Shift+arrows
 * when focused: 40 px steps); double-click gives the column its default width.
 */
function ColumnResizer({
  label,
  width,
  onChange,
  onReset,
}: {
  label: string
  width: number | undefined
  onChange: (w: number) => void
  onReset: () => void
}) {
  const start = useRef<{ x: number; w: number } | null>(null)
  const [drag, setDrag] = useState(false)
  const measured = (el: HTMLElement) =>
    width ?? el.parentElement?.getBoundingClientRect().width ?? NEW_COL_W
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable splitter has no native element
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={MIN_COL_W}
      aria-valuemax={MAX_COL_W}
      tabIndex={0}
      title="Drag to resize the column · double-click to reset"
      className={`fsx-tbl-rz${drag ? ' is-dragging' : ''}`}
      data-testid="column-resizer"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => {
        e.stopPropagation()
        onReset()
      }}
      onPointerDown={(e: RPointerEvent<HTMLSpanElement>) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.stopPropagation()
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = { x: e.clientX, w: measured(e.currentTarget) }
        setDrag(true)
      }}
      onPointerMove={(e) => {
        if (!start.current) return
        onChange(clampW(start.current.w + e.clientX - start.current.x))
      }}
      onPointerUp={() => {
        start.current = null
        setDrag(false)
      }}
      onPointerCancel={() => {
        start.current = null
        setDrag(false)
      }}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
        e.preventDefault()
        e.stopPropagation()
        const step = (e.shiftKey ? 40 : 10) * (e.key === 'ArrowLeft' ? -1 : 1)
        onChange(clampW(measured(e.currentTarget) + step))
      }}
    />
  )
}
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
  const toast = useSetAtom(toastAtom)
  /** Selected rows (sample ids) and the row a Shift+click ranges from. */
  const [selRows, setSelRows] = useState<string[]>([])
  const anchor = useRef<string | null>(null)
  /** Column widths set by hand (by column id, `sample`, `group`); empty = automatic layout. */
  const [widths, setWidths] = useState<Record<string, number>>({})
  const tableId = table?.id
  useEffect(() => {
    setSelRows([])
    anchor.current = null
    setWidths(tableId ? readWidths(tableId) : {})
  }, [tableId])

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
  // "(scale)" columns name their scale in the header ("logicle 0-1")
  const pl = useMemo(
    () =>
      withScaleNames(paramLabelsOf(samples), table?.columns ?? [], (p) =>
        // a sample without the parameter has no scale for it (it would read as linear)
        samplesWith(samples, p).map((s) => transformFor(doc, s.id, p)),
      ),
    [samples, table, doc],
  )
  const multi = new Set(samples.map((s) => s.groupId)).size > 1
  const stepResults = useSteps((s) => s.results)
  const wantsQc = !!table?.columns.some((c) => c.param === QC_PARAM)
  const qc = useMemo(
    () => (wantsQc ? qcFlags(doc, stepResults, sampleIds) : undefined),
    [wantsQc, doc, stepResults, sampleIds],
  )
  const rows = useMemo(
    () =>
      table
        ? sortRows(
            buildRows(table, samples, stats.data, gates, group?.tailored, views, qc),
            sort.col,
            sort.dir,
          )
        : [],
    [table, samples, stats.data, gates, group?.tailored, sort, views, qc],
  )
  const [picking, setPicking] = useState(false)

  // Row selection: click, Shift+click for a range, Ctrl+click to toggle, Ctrl+A for every row
  // (the rows, not the page's text); Ctrl+C copies the selected rows as tab-separated text.
  const rowIds = useMemo(() => rows.map((r) => r.sample.id), [rows])
  const visibleSel = useMemo(() => selRows.filter((id) => rowIds.includes(id)), [selRows, rowIds])
  const clickRow = (e: RMouseEvent, id: string) => {
    if (e.shiftKey && anchor.current) setSelRows(rangeBetween(rowIds, anchor.current, id))
    else if (e.metaKey || e.ctrlKey) {
      setSelRows(selRows.includes(id) ? selRows.filter((x) => x !== id) : [...selRows, id])
      anchor.current = id
    } else {
      setSelRows([id])
      anchor.current = id
    }
  }
  const selectAllRows = () => setSelRows(rowIds)
  const copyRows = async (ids: string[]) => {
    if (!table) return
    const picked = rows.filter((r) => ids.includes(r.sample.id))
    const tsv = serializeTable(table, picked, gates, '\t', pl)
    const ok = await copyTextOrSave(tsv, {
      fileName: `${safeFileName((table.name || 'table').replace(/%/g, 'pct'))}.tsv`,
    })
    if (ok)
      toast({
        id: Date.now(),
        text: `Copied ${picked.length} row${picked.length === 1 ? '' : 's'} as tab-separated text`,
      })
  }
  const gridKey = (e: RKeyboardEvent) => {
    if (typing()) return
    if (e.key === 'Escape' && visibleSel.length > 0) {
      e.preventDefault()
      setSelRows([])
    } else if (
      (e.metaKey || e.ctrlKey) &&
      e.key.toLowerCase() === 'c' &&
      visibleSel.length > 0 &&
      !window.getSelection()?.toString()
    ) {
      // Highlighted text keeps the native copy; otherwise the selected rows are copied.
      e.preventDefault()
      void copyRows(visibleSel)
    }
  }

  // Column widths: automatic until a header edge is dragged; from then on every column keeps a
  // fixed width (the ones it had), remembered per table in this browser.
  const fixed = Object.keys(widths).length > 0
  const colKeys = [
    'sample',
    ...(multi ? ['group'] : []),
    ...(table?.columns ?? []).map((c) => c.id),
  ]
  const colW = (k: string) => widths[k] ?? NEW_COL_W
  const totalW = colKeys.reduce((a, k) => a + colW(k), 0)
  const setWidth = (key: string, w: number | null) => {
    if (!table) return
    const next = { ...widths }
    if (!fixed)
      for (const th of gridRef.current?.querySelectorAll<HTMLElement>('.fsx-tbl-grid thead th') ??
        [])
        if (th.dataset.col) next[th.dataset.col] = clampW(th.getBoundingClientRect().width)
    if (w === null) delete next[key]
    else next[key] = w
    setWidths(next)
    try {
      localStorage.setItem(widthsKey(table.id), JSON.stringify(next))
    } catch {
      // storage unavailable: the widths last for this session
    }
  }
  const resizer = (key: string, name: string) => (
    <ColumnResizer
      label={`Width of ${name}`}
      width={widths[key]}
      onChange={(w) => setWidth(key, w)}
      onReset={() => setWidth(key, null)}
    />
  )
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
    const groupId =
      template === 'counts'
        ? pickGatedGroup(doc, [wsGroup, doc.samples[wsSample ?? '']?.groupId])
        : workGroup()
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
    const all = scopeGroups(doc, t.groupId, t.scope)
    const ids = scopeSamples(doc, t.groupId, t.scope)
    const n = ids.length
    // an empty group (the default "All samples" once samples are split into groups) is not counted
    const used = new Set(ids.map((id) => doc.samples[id]?.groupId))
    const gs = all.filter((g) => used.has(g))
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
        downloadBytes(`${stem}.csv`, parts[0]?.csv ?? '', 'text/csv;charset=utf-8')
        return
      }
      const enc = new TextEncoder()
      const files: Record<string, Uint8Array> = {}
      for (const p of parts) {
        let name = `${stem}_${plainFileName(p.statistic)}.csv`
        for (let i = 2; files[name]; i++) name = `${stem}_${plainFileName(p.statistic)}_${i}.csv`
        files[name] = enc.encode(p.csv)
      }
      downloadBytes(`${stem}.zip`, zipSync(files, { level: 6 }), 'application/zip')
      return
    }
    if (format === 'notes') {
      const text = serializeNotes(table, rows)
      if (!text) {
        toast({ id: Date.now(), text: 'This table has no footnotes' })
        return
      }
      downloadBytes(`${plainFileName(base)}_notes.txt`, text, 'text/plain;charset=utf-8')
      return
    }
    if (format === 'xlsx') {
      // the CSV's data as numbers, with the on-screen decimals as each cell's number format
      downloadBytes(
        `${safeFileName(base.replace(/%/g, 'pct'))}.xlsx`,
        xlsxWorkbook([tableSheet(table, rows, gates, pl, exportOptions(table))]),
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      )
      return
    }
    if (format === 'tsv') {
      // the CSV's data, tab-separated (UTF-8, LF, no BOM)
      downloadBytes(
        `${safeFileName(base.replace(/%/g, 'pct'))}.tsv`,
        serializeTable(table, rows, gates, '\t', pl, exportOptions(table)),
        'text/tab-separated-values;charset=utf-8',
      )
      return
    }
    // Data files hold no footnotes (a blank line and free text break R, pandas and LIMS importers);
    // "Footnotes (text file)" saves them. LF line endings; only the Excel variant has CRLF and a BOM.
    const o = exportOptions(table)
    const csv =
      format === 'long'
        ? serializeLong(table, rows, gates, pl)
        : format === 'lims' || format === 'lims-scale'
          ? (() => {
              // scale columns (0-1 numbers with no unit) only when asked for
              const t = format === 'lims' ? withoutScaleColumns(table, rows) : { table, rows }
              return serializeTable(t.table, t.rows, gates, ',', pl, {
                ...o,
                ascii: true,
                lims: true,
              })
            })()
          : serializeTable(
              table,
              rows,
              gates,
              ',',
              pl,
              format === 'excel' ? { ...o, eol: '\r\n', rounded: true } : o,
            )
    downloadBytes(
      format === 'lims' || format === 'lims-scale'
        ? `${plainFileName(base)}_lims.csv`
        : `${safeFileName(base.replace(/%/g, 'pct'))}${format === 'long' ? '_long' : format === 'excel' ? '_excel' : ''}.csv`,
      // No BOM by default (R, pandas and Prism show it as a stray character); only the Excel variant has one.
      format === 'excel' ? withBom(csv) : csv,
      'text/csv;charset=utf-8',
    )
  }
  const copyTsv = async () => {
    if (!table) return
    const tsv = serializeTable(table, rows, gates, '\t', pl, {
      ...exportOptions(table),
      notes: false,
    })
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
  const live = useRef({ create, exportCsv, table, newChart, rowIds, selectAllRows, mode })
  live.current = { create, exportCsv, table, newChart, rowIds, selectAllRows, mode }
  useEffect(
    () =>
      commands.registerAll([
        {
          id: 'tables.selectAll',
          title: 'Select all rows of the table',
          group: 'Tables',
          shortcut: 'mod+a',
          // Text fields keep the native select-all.
          when: () => !typing() && live.current.mode === 'table' && live.current.rowIds.length > 0,
          run: () => live.current.selectAllRows(),
        },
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
                    title="One row per sample, one column per statistic. UTF-8 without BOM, LF line endings, no footnote rows (Footnotes (text file) in More formats saves them). Decimals Auto writes full precision, pick a number of places to round. For a LIMS use More formats: CSV for LIMS; for Excel: CSV for Excel."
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
                    <option value="tsv">TSV (as the CSV, tab-separated)</option>
                    <option value="lims">
                      CSV for LIMS (one header row, ASCII names, pct, rounded, no footnotes)
                    </option>
                    {table.columns.some((c) => c.space === 'scale') && (
                      <option value="lims-scale">
                        CSV for LIMS with the scale columns (0-1 values, no unit)
                      </option>
                    )}
                    <option value="excel">
                      CSV for Excel (rounded as on screen or to Decimals; UTF-8 with BOM)
                    </option>
                    <option value="xlsx">
                      Excel workbook (.xlsx; numbers as numbers, shown to the table's decimals)
                    </option>
                    <option value="long">Long CSV (one row per sample and statistic)</option>
                    <option value="notes">Footnotes (text file; data files carry none)</option>
                    <option value="prism">
                      Prism (grouped tables: one CSV per statistic, zipped if several)
                    </option>
                  </select>
                  <span className="fsx-spacer" />
                  <span className="fsx-muted fs-num">
                    {stats.total > 0 && stats.done < stats.total
                      ? `Computing ${stats.done}/${stats.total}…`
                      : stats.waitingRuns.length > 0
                        ? `Waiting for ${stats.waitingRuns.join(', ')}…`
                        : visibleSel.length > 0
                          ? `${visibleSel.length} of ${samples.length} rows selected`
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
                  onKeyDown={gridKey}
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
                    <table
                      className="fsx-tbl-grid"
                      aria-label={table.name}
                      data-fixed={fixed || undefined}
                      style={fixed ? { tableLayout: 'fixed', width: totalW } : undefined}
                    >
                      {fixed && (
                        <colgroup>
                          {colKeys.map((k) => (
                            <col key={k} style={{ width: colW(k) }} />
                          ))}
                        </colgroup>
                      )}
                      <thead>
                        <tr>
                          <th
                            data-col="sample"
                            onClick={() =>
                              setSort((s) => ({
                                col: -1,
                                dir: s.col === -1 && s.dir === 'asc' ? 'desc' : 'asc',
                              }))
                            }
                          >
                            Sample
                            {resizer('sample', 'Sample')}
                          </th>
                          {multi && (
                            <th
                              data-col="group"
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
                              {resizer('group', 'Group')}
                            </th>
                          )}
                          {table.columns.map((c, i) => {
                            const missing = isMissingColumn(c, gates)
                            return (
                              <th
                                key={c.id}
                                data-col={c.id}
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
                                {resizer(c.id, columnTitle(c, gates, pl))}
                              </th>
                            )
                          })}
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r) => (
                          <tr
                            key={r.sample.id}
                            data-id={r.sample.id}
                            aria-selected={visibleSel.includes(r.sample.id)}
                            // Shift+click extends the row range, not the browser's text selection.
                            onMouseDown={(e) => e.shiftKey && e.preventDefault()}
                            onClick={(e) => clickRow(e, r.sample.id)}
                          >
                            <td
                              aria-label={r.sample.name}
                              title={
                                r.sample.every
                                  ? `${r.sample.name}: subsample, ${subsampleText(r.sample.every)}`
                                  : r.sample.name
                              }
                            >
                              <MiddleName text={r.sample.name} />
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
                              const wait = stats.waitingFor(r.sample.id, c.id)
                              const noParam = cc.param
                                ? stats.data[r.sample.id]?.unavailable?.[cc.param]
                                : undefined
                              const tip = [
                                noParam,
                                wait,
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
                                  data-waiting={wait ? '' : undefined}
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
  const [beads, setBeads] = useState<string>('')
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
          placeholder="Find a column…"
          title="Type words from the population, statistic and marker; Enter adds the first match. Focus it empty for common statistics."
          value={find}
          onFocus={() => setFinding(true)}
          onBlur={() => setTimeout(() => setFinding(false), 150)}
          onChange={(e) => {
            setFind(e.target.value)
            setFinding(true)
          }}
          onClick={() => setFinding(true)}
          onKeyDown={(e) => {
            const first = found[0]
            if (e.key === 'Enter' && first) {
              e.preventDefault()
              props.onAdd(first.col)
              setFind('')
              // the list closes after a pick, so it does not cover the buttons beside it
              setFinding(false)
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
                    setFinding(false)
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
      {stat === 'absolute_count' && (
        <select
          className="fsx-select"
          aria-label="Beads population"
          title="The gate that counts the counting beads. Cells/µL = events in the population / events in this gate x beads per test / volume (µL), from the sample tags beads_per_test and volume_ul."
          value={beads}
          onChange={(e) => setBeads(e.target.value)}
        >
          <option value="">Beads population…</option>
          {props.gateOrder.map((id) => (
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
        disabled={
          isFormula
            ? !formulaOk
            : !popValid || (needsParam && !param) || (stat === 'absolute_count' && !beads)
        }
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
            ...(stat === 'absolute_count' ? { ancestor: beads || null } : {}),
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
        onPick={(kind, key) =>
          props.onAdd(kind === 'qc' ? { ...qcColumn(''), label: 'QC' } : metaColumn('', kind, key))
        }
      />
    </div>
  )
}
