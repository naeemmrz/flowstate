import type { StatName } from '@flowstate/schemas'
import {
  type GateDoc,
  populationPath,
  type SampleDoc,
  type TableColumn,
  type TableDoc,
} from '@flowstate/state'

export const ALL_KEY = '__all__'

/** Per-sample engine results, shaped like `StatsResult.results` plus the sample's total event count. */
export interface SampleStats {
  results: Record<string, { count: number; params: Record<string, Record<string, number | null>> }>
}

export const VALUE_STATS: StatName[] = [
  'mean',
  'median',
  'geomean',
  'sd',
  'cv',
  'rcv',
  'p5',
  'p10',
  'p25',
  'p75',
  'p90',
  'p95',
  'p99',
  'min',
  'max',
  'mode',
]
export const COLUMN_STATS: { id: TableColumn['stat']; label: string; needsParam: boolean }[] = [
  { id: 'count', label: 'Count', needsParam: false },
  { id: 'percent_parent', label: '% of parent', needsParam: false },
  { id: 'percent_total', label: '% of total', needsParam: false },
  ...VALUE_STATS.map((s) => ({ id: s, label: STAT_LABELS(s), needsParam: true })),
]
function STAT_LABELS(s: StatName): string {
  const map: Partial<Record<StatName, string>> = {
    mean: 'Mean',
    median: 'Median',
    geomean: 'Geometric mean',
    sd: 'SD',
    cv: 'CV',
    rcv: 'Robust CV',
    min: 'Min',
    max: 'Max',
    mode: 'Mode',
  }
  return map[s] ?? s.replace('p', 'P')
}
export const statLabel = (id: TableColumn['stat']) =>
  COLUMN_STATS.find((s) => s.id === id)?.label ?? id

/** Keyword/tag columns reuse TableColumn: param is `kw:KEY` or `tag:KEY` and stat is `count` (ignored). */
export const isMetaColumn = (c: TableColumn) => c.param !== null && /^(kw|tag):/.test(c.param)
export const metaValue = (c: TableColumn, s: SampleDoc): string => {
  const p = c.param ?? ''
  return p.startsWith('kw:') ? (s.keywords[p.slice(3)] ?? '') : (s.tags[p.slice(4)] ?? '')
}
export const metaColumn = (id: string, kind: 'kw' | 'tag', key: string): TableColumn => ({
  id,
  population: null,
  stat: 'count',
  param: `${kind}:${key}`,
  label: key,
})

export function columnLabel(c: TableColumn, gates: Record<string, GateDoc>): string {
  if (c.label) return c.label
  const pop = c.population ? populationPath(gates, c.population) : 'All events'
  return `${pop} | ${statLabel(c.stat)}${c.param ? ` (${c.param})` : ''}`
}

export interface Needed {
  populations: (string | null)[]
  params: string[]
  stats: StatName[]
}

/** What the engine must compute so every non-meta column can be filled in. */
export function neededStats(columns: TableColumn[], gates: Record<string, GateDoc>): Needed {
  const pops = new Set<string | null>([null])
  const params = new Set<string>()
  const stats = new Set<StatName>(['count'])
  for (const c of columns) {
    if (isMetaColumn(c)) continue
    pops.add(c.population)
    if (c.stat === 'percent_parent' && c.population) pops.add(gates[c.population]?.parent ?? null)
    if (VALUE_STATS.includes(c.stat as StatName) && c.param) {
      params.add(c.param)
      stats.add(c.stat as StatName)
    }
  }
  return { populations: [...pops], params: [...params].sort(), stats: [...stats].sort() }
}

const popKey = (id: string | null) => id ?? ALL_KEY
const countOf = (r: SampleStats, id: string | null) => r.results[popKey(id)]?.count ?? null

/** Value of one cell, or null when it cannot be computed (missing data, parent has zero events). */
export function cellValue(
  c: TableColumn,
  r: SampleStats | undefined,
  gates: Record<string, GateDoc>,
): number | null {
  if (!r) return null
  switch (c.stat) {
    case 'count':
      return countOf(r, c.population)
    case 'percent_total': {
      const n = countOf(r, c.population)
      const t = countOf(r, null)
      return n === null || !t ? null : (n / t) * 100
    }
    case 'percent_parent': {
      const n = countOf(r, c.population)
      const parent = c.population ? (gates[c.population]?.parent ?? null) : null
      const p = countOf(r, parent)
      return n === null || !p ? null : (n / p) * 100
    }
    default:
      return c.param ? (r.results[popKey(c.population)]?.params[c.param]?.[c.stat] ?? null) : null
  }
}

export function formatCell(c: TableColumn, v: number | null): string {
  if (v === null || Number.isNaN(v)) return '—'
  if (c.stat === 'count') return Math.round(v).toLocaleString()
  if (c.stat === 'percent_parent' || c.stat === 'percent_total') return `${v.toFixed(2)}%`
  if (c.stat === 'cv' || c.stat === 'rcv') return `${v.toFixed(2)}%`
  return Math.abs(v) >= 1000 ? Math.round(v).toLocaleString() : Number(v.toPrecision(5)).toString()
}

export interface TableRow {
  sample: SampleDoc
  cells: (number | string | null)[]
}

export function buildRows(
  table: TableDoc,
  samples: SampleDoc[],
  stats: Record<string, SampleStats | undefined>,
  gates: Record<string, GateDoc>,
): TableRow[] {
  return samples.map((s) => ({
    sample: s,
    cells: table.columns.map((c) =>
      isMetaColumn(c) ? metaValue(c, s) : cellValue(c, stats[s.id], gates),
    ),
  }))
}

export function sortRows(rows: TableRow[], col: number | null, dir: 'asc' | 'desc'): TableRow[] {
  if (col === null) return rows
  const m = dir === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    const x = col < 0 ? a.sample.name : a.cells[col]
    const y = col < 0 ? b.sample.name : b.cells[col]
    if (x === null || x === undefined) return y === null || y === undefined ? 0 : 1
    if (y === null || y === undefined) return -1
    if (typeof x === 'number' && typeof y === 'number') return (x - y) * m
    return String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' }) * m
  })
}

const csvCell = (v: string | number | null): string => {
  if (v === null) return ''
  const s = String(v)
  return /[",\r\n\t]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** Full-precision CSV (or TSV) with a Sample column; numbers are never rounded or locale formatted. */
export function serializeTable(
  table: TableDoc,
  rows: TableRow[],
  gates: Record<string, GateDoc>,
  sep: ',' | '\t' = ',',
): string {
  const join = (cells: (string | number | null)[]) => cells.map(csvCell).join(sep)
  const header = join(['Sample', ...table.columns.map((c) => columnLabel(c, gates))])
  return `${[header, ...rows.map((r) => join([r.sample.name, ...r.cells]))].join('\r\n')}\r\n`
}

/** Counts and % of parent for every gate, FlowJo "population statistics" style. */
export function templateCountsAndParent(
  gates: Record<string, GateDoc>,
  order: string[],
  newId: () => string,
): TableColumn[] {
  const cols: TableColumn[] = [
    { id: newId(), population: null, stat: 'count', param: null, label: '' },
  ]
  for (const id of order) {
    if (!gates[id]) continue
    cols.push({ id: newId(), population: id, stat: 'count', param: null, label: '' })
    cols.push({ id: newId(), population: id, stat: 'percent_parent', param: null, label: '' })
  }
  return cols
}
