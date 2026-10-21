import type { StatName } from '@flowstate/schemas'
import {
  DEFAULT_GROUP_ID,
  type GateDoc,
  populationPath,
  type SampleDoc,
  type TableColumn,
  type TableDoc,
  type WorkspaceDoc,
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

/** Name of a deleted column's population: the last part of its saved path. */
const deletedName = (c: TableColumn) =>
  `${c.missing?.split('/').filter(Boolean).pop() ?? 'Population'} (deleted)`

/** Population part of a column name: gate name (or full path), `All events`, or `X (deleted)`. */
export function populationText(
  c: TableColumn,
  gates: Record<string, GateDoc>,
  fullPath = false,
): string {
  if (c.population === null) return 'All events'
  if (!gates[c.population]) return fullPath && c.missing ? `${c.missing} (deleted)` : deletedName(c)
  return fullPath
    ? populationPath(gates, c.population)
    : (gates[c.population]?.name ?? c.population)
}

const metaName = (c: TableColumn) =>
  `${c.param?.startsWith('tag:') ? 'Tag' : 'Keyword'} ${c.param?.slice(c.param.indexOf(':') + 1)}`

/** Short automatic name: `Gate name · Statistic (Parameter)`. Ignores a user label. */
export function columnIdentity(
  c: TableColumn,
  gates: Record<string, GateDoc>,
  pl: ParamLabels = {},
): string {
  if (isMetaColumn(c)) return metaName(c)
  return `${populationText(c, gates)} · ${statLabel(c.stat)}${paramText(c, pl)}`
}

/** Full automatic name with the population path, for tooltips and file headers. */
export function columnPath(
  c: TableColumn,
  gates: Record<string, GateDoc>,
  pl: ParamLabels = {},
): string {
  if (isMetaColumn(c)) return metaName(c)
  return `${populationText(c, gates, true)} · ${statLabel(c.stat)}${paramText(c, pl)}`
}

/** Header text: the user's label, else the short automatic name. */
export const columnTitle = (c: TableColumn, gates: Record<string, GateDoc>, pl: ParamLabels = {}) =>
  c.label || columnIdentity(c, gates, pl)

/** Export options of a table (all optional on the document). */
export interface ExportOptions {
  /** Fixed decimals for non-count values; null/undefined = automatic (4 significant digits). */
  decimals?: number | null | undefined
  /** Headers carry the full population path. */
  headerPaths?: boolean | undefined
  /** Text is ASCII only. */
  ascii?: boolean | undefined
}
export const exportOptions = (t: TableDoc): ExportOptions => ({
  decimals: t.decimals,
  headerPaths: t.headerPaths,
  ascii: t.asciiHeaders,
})

/** ASCII-only text: `·` and dashes become `-`, accents are dropped, anything else becomes `_`. */
export const asciiText = (s: string) =>
  s
    .replace(/\s*·\s*/g, ' - ')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/µ|μ/g, 'u')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]/g, '_')

/**
 * File header: the user's label (marked `(deleted)` when its population is gone), else the same
 * short name as on screen, or the full path name when `headerPaths` is set.
 */
