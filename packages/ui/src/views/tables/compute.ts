import type { StatName } from '@flowstate/schemas'
import {
  type GateDoc,
  populationPath,
  type SampleDoc,
  type TableColumn,
  type TableDoc,
} from '@flowstate/state'
import { paramLabel } from '../gating/lib'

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

/** Parameter display names (`BUV496-A · CD4`) by parameter name. */
export type ParamLabels = Record<string, string>

export function paramLabelsOf(samples: Pick<SampleDoc, 'params'>[]): ParamLabels {
  const out: ParamLabels = {}
  for (const s of samples) for (const p of s.params) out[p.name] ??= paramLabel(p)
  return out
}

/** A column whose population was deleted: it stays in the table, with empty cells. */
export const isMissingColumn = (c: TableColumn, gates: Record<string, GateDoc>) =>
  !isMetaColumn(c) && c.population !== null && !gates[c.population]

const paramText = (c: TableColumn, pl: ParamLabels) =>
  c.param ? ` (${pl[c.param] ?? c.param})` : ''

/** Short automatic name: `Gate name · Statistic (Parameter)`. Ignores a user label. */
export function columnIdentity(
  c: TableColumn,
  gates: Record<string, GateDoc>,
  pl: ParamLabels = {},
): string {
  if (isMetaColumn(c))
    return `${c.param?.startsWith('tag:') ? 'Tag' : 'Keyword'} ${c.param?.slice(c.param.indexOf(':') + 1)}`
  const pop =
    c.population === null ? 'All events' : (gates[c.population]?.name ?? 'Missing population')
  return `${pop} · ${statLabel(c.stat)}${paramText(c, pl)}`
}

/** Full automatic name with the population path, for tooltips and file headers. */
export function columnPath(
  c: TableColumn,
  gates: Record<string, GateDoc>,
  pl: ParamLabels = {},
): string {
  if (isMetaColumn(c)) return columnIdentity(c, gates, pl)
  const pop =
    c.population === null
      ? 'All events'
      : gates[c.population]
        ? populationPath(gates, c.population)
        : `${c.missing ?? 'Population'} (deleted)`
  return `${pop} | ${statLabel(c.stat)}${paramText(c, pl)}`
}

/** Header text: the user's label, else the short automatic name. */
export const columnTitle = (c: TableColumn, gates: Record<string, GateDoc>, pl: ParamLabels = {}) =>
  c.label || columnIdentity(c, gates, pl)

/** File header: the user's label, else the full path name (unambiguous across branches). */
export function columnLabel(
  c: TableColumn,
  gates: Record<string, GateDoc>,
  pl: ParamLabels = {},
): string {
  return c.label || columnPath(c, gates, pl)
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
    if (isMetaColumn(c) || isMissingColumn(c, gates)) continue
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
  if (!r || isMissingColumn(c, gates)) return null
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

/** Number as written to files: counts exact, everything else to 4 significant digits. */
export function fileNumber(c: TableColumn, v: number | string | null): number | string | null {
  if (typeof v !== 'number') return v
  if (!Number.isFinite(v)) return null
  if (c.stat === 'count') return Math.round(v)
  return v === 0 ? 0 : Number(v.toPrecision(4))
}

const lines = (rows: (string | number | null)[][], sep: string) =>
  `${rows.map((r) => r.map(csvCell).join(sep)).join('\r\n')}\r\n`

/** Wide CSV (or TSV): one row per sample, one column per table column. */
export function serializeTable(
  table: TableDoc,
  rows: TableRow[],
  gates: Record<string, GateDoc>,
  sep: ',' | '\t' = ',',
  pl: ParamLabels = {},
): string {
  const header = ['Sample', ...table.columns.map((c) => columnLabel(c, gates, pl))]
  const body = rows.map((r) => [
    r.sample.name,
    ...table.columns.map((c, i) => fileNumber(c, r.cells[i] ?? null)),
  ])
  return lines([header, ...body], sep)
}

/** Long ("tidy") CSV: one row per sample and column, for R, Python and pivot tables. */
export function serializeLong(
  table: TableDoc,
  rows: TableRow[],
  gates: Record<string, GateDoc>,
  pl: ParamLabels = {},
): string {
  const out: (string | number | null)[][] = [
    ['sample', 'population', 'statistic', 'parameter', 'value'],
  ]
  for (const r of rows)
    for (const [i, c] of table.columns.entries()) {
      const v = fileNumber(c, r.cells[i] ?? null)
      if (isMetaColumn(c)) {
        const p = c.param ?? ''
        out.push([
          r.sample.name,
          '',
          p.startsWith('tag:') ? 'tag' : 'keyword',
          p.slice(p.indexOf(':') + 1),
          v,
        ])
        continue
      }
      const pop =
        c.population === null
          ? 'All events'
          : gates[c.population]
            ? populationPath(gates, c.population)
            : (c.missing ?? 'Missing population')
      out.push([
        r.sample.name,
        pop,
        c.label || statLabel(c.stat),
        c.param ? (pl[c.param] ?? c.param) : '',
        v,
      ])
    }
  return lines(out, ',')
}

/** Prism-style CSV: one row per table column (population and statistic), one column per sample. */
export function serializePrism(
  table: TableDoc,
  rows: TableRow[],
  gates: Record<string, GateDoc>,
  pl: ParamLabels = {},
): string {
  const out: (string | number | null)[][] = [['Column', ...rows.map((r) => r.sample.name)]]
  for (const [i, c] of table.columns.entries())
    out.push([columnLabel(c, gates, pl), ...rows.map((r) => fileNumber(c, r.cells[i] ?? null))])
  return lines(out, ',')
}

/** Counts and % of parent for every gate. */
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

const COMMON_KEYWORDS = [
  '$FIL',
  '$DATE',
  '$BTIM',
  '$ETIM',
  '$CYT',
  '$CYTSN',
  '$SRC',
  '$SMNO',
  '$OP',
  '$INST',
  '$PROJ',
  '$COM',
  '$TOT',
  '$WELLID',
  '$PLATENAME',
  '$PLATEID',
  'TUBE NAME',
  'EXPERIMENT NAME',
  'SAMPLE ID',
  'WELL ID',
  'PLATE NAME',
]
const PARAM_KEYWORD = /^\$?P\d+[A-Z]|^P\d+DISPLAY$/i

export interface RankedKeywords {
  /** Well-known keywords and keywords whose value differs between samples. */
  common: string[]
  /** Everything else; per-parameter keywords ($P1N, $P2V…) last. */
  other: string[]
}

/** Keywords of the samples, the useful ones first. */
export function rankKeywords(samples: Pick<SampleDoc, 'keywords'>[]): RankedKeywords {
  const values = new Map<string, Set<string>>()
  for (const s of samples)
    for (const [k, v] of Object.entries(s.keywords)) {
      const set = values.get(k) ?? new Set<string>()
      set.add(v)
      values.set(k, set)
    }
  const keys = [...values.keys()]
  const known = (k: string) => COMMON_KEYWORDS.indexOf(k.toUpperCase())
  const varies = (k: string) => samples.length > 1 && (values.get(k)?.size ?? 0) > 1
  const isCommon = (k: string) => known(k) >= 0 || (varies(k) && !PARAM_KEYWORD.test(k))
  const common = keys.filter(isCommon).sort((a, b) => {
    const ka = known(a)
    const kb = known(b)
    if (ka >= 0 || kb >= 0) return (ka < 0 ? 999 : ka) - (kb < 0 ? 999 : kb)
    return a.localeCompare(b)
  })
  const cmp = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })
  const rest = keys.filter((k) => !isCommon(k))
  const other = [
    ...rest.filter((k) => !PARAM_KEYWORD.test(k)).sort(cmp),
    ...rest.filter((k) => PARAM_KEYWORD.test(k)).sort(cmp),
  ]
  return { common, other }
}