export function columnLabel(
  c: TableColumn,
  gates: Record<string, GateDoc>,
  pl: ParamLabels = {},
  opts: ExportOptions = {},
): string {
  const missing = isMissingColumn(c, gates)
  const text = c.label
    ? missing
      ? `${c.label} (deleted)`
      : c.label
    : opts.headerPaths
      ? columnPath(c, gates, pl)
      : columnIdentity(c, gates, pl)
  return opts.ascii ? asciiText(text) : text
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

/** Decimals choices: automatic, or 0-6 fixed. */
export const DECIMALS = [0, 1, 2, 3, 4, 5, 6] as const

const isPercent = (stat: TableColumn['stat']) =>
  stat === 'percent_parent' || stat === 'percent_total' || stat === 'cv' || stat === 'rcv'

/**
 * A statistic as text, shared by the grid, the file exports and layout tables. Counts are whole
 * numbers; other values use `decimals` fixed places, or automatically: percentages (and CVs) 2
 * decimals so a column lines up (71.52, 0.07, 27.30; a non-zero value under 0.005 keeps 2
 * significant digits rather than showing 0.00), anything else 4 significant digits (values of
 * 1000 and more rounded to whole numbers). Missing values are ''.
 */
export function formatStat(
  value: number | null | undefined,
  stat: TableColumn['stat'],
  decimals?: number | null,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return ''
  if (stat === 'count') return String(Math.round(value))
  let s: string
  if (decimals !== null && decimals !== undefined)
    s = value.toFixed(Math.max(0, Math.min(6, Math.round(decimals))))
  else if (isPercent(stat))
    s =
      value !== 0 && Math.abs(value) < 0.005
        ? String(Number(value.toPrecision(2)))
        : value.toFixed(2)
  else if (Math.abs(value) >= 1000) s = String(Math.round(value))
  else s = String(Number(value.toPrecision(4)))
  return Number(s) === 0 ? s.replace(/^-/, '') : s
}

/** Cell text in the grid: `formatStat` plus thousands separators on counts and `%` on percentages. */
export function formatCell(c: TableColumn, v: number | null, decimals?: number | null): string {
  const s = formatStat(v, c.stat, decimals)
  if (s === '') return '—'
  if (c.stat === 'count') return Number(s).toLocaleString()
  return isPercent(c.stat) ? `${s}%` : s
}

export interface TableRow {
  sample: SampleDoc
  cells: (number | string | null)[]
  /** Per cell: names of the gates on its population's path tailored for this sample. */
  tailored?: string[][]
}

/** Per sample: the gates it has its own (tailored) version of (`GroupDoc.tailored`). */
export type TailoredGates = Record<string, Record<string, unknown>>

/**
 * Names of the gates on the path to a column's population (the population and its ancestors)
 * that the sample has its own version of, root first.
 */
export function tailoredOnPath(
  c: TableColumn,
  gates: Record<string, GateDoc>,
  mine: Record<string, unknown> | undefined,
): string[] {
  if (!mine || isMetaColumn(c) || c.population === null) return []
  const out: string[] = []
  for (let id: string | null = c.population, k = 0; id && k < 256; k++) {
    const g: GateDoc | undefined = gates[id]
    if (!g) break
    if (mine[id]) out.unshift(g.name)
    id = g.parent
  }
  return out
}

export function buildRows(
  table: TableDoc,
  samples: SampleDoc[],
  stats: Record<string, SampleStats | undefined>,
  gates: Record<string, GateDoc>,
  tailored: TailoredGates = {},
): TableRow[] {
  return samples.map((s) => ({
    sample: s,
    cells: table.columns.map((c) =>
      isMetaColumn(c) ? metaValue(c, s) : cellValue(c, stats[s.id], gates),
    ),
    tailored: table.columns.map((c) => tailoredOnPath(c, gates, tailored[s.id])),
  }))
}

/**
 * Footnote lines naming each sample's tailored gates used by the given columns (none when no
 * value comes from a tailored gate).
 */
export function tailoredNotes(rows: TableRow[], cols: number[], o: ExportOptions = {}): string[] {
  const mark = o.ascii ? '*' : '†'
  const out: string[] = []
  for (const r of rows) {
    const names = new Set(cols.flatMap((i) => r.tailored?.[i] ?? []))
    if (names.size > 0)
      out.push(textOf(`${mark} Gate tailored for ${r.sample.name}: ${[...names].join(', ')}`, o))
  }
  return out
}

/** "2nd", "3rd", "11th" … */
const nth = (n: number) => {
  const t = n % 100
  const u = n % 10
  return `${n}${t >= 11 && t <= 13 ? 'th' : u === 1 ? 'st' : u === 2 ? 'nd' : u === 3 ? 'rd' : 'th'}`
}

/** Mark of a subsampled sample (counts from part of its events). */
export const subsampleMark = (o: ExportOptions = {}) => (o.ascii ? '#' : '‡')

/** What a subsample means for its numbers, e.g. "every 2nd event: counts are from half the events". */
export const subsampleText = (every: number) =>
  `every ${nth(every)} event: counts are from ${every === 2 ? 'half' : `1/${every} of`} the events`

/**
 * Footnote lines naming each sample loaded as a subsample (`SampleDoc.every`): its counts come
 * from part of the file's events, so they are not comparable with fully loaded samples.
 */
export function subsampleNotes(rows: TableRow[], o: ExportOptions = {}): string[] {
  const mark = subsampleMark(o)
  return rows.flatMap((r) =>
    r.sample.every && r.sample.every > 1
      ? [textOf(`${mark} Subsample for ${r.sample.name}: ${subsampleText(r.sample.every)}`, o)]
      : [],
  )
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

/** Value as written to files: `formatStat` for numbers, text as is, null when missing. */
export function fileNumber(
  c: TableColumn,
  v: number | string | null,
  decimals?: number | null,
): string | null {
  if (typeof v !== 'number') return v
  const s = formatStat(v, c.stat, decimals)
  return s === '' ? null : s
}

const lines = (rows: (string | number | null)[][], sep: string) =>
  `${rows.map((r) => r.map(csvCell).join(sep)).join('\r\n')}\r\n`

const textOf = (s: string, o: ExportOptions) => (o.ascii ? asciiText(s) : s)

/** Wide CSV (or TSV): one row per sample, one column per table column. */
export function serializeTable(
  table: TableDoc,
  rows: TableRow[],
  gates: Record<string, GateDoc>,
  sep: ',' | '\t' = ',',
  pl: ParamLabels = {},
  o: ExportOptions = exportOptions(table),
): string {
  const header = ['Sample', ...table.columns.map((c) => columnLabel(c, gates, pl, o))]
  const body = rows.map((r) => [
    textOf(r.sample.name, o),
    ...table.columns.map((c, i) => {
      const v = fileNumber(c, r.cells[i] ?? null, o.decimals)
      return typeof v === 'string' && isMetaColumn(c) ? textOf(v, o) : v
    }),
  ])
  const notes = [...tailoredNotes(rows, [...table.columns.keys()], o), ...subsampleNotes(rows, o)]
  return lines([header, ...body, ...(notes.length ? [[], ...notes.map((n) => [n])] : [])], sep)
}

/**
 * Long ("tidy") CSV: one row per sample and column, for R, Python and pivot tables. `statistic` is
 * always the statistic itself; a user's column label goes to `label`.
 */
export function serializeLong(
  table: TableDoc,
  rows: TableRow[],
  gates: Record<string, GateDoc>,
  pl: ParamLabels = {},
  o: ExportOptions = exportOptions(table),
): string {
  const out: (string | number | null)[][] = [
    [
      'sample',
      'population',
      'population_name',
      'statistic',
      'parameter',
      'label',
      'value',
      'tailored',
      // only when a sample is a subsample: keep every n-th event
      ...(rows.some((r) => r.sample.every) ? ['subsample_every'] : []),
    ],
  ]
  const sub = rows.some((r) => r.sample.every)
  for (const r of rows)
    for (const [i, c] of table.columns.entries()) {
      const v = fileNumber(c, r.cells[i] ?? null, o.decimals)
      const p = c.param ?? ''
      const row = isMetaColumn(c)
        ? [
            r.sample.name,
            '',
            '',
            p.startsWith('tag:') ? 'tag' : 'keyword',
            p.slice(p.indexOf(':') + 1),
            c.label,
            v ?? '',
            '',
          ]
        : [
            r.sample.name,
            populationText(c, gates, true),
            populationText(c, gates),
            statLabel(c.stat),
            c.param ? (pl[c.param] ?? c.param) : '',
            c.label,
            v,
            (r.tailored?.[i] ?? []).join('; '),
          ]
      if (sub) row.push(r.sample.every ? String(r.sample.every) : '')
      out.push(row.map((x) => (typeof x === 'string' ? textOf(x, o) : x)))
    }
  return lines(out, ',')
}

export interface PrismTable {
  /** Statistic of the table, e.g. `Median (BUV496-A · CD4)`. */
  statistic: string
  csv: string
}

/**
 * Prism grouped tables: one per statistic (statistic and parameter), populations as rows and
 * samples as columns. Keyword and tag columns are left out (Prism tables hold numbers).
 */
export function serializePrism(
  table: TableDoc,
  rows: TableRow[],
  gates: Record<string, GateDoc>,
  pl: ParamLabels = {},
  o: ExportOptions = exportOptions(table),
): PrismTable[] {
  const groups = new Map<string, number[]>()
  for (const [i, c] of table.columns.entries()) {
    if (isMetaColumn(c)) continue
    const key = `${statLabel(c.stat)}${paramText(c, pl)}`
    groups.set(key, [...(groups.get(key) ?? []), i])
  }
  return [...groups].map(([statistic, cols]) => {
    const out: (string | number | null)[][] = [
      ['Population', ...rows.map((r) => textOf(r.sample.name, o))],
    ]
    for (const i of cols) {
      const c = table.columns[i] as TableColumn
      const missing = isMissingColumn(c, gates)
      const name = c.label
        ? missing
          ? `${c.label} (deleted)`
          : c.label
        : populationText(c, gates, !!o.headerPaths)
      out.push([textOf(name, o), ...rows.map((r) => fileNumber(c, r.cells[i] ?? null, o.decimals))])
    }
    const notes = [...tailoredNotes(rows, cols, o), ...subsampleNotes(rows, o)]
    if (notes.length) out.push([], ...notes.map((n) => [n]))
    return { statistic: textOf(statistic, o), csv: lines(out, ',') }
  })
}

/** File name part without `%`, spaces or other characters that trouble Prism and shells. */
export const plainFileName = (s: string) =>
  asciiText(s.replace(/%/g, 'pct'))
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '') || 'table'

export const COUNTS_TABLE_NAME = 'Counts and % parent'

type GroupSource = Pick<WorkspaceDoc, 'groups' | 'groupOrder' | 'samples' | 'sampleOrder'>

/**
 * Group a new table binds to: the first preferred group that has samples (the group selected in
 * Workspace, then the gated sample's group), else the group with the most samples, then gates.
 */
export function pickTableGroup(doc: GroupSource, preferred: (string | null | undefined)[]): string {
  const n = new Map<string, number>()
  for (const id of doc.sampleOrder) {
    const g = doc.samples[id]?.groupId
    if (g) n.set(g, (n.get(g) ?? 0) + 1)
  }
  for (const g of preferred) if (g && doc.groups[g] && (n.get(g) ?? 0) > 0) return g
  const gatesOf = (g: string) => doc.groups[g]?.gateOrder.length ?? 0
  const best = doc.groupOrder
    .filter((g) => doc.groups[g])
    .sort((a, b) => (n.get(b) ?? 0) - (n.get(a) ?? 0) || gatesOf(b) - gatesOf(a))[0]
  return best ?? DEFAULT_GROUP_ID
}

/**
 * Name for a new table: `base` when free, else `base (2)`, `base (3)`… The caller decides whether an
 * existing same-named table of the same group should be reused instead.
 */
export function uniqueTableName(tables: Pick<TableDoc, 'name'>[], base: string): string {
  const names = new Set(tables.map((t) => t.name.trim()))
  if (!names.has(base)) return base
  let i = 2
  while (names.has(`${base} (${i})`)) i++
  return `${base} (${i})`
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
