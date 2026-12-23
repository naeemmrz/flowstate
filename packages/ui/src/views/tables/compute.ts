import type { StatName, TransformSpec } from '@flowstate/schemas'
import {
  columnsWithPaths,
  DEFAULT_GROUP_ID,
  type GateDoc,
  gatePath,
  mappedParam,
  missingText,
  pathText,
  populationPath,
  rebindColumns,
  resolveIn,
  type SampleDoc,
  scopeGroups,
  type TableColumn,
  type TableDoc,
  type WorkspaceDoc,
} from '@flowstate/state'
import { asciiSuperscripts, plainCell, tightSuperscripts } from '../../export/svgText'
import { gatesMissingParams, lackText, paramLabel } from '../gating/lib'

export const ALL_KEY = '__all__'

/** Per-sample engine results, shaped like `StatsResult.results` plus the sample's total event count. */
export interface SampleStats {
  results: Record<string, { count: number; params: Record<string, Record<string, number | null>> }>
  /** Parameters some column asked for that the sample lacks (not computed), with the reason. */
  unavailable?: Record<string, string>
}

/** Result key of a parameter's statistics computed on the displayed (transformed) scale. */
export const SCALE_SUFFIX = '\u0001scale'
/** Key of a column's parameter in `SampleStats` results: data values, or the displayed scale. */
export const paramKey = (c: Pick<TableColumn, 'param' | 'space'>): string =>
  `${c.param ?? ''}${c.space === 'scale' ? SCALE_SUFFIX : ''}`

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
  { id: 'percent_grandparent', label: '% of grandparent', needsParam: false },
  { id: 'percent_ancestor', label: '% of ancestor…', needsParam: false },
  { id: 'absolute_count', label: 'Absolute count (cells/µL)', needsParam: false },
  ...VALUE_STATS.map((s) => ({ id: s, label: STAT_LABELS(s), needsParam: true })),
]
/** What each statistic is, for tooltips and the statistics help (CV and robust CV are defined here). */
export const STAT_HELP: Partial<Record<TableColumn['stat'], string>> = {
  absolute_count:
    'Cells/µL = events in the population / events in the beads population x beads per test / sample volume (µL). Needs the sample tags or keywords "beads_per_test" and "volume_ul".',
  mean: 'Arithmetic mean of the events.',
  median: 'Middle value (50th percentile, linear interpolation).',
  geomean:
    'Geometric mean, exp(mean(ln x)), of the events with a value above 0 only; others are left out.',
  sd: 'Sample standard deviation (n - 1).',
  cv: 'CV = 100 x sample SD / |mean|, in percent.',
  rcv: 'Robust CV (rCV) = 100 x 0.5 x (P84 - P16) / |median|, in percent (FlowJo definition).',
  mode: 'Most frequent value, taken on the displayed scale (as FlowJo does): the centre of the fullest of 256 equal bins of the transformed values between their min and max, given back in data units (on the scale itself for a scale column).',
}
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
  id === 'formula'
    ? 'Formula'
    : id === 'percent_ancestor'
      ? '% of ancestor'
      : (COLUMN_STATS.find((s) => s.id === id)?.label ?? id)

/** Keyword/tag columns reuse TableColumn: param is `kw:KEY` or `tag:KEY` and stat is `count` (ignored). */
export const isMetaColumn = (c: TableColumn) => c.param !== null && /^(kw|tag|qc):/.test(c.param)
/** The QC column: `pass` / `review` per sample (empty when QC was not run), from the QC report. */
export const QC_PARAM = 'qc:flag'
export const metaValue = (c: TableColumn, s: SampleDoc, qc?: Record<string, string>): string => {
  const p = c.param ?? ''
  if (p.startsWith('qc:')) return qc?.[s.id] ?? ''
  return p.startsWith('kw:') ? (s.keywords[p.slice(3)] ?? '') : (s.tags[p.slice(4)] ?? '')
}
export const qcColumn = (id: string): TableColumn => ({
  id,
  population: null,
  stat: 'count',
  param: QC_PARAM,
  label: 'QC',
})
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

/**
 * A column whose population was deleted: it stays in the table, with empty cells. A column re-bound
 * from another group (it has a path, no deletion mark) is not missing: other groups resolve it.
 */
export const isMissingColumn = (c: TableColumn, gates: Record<string, GateDoc>) =>
  !isMetaColumn(c) &&
  c.population !== null &&
  !gates[c.population] &&
  (c.missing !== undefined || !c.path)

const shortCache = new WeakMap<Record<string, GateDoc>, Record<string, string>>()

/**
 * Shortest unique path suffix of every gate: its name, or `CD4/Act` and `CD8/Act` when two gates
 * share a name (one more parent level until the names differ).
 */
export function shortNames(gates: Record<string, GateDoc>): Record<string, string> {
  const hit = shortCache.get(gates)
  if (hit) return hit
  const paths = Object.fromEntries(Object.keys(gates).map((id) => [id, gatePath(gates, id)]))
  const out: Record<string, string> = {}
  for (const [id, p] of Object.entries(paths)) {
    let k = 1
    const clash = (n: number) => {
      const tail = p.slice(-n).join('/')
      return Object.entries(paths).some(([o, q]) => o !== id && q.slice(-n).join('/') === tail)
    }
    while (k < p.length && clash(k)) k++
    out[id] = p.slice(-k).join('/')
  }
  shortCache.set(gates, out)
  return out
}

/** Gate name, with as many parent names as it takes to tell it from other gates of the same name. */
export const shortName = (gates: Record<string, GateDoc>, id: string): string =>
  shortNames(gates)[id] ?? gates[id]?.name ?? id

const paramText = (c: TableColumn, pl: ParamLabels) =>
  c.param
    ? ` (${pl[c.param] ?? c.param})${c.space === 'scale' ? ` (${pl[c.param + SCALE_SUFFIX] ?? 'scale'})` : ''}`
    : ''

/** What the numbers of a "(scale)" statistic are: the transform and the span of its values. */
export function scaleName(t: TransformSpec): string {
  switch (t.type) {
    case 'logicle':
      return 'logicle 0-1'
    case 'log':
      return 'log 0-1'
    case 'biex':
      return 'biexponential 0-1'
    case 'asinh':
      return `arcsinh, cofactor ${t.cofactor}`
    default:
      return 'linear, data units'
  }
}

/** Samples that read `param` (by name or through their channel map): only they have a scale for it. */
export const samplesWith = (samples: SampleDoc[], param: string): SampleDoc[] =>
  samples.filter((s) => mappedParam(s, param) !== undefined)

/**
 * `pl` plus the scale name of each parameter the columns read on the displayed scale (under the
 * parameter + SCALE_SUFFIX), when every sample shows it on the same kind of scale.
 */
export function withScaleNames(
  pl: ParamLabels,
  columns: TableColumn[],
  transformOf: (param: string) => TransformSpec[],
): ParamLabels {
  const out = { ...pl }
  for (const c of columns) {
    if (c.space !== 'scale' || !c.param || out[c.param + SCALE_SUFFIX]) continue
    const names = new Set(transformOf(c.param).map(scaleName))
    if (names.size === 1) out[c.param + SCALE_SUFFIX] = [...names][0] as string
  }
  return out
}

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
  if (!gates[c.population]) {
    // Re-bound from another group: named by its path, resolved per sample group.
    if (c.missing === undefined && c.path?.length)
      return fullPath ? pathText(c.path) : (c.path[c.path.length - 1] as string)
    return fullPath && c.missing ? `${c.missing} (deleted)` : deletedName(c)
  }
  return fullPath ? populationPath(gates, c.population) : shortName(gates, c.population)
}

/** Name of a `% of ancestor` column's reference population. */
function ancestorText(c: TableColumn, gates: Record<string, GateDoc>, fullPath = false): string {
  const a = c.ancestor ?? null
  if (a === null) return 'All events'
  if (gates[a]) return fullPath ? populationPath(gates, a) : shortName(gates, a)
  const p = c.ancestorPath ?? []
  return fullPath ? pathText(p) : (p[p.length - 1] ?? 'Population')
}

/** Statistic part of a column name; `% of ancestor` names its ancestor. */
function statText(c: TableColumn, gates: Record<string, GateDoc>, fullPath = false): string {
  if (c.stat === 'percent_ancestor') return `% of ${ancestorText(c, gates, fullPath)}`
  if (c.stat === 'absolute_count' && fullPath)
    return `Absolute count (cells/µL, beads: ${ancestorText(c, gates, true)})`
  return statLabel(c.stat)
}

const metaName = (c: TableColumn) =>
  c.param?.startsWith('qc:')
    ? 'QC flag'
    : `${c.param?.startsWith('tag:') ? 'Tag' : 'Keyword'} ${c.param?.slice(c.param.indexOf(':') + 1)}`

/** Short automatic name: `Gate name · Statistic (Parameter)`. Ignores a user label. */
export function columnIdentity(
  c: TableColumn,
  gates: Record<string, GateDoc>,
  pl: ParamLabels = {},
): string {
  if (isMetaColumn(c)) return metaName(c)
  if (c.stat === 'formula') return `Formula ${c.formula ?? ''}`.trim()
  return `${populationText(c, gates)} · ${statText(c, gates)}${paramText(c, pl)}`
}

/** Full automatic name with the population path, for tooltips and file headers. */
export function columnPath(
  c: TableColumn,
  gates: Record<string, GateDoc>,
  pl: ParamLabels = {},
): string {
  if (isMetaColumn(c)) return metaName(c)
  if (c.stat === 'formula') return `Formula ${c.formula ?? ''}`.trim()
  return `${populationText(c, gates, true)} · ${statText(c, gates, true)}${paramText(c, pl)}`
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
  /** Footnotes after the data (tailored gates, subsamples, geometric mean); only written when true (data files stay machine-readable). */
  notes?: boolean | undefined
  /** LIMS-clean file: ASCII names with `pct` for `%`, values rounded as on screen (or per Decimals). */
  lims?: boolean | undefined
  /** Line ending of the file: LF by default, CRLF for the Excel variant. */
  eol?: '\n' | '\r\n' | undefined
  /** With Decimals "Auto", values rounded as on screen rather than at full precision (Excel). */
  rounded?: boolean | undefined
}
export const exportOptions = (t: TableDoc): ExportOptions => ({
  decimals: t.decimals,
  headerPaths: t.headerPaths,
  ascii: t.asciiHeaders,
})

/** ASCII-only text: `·` and dashes become `-`, accents are dropped, anything else becomes `_`. */
export const asciiText = (s: string) =>
  asciiSuperscripts(tightSuperscripts(s))
    .replace(/\s*·\s*/g, ' - ')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/µ|μ/g, 'u')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]/g, '_')

/** ASCII text for a LIMS: as `asciiText`, with `%` written `pct`. */
export const limsText = (s: string) => asciiText(s).replace(/%/g, 'pct')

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
  return opts.ascii ? (opts.lims ? limsText(text) : asciiText(text)) : text
}

export type NeededStat = StatName | 'geomean_n'
export interface Needed {
  populations: (string | null)[]
  /** Parameters and statistics computed on data values. */
  params: string[]
  stats: NeededStat[]
  /** Same, for columns that chose the displayed (transformed) scale. */
  scaleParams: string[]
  scaleStats: NeededStat[]
}

/** What the engine must compute so every non-meta column can be filled in. */
export function neededStats(columns: TableColumn[], gates: Record<string, GateDoc>): Needed {
  const pops = new Set<string | null>([null])
  const params = new Set<string>()
  const stats = new Set<NeededStat>(['count'])
  const sParams = new Set<string>()
  const sStats = new Set<NeededStat>(['count'])
  for (const c of columns) {
    if (isMetaColumn(c) || isMissingColumn(c, gates) || c.stat === 'formula') continue
    if (c.population !== null && !gates[c.population]) continue
    pops.add(c.population)
    const parent = c.population ? (gates[c.population]?.parent ?? null) : null
    if (c.stat === 'percent_parent' && c.population) pops.add(parent)
    if (c.stat === 'percent_grandparent' && c.population) {
      pops.add(parent)
      pops.add(parent ? (gates[parent]?.parent ?? null) : null)
    }
    if (c.stat === 'percent_ancestor' || c.stat === 'absolute_count') {
      const a = c.ancestor ?? null
      if (a === null || gates[a]) pops.add(a)
    }
    if (VALUE_STATS.includes(c.stat as StatName) && c.param) {
      const [ps, ss] = c.space === 'scale' ? [sParams, sStats] : [params, stats]
      ps.add(c.param)
      ss.add(c.stat as StatName)
      if (c.stat === 'geomean') ss.add('geomean_n')
      // the mode is binned on the displayed scale (as FlowJo does), then given in data units
      if (c.stat === 'mode') {
        sParams.add(c.param)
        sStats.add('mode')
      }
    }
  }
  return {
    populations: [...pops],
    params: [...params].sort(),
    stats: [...stats].sort(),
    scaleParams: [...sParams].sort(),
    scaleStats: sParams.size > 0 ? [...sStats].sort() : [],
  }
}

const popKey = (id: string | null) => id ?? ALL_KEY
const countOf = (r: SampleStats, id: string | null) => r.results[popKey(id)]?.count ?? null

/** Value of one cell, or null when it cannot be computed (missing data, parent has zero events). */
export function cellValue(
  c: TableColumn,
  r: SampleStats | undefined,
  gates: Record<string, GateDoc>,
  sample?: SampleDoc,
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
    case 'percent_grandparent': {
      const n = countOf(r, c.population)
      const parent = c.population ? (gates[c.population]?.parent ?? null) : null
      const gp = parent ? (gates[parent]?.parent ?? null) : null
      const p = countOf(r, gp)
      return n === null || !p ? null : (n / p) * 100
    }
    case 'percent_ancestor': {
      const a = c.ancestor ?? null
      if (a !== null && !gates[a]) return null
      const n = countOf(r, c.population)
      const p = countOf(r, a)
      return n === null || !p ? null : (n / p) * 100
    }
    case 'absolute_count': {
      const a = c.ancestor ?? null
      if (a === null || !gates[a]) return null
      const setup = sample ? beadsSetup(sample) : null
      return setup
        ? absoluteCount(countOf(r, c.population), countOf(r, a), setup.perTest, setup.volume)
        : null
    }
    case 'formula':
      return null
    default:
      return c.param
        ? (r.results[popKey(c.population)]?.params[paramKey(c)]?.[c.stat] ?? null)
        : null
  }
}

/**
 * Cells/µL from bead counts: events in the population / events in the beads population x beads per
 * test / volume (µL). Null when a count is missing, no beads were seen, or the volume is not above 0.
 */
export function absoluteCount(
  n: number | null,
  beads: number | null,
  perTest: number,
  volume: number,
): number | null {
  if (n === null || !beads || !(perTest > 0) || !(volume > 0)) return null
  return ((n / beads) * perTest) / volume
}

const numberOf = (v: string | undefined): number | null => {
  if (v === undefined) return null
  const x = Number(v.replace(/,/g, '').trim())
  return v.trim() !== '' && Number.isFinite(x) ? x : null
}
const keyNorm = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, '')
const lookup = (rec: Record<string, string>, names: string[]): number | null => {
  for (const k of Object.keys(rec)) if (names.includes(keyNorm(k))) return numberOf(rec[k])
  return null
}
/**
 * Beads per test and sample volume (µL) of a sample, from its tags or, failing that, its keywords:
 * `beads_per_test` (also "beads per test", "bead count") and `volume_ul` (also "volume", "sample volume").
 */
export function beadsSetup(s: SampleDoc): { perTest: number; volume: number } | null {
  const perTestNames = ['beadspertest', 'beadcount', 'beadspertube', 'beads']
  const volumeNames = ['volumeul', 'volume', 'samplevolume', 'samplevolumeul']
  const perTest = lookup(s.tags, perTestNames) ?? lookup(s.keywords, perTestNames)
  const volume = lookup(s.tags, volumeNames) ?? lookup(s.keywords, volumeNames)
  return perTest !== null && volume !== null ? { perTest, volume } : null
}

/** Events a geometric-mean cell is taken over (value > 0) of the population's events; null for other columns. */
export function geomeanShare(
  c: TableColumn,
  r: SampleStats | undefined,
): { n: number; total: number } | null {
  if (c.stat !== 'geomean' || !c.param || !r) return null
  const res = r.results[popKey(c.population)]
  const n = res?.params[paramKey(c)]?.geomean_n
  return res && typeof n === 'number' ? { n, total: res.count } : null
}

/** `94.9 %` style share. */
const sharePct = (n: number, total: number) =>
  `${total > 0 ? ((100 * n) / total).toFixed(1) : '0.0'} %`

/**
 * Tooltip of a geometric-mean cell when more than 1 % of the population's events are left out
 * (they are not above 0), else null.
 */
export function geomeanCellNote(c: TableColumn, r: SampleStats | undefined): string | null {
  const g = geomeanShare(c, r)
  if (!g || g.total === 0 || (g.total - g.n) / g.total <= 0.01) return null
  return `Geometric mean of events > 0 only: ${sharePct(g.total - g.n, g.total)} of the events (${(g.total - g.n).toLocaleString()} of ${g.total.toLocaleString()}) are not above 0 and are left out`
}

/**
 * "of events > 0 (n = 1,234, 94.9 %)" over the given samples, for one geometric-mean column (header
 * tooltip) or all of them (table footnote); null when there is no geometric-mean value.
 */
export function geomeanBasis(cells: [TableColumn, SampleStats | undefined][]): string | null {
  let n = 0
  let total = 0
  for (const [c, r] of cells) {
    const g = geomeanShare(c, r)
    if (g) {
      n += g.n
      total += g.total
    }
  }
  return total > 0 ? `of events > 0 (n = ${n.toLocaleString()}, ${sharePct(n, total)})` : null
}

/** Decimals choices: automatic, or 0-6 fixed. */
export const DECIMALS = [0, 1, 2, 3, 4, 5, 6] as const

export const isPercent = (stat: TableColumn['stat']) =>
  stat === 'percent_parent' ||
  stat === 'percent_total' ||
  stat === 'percent_grandparent' ||
  stat === 'percent_ancestor' ||
  stat === 'cv' ||
  stat === 'rcv'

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
  /** Name of the sample's group (tables covering several groups). */
  group?: string
  /** Per cell: why the sample's group has no value (its tree lacks the population), else null. */
  absent?: (string | null)[]
  /** Cells with no value because the sample has no statistics (not computed, failed, loading). */
  missing?: MissingCell[]
}

/** A cell that should have a value but has none: its sample's statistics are not there. */
export interface MissingCell {
  sampleId: string
  columnId: string
  reason: string
}

/** The statistic cells of a sample that has no statistics (columns that cannot have a value are skipped). */
function sampleMissing(
  s: SampleDoc,
  cols: TableColumn[],
  absent: (string | null)[] | undefined,
  gates: Record<string, GateDoc>,
  reason: string,
): MissingCell[] {
  return cols.flatMap((c, i) =>
    isMetaColumn(c) || c.stat === 'formula' || absent?.[i] || isMissingColumn(c, gates)
      ? []
      : [{ sampleId: s.id, columnId: c.id, reason }],
  )
}

/**
 * Missing cells of a table: one per statistic column of every sample in `sampleIds` that has no
 * entry in `stats` (`reasons[sampleId]` says why).
 */
export function missingCells(
  table: TableDoc | undefined,
  sampleIds: string[],
  stats: Record<string, SampleStats | undefined>,
  views: Record<string, GroupView> | undefined,
  samples: Record<string, SampleDoc>,
  reasons: Record<string, string> = {},
  homeGates: Record<string, GateDoc> = {},
): MissingCell[] {
  if (!table) return []
  return sampleIds.flatMap((id) => {
    const s = samples[id]
    if (!s || stats[id]) return []
    const v = views?.[s.groupId]
    return sampleMissing(
      s,
      v?.columns ?? table.columns,
      v?.absent,
      v?.gates ?? homeGates,
      reasons[id] ?? 'No statistics for this sample',
    )
  })
}

/**
 * A table's columns as one group sees them: populations (and ancestors) re-bound to that group's
 * gates by path. `absent[i]` says why column i has no population there (null when it has).
 */
export interface GroupView {
  groupId: string
  name: string
  gates: Record<string, GateDoc>
  columns: TableColumn[]
  absent: (string | null)[]
  tailored: TailoredGates
}

export function groupView(
  doc: Pick<WorkspaceDoc, 'groups'>,
  table: Pick<TableDoc, 'groupId' | 'columns'>,
  groupId: string,
): GroupView {
  const g = doc.groups[groupId]
  const gates = g?.gates ?? {}
  const absent: (string | null)[] = []
  const columns = table.columns.map((c) => {
    if (isMetaColumn(c) || c.stat === 'formula' || groupId === table.groupId) {
      absent.push(null)
      return c
    }
    const r = resolveIn(doc, table.groupId, c.population, c.path, groupId)
    let out: TableColumn = c
    if (r.ok) {
      const { missing: _, ...rest } = c
      out = { ...rest, population: r.id }
      absent.push(null)
    } else absent.push(missingText(r))
    if ((c.stat === 'percent_ancestor' || c.stat === 'absolute_count') && c.ancestor) {
      const a = resolveIn(doc, table.groupId, c.ancestor, c.ancestorPath, groupId)
      if (a.ok) out = { ...out, ancestor: a.id }
      else if (r.ok) {
        absent[absent.length - 1] = missingText(a)
        out = { ...out, ancestor: `${c.ancestor}#absent` }
      }
    }
    return out
  })
  return { groupId, name: g?.name ?? groupId, gates, columns, absent, tailored: g?.tailored ?? {} }
}

/** One view per group the table covers (its home group and its scope). */
export function groupViews(
  doc: Pick<WorkspaceDoc, 'groups' | 'groupOrder'>,
  table: Pick<TableDoc, 'groupId' | 'columns' | 'scope'>,
): Record<string, GroupView> {
  const ids = new Set([table.groupId, ...scopeGroups(doc, table.groupId, table.scope)])
  return Object.fromEntries([...ids].map((g) => [g, groupView(doc, table, g)]))
}

type Token = { k: 'n'; v: number } | { k: 'v'; i: number } | { k: 'o'; v: string }

/** Letters of a formula (A = 0, B = 1 …), or null when it does not parse. */
export function formulaVars(src: string): number[] | null {
  const f = compileFormula(src)
  return f ? f.vars : null
}

/**
 * A formula over column values: numbers, letters A-Z (the referenced columns), + - * / and
 * parentheses. Null when it does not parse. Division by zero and missing values give null.
 */
export function compileFormula(
  src: string,
): { vars: number[]; eval: (v: (i: number) => number | null) => number | null } | null {
  const toks: Token[] = []
  const re = /\s*(?:(\d+(?:\.\d+)?|\.\d+)|([A-Za-z])|([-+*/()]))/y
  let pos = 0
  const text = src.trim()
  while (pos < text.length) {
    re.lastIndex = pos
    const m = re.exec(text)
    if (!m) return null
    pos = re.lastIndex
    if (m[1] !== undefined) toks.push({ k: 'n', v: Number(m[1]) })
    else if (m[2] !== undefined) toks.push({ k: 'v', i: m[2].toUpperCase().charCodeAt(0) - 65 })
    else toks.push({ k: 'o', v: m[3] as string })
  }
  if (toks.length === 0) return null
  type Node = (v: (i: number) => number | null) => number | null
  let i = 0
  const vars = new Set<number>()
  const peek = () => toks[i]
  const isOp = (t: Token | undefined, o: string) => t?.k === 'o' && t.v === o
  const bin =
    (a: Node, b: Node, f: (x: number, y: number) => number | null): Node =>
    (v) => {
      const x = a(v)
      const y = b(v)
      return x === null || y === null ? null : f(x, y)
    }
  const atom = (): Node | null => {
    const t = toks[i++]
    if (!t) return null
    if (t.k === 'n') return () => t.v
    if (t.k === 'v') {
      vars.add(t.i)
      return (v) => v(t.i)
    }
    if (t.v === '-') {
      const a = atom()
      return a ? (v) => ((x) => (x === null ? null : -x))(a(v)) : null
    }
    if (t.v === '(') {
      const e = expr()
      if (!e || !isOp(toks[i++], ')')) return null
      return e
    }
    return null
  }
  const term = (): Node | null => {
    let a = atom()
    while (a && (isOp(peek(), '*') || isOp(peek(), '/'))) {
      const op = (toks[i++] as { v: string }).v
      const b = atom()
      if (!b) return null
      a = bin(a, b, op === '*' ? (x, y) => x * y : (x, y) => (y === 0 ? null : x / y))
    }
    return a
  }
  const expr = (): Node | null => {
    let a = term()
    while (a && (isOp(peek(), '+') || isOp(peek(), '-'))) {
      const op = (toks[i++] as { v: string }).v
      const b = term()
      if (!b) return null
      a = bin(a, b, op === '+' ? (x, y) => x + y : (x, y) => x - y)
    }
    return a
  }
  const root = expr()
  if (!root || i !== toks.length) return null
  return {
    vars: [...vars].sort((a, b) => a - b),
    eval: (v) => {
      const r = root(v)
      return r === null || !Number.isFinite(r) ? null : r
    },
  }
}

/** Formula columns computed from the row's other cells (formulas may use earlier formulas). */
function applyFormulas(columns: TableColumn[], cells: (number | string | null)[]): void {
  const index = new Map(columns.map((c, i) => [c.id, i]))
  const done = new Set<number>()
  const value = (i: number, depth: number): number | null => {
    const c = columns[i]
    if (!c) return null
    if (c.stat !== 'formula' || done.has(i)) {
      const v = cells[i]
      return typeof v === 'number' ? v : null
    }
    done.add(i)
    if (depth > 16) return null
    const f = compileFormula(c.formula ?? '')
    const out = f
      ? f.eval((k) => {
          const ref = c.refs?.[k]
          const j = ref === undefined ? undefined : index.get(ref)
          return j === undefined || j === i ? null : value(j, depth + 1)
        })
      : null
    cells[i] = out
    return out
  }
  for (const [i, c] of columns.entries()) if (c.stat === 'formula') value(i, 0)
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

/** Why a statistic column has no value on a sample lacking a gate's parameter, else null. */
function lackCell(
  c: TableColumn,
  gates: Record<string, GateDoc>,
  lack: Map<string, string[]>,
): string | null {
  if (isMetaColumn(c) || c.stat === 'formula' || !c.population) return null
  const names = lack.get(c.population)
  return names
    ? `${lackText(names)}: ${gates[c.population]?.name ?? 'this population'} cannot be counted`
    : null
}

/**
 * One row per sample. `views` (by group id) give each sample's group its own gates and re-bound
 * columns; without them every sample uses `gates` and the table's columns.
 */
export function buildRows(
  table: TableDoc,
  samples: SampleDoc[],
  stats: Record<string, SampleStats | undefined>,
  gates: Record<string, GateDoc>,
  tailored: TailoredGates = {},
  views?: Record<string, GroupView>,
  qc?: Record<string, string>,
): TableRow[] {
  const groups = new Set(samples.map((s) => s.groupId))
  return samples.map((s) => {
    const v = views?.[s.groupId]
    const cols = v?.columns ?? table.columns
    const g = v?.gates ?? gates
    const mine = (v?.tailored ?? tailored)[s.id]
    const cells = cols.map((c) =>
      isMetaColumn(c) ? metaValue(c, s, qc) : cellValue(c, stats[s.id], g, s),
    )
    // a population needing a parameter the sample lacks has no value ("—" with the reason), not 0
    const lack = s.params ? gatesMissingParams(Object.values(g), s) : new Map<string, string[]>()
    const lacking = lack.size > 0 ? cols.map((c) => lackCell(c, g, lack)) : null
    if (lacking)
      lacking.forEach((t, i) => {
        if (t) cells[i] = null
      })
    // absolute counts need the sample's beads per test and volume
    const unbeaded =
      cols.some((c) => c.stat === 'absolute_count') && !beadsSetup(s)
        ? cols.map((c) =>
            c.stat === 'absolute_count'
              ? 'Needs the sample tags beads_per_test and volume_ul (or keywords of those names)'
              : null,
          )
        : null
    applyFormulas(cols, cells)
    const row: TableRow = {
      sample: s,
      cells,
      tailored: cols.map((c) => tailoredOnPath(c, g, mine)),
    }
    if (views && groups.size > 1) row.group = v?.name ?? s.groupId
    if (v?.absent.some((a) => a !== null)) row.absent = v.absent
    if (lacking?.some(Boolean)) row.absent = lacking.map((t, i) => row.absent?.[i] ?? t)
    if (unbeaded) row.absent = unbeaded.map((t, i) => row.absent?.[i] ?? t)
    if (!stats[s.id]) {
      const m = sampleMissing(s, cols, v?.absent, g, 'No statistics for this sample')
      if (m.length > 0) row.missing = m
    }
    return row
  })
}

/** Rows of several groups: a Group column goes into every export. */
export const multiGroup = (rows: TableRow[]) => rows.some((r) => r.group !== undefined)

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

/** Footnote on geometric-mean columns: only events above 0 enter it. */
export function geomeanNotes(columns: TableColumn[], o: ExportOptions = {}): string[] {
  return columns.some((c) => c.stat === 'geomean')
    ? [textOf('Geometric mean is of events > 0 only (events at or below 0 are left out).', o)]
    : []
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

/** Sort column `col` (-1: sample name, -2: group, in the table's group order), else as given. */
export function sortRows(rows: TableRow[], col: number | null, dir: 'asc' | 'desc'): TableRow[] {
  if (col === null) return rows
  const m = dir === 'asc' ? 1 : -1
  if (col === -2) {
    const rank = new Map<string, number>()
    for (const r of rows) if (!rank.has(r.group ?? '')) rank.set(r.group ?? '', rank.size)
    const at = (r: TableRow) => rank.get(r.group ?? '') ?? 0
    return [...rows].sort((a, b) => (at(a) - at(b)) * m)
  }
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
  const s = plainCell(tightSuperscripts(String(v)))
  return /[",\r\n\t]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/**
 * Value as written to files and the clipboard: `decimals` fixed places when set; with Decimals
 * "Auto" the full-precision number (15 significant digits, no float noise), since the on-screen rounding is for
 * reading only. Counts are whole numbers; text as is; null when missing.
 */
export function fileNumber(
  c: TableColumn,
  v: number | string | null,
  decimals?: number | null,
  rounded?: boolean,
): string | null {
  if (typeof v !== 'number') return v
  if ((decimals === null || decimals === undefined) && c.stat !== 'count' && !rounded) {
    if (!Number.isFinite(v)) return null
    // 15 significant digits: the double's last digits are arithmetic noise (90.45299999999999)
    return v === 0 ? '0' : String(Number(v.toPrecision(15)))
  }
  const s = formatStat(v, c.stat, decimals)
  return s === '' ? null : s
}

const lines = (rows: (string | number | null)[][], sep: string, eol: string = '\n') =>
  `${rows.map((r) => r.map(csvCell).join(sep)).join(eol)}${eol}`

/** File headers; columns that would read the same get their full population path. */
export function fileHeaders(
  cols: TableColumn[],
  gates: Record<string, GateDoc>,
  pl: ParamLabels,
  o: ExportOptions,
): string[] {
  const heads = cols.map((c) => columnLabel(c, gates, pl, o))
  const count = new Map<string, number>()
  for (const h of heads) count.set(h, (count.get(h) ?? 0) + 1)
  return heads.map((h, i) =>
    (count.get(h) ?? 0) > 1
      ? columnLabel(cols[i] as TableColumn, gates, pl, { ...o, headerPaths: true })
      : h,
  )
}

const textOf = (s: string, o: ExportOptions) =>
  o.ascii ? (o.lims ? limsText(s) : asciiText(s)) : s

/**
 * The table and rows without the columns on the displayed scale (CSV for LIMS leaves out their
 * unit-less 0-1 numbers unless asked).
 */
export function withoutScaleColumns(
  table: TableDoc,
  rows: TableRow[],
): { table: TableDoc; rows: TableRow[] } {
  const keep = table.columns.flatMap((c, i) => (c.space === 'scale' ? [] : [i]))
  if (keep.length === table.columns.length) return { table, rows }
  const pick = <T>(xs: T[] | undefined) => (xs ? keep.map((i) => xs[i] as T) : xs)
  return {
    table: { ...table, columns: keep.map((i) => table.columns[i] as TableColumn) },
    rows: rows.map((r) => {
      const out: TableRow = { ...r, cells: keep.map((i) => r.cells[i] ?? null) }
      const t = pick(r.tailored)
      if (t) out.tailored = t
      const a = pick(r.absent)
      if (a) out.absent = a
      return out
    }),
  }
}

/** Wide CSV (or TSV): one row per sample, one column per table column. */
export function serializeTable(
  table: TableDoc,
  rows: TableRow[],
  gates: Record<string, GateDoc>,
  sep: ',' | '\t' = ',',
  pl: ParamLabels = {},
  o: ExportOptions = exportOptions(table),
): string {
  const grouped = multiGroup(rows)
  const header = [
    'Sample',
    ...(grouped ? ['Group'] : []),
    ...fileHeaders(table.columns, gates, pl, o),
  ]
  const body = rows.map((r) => [
    textOf(r.sample.name, o),
    ...(grouped ? [textOf(r.group ?? '', o)] : []),
    ...table.columns.map((c, i) => {
      const v = fileNumber(c, r.cells[i] ?? null, o.decimals, o.lims || o.rounded)
      return typeof v === 'string' && isMetaColumn(c) ? textOf(v, o) : v
    }),
  ])
  const notes =
    o.notes !== true
      ? []
      : [
          ...tailoredNotes(rows, [...table.columns.keys()], o),
          ...subsampleNotes(rows, o),
          ...geomeanNotes(table.columns, o),
        ]
  return lines(
    [header, ...body, ...(notes.length ? [[], ...notes.map((n) => [n])] : [])],
    sep,
    o.eol,
  )
}

/** Footnotes of a table export (tailored gates, subsamples, geometric mean) as plain text, '' when none. */
export function serializeNotes(
  table: TableDoc,
  rows: TableRow[],
  o: ExportOptions = exportOptions(table),
): string {
  const notes = [
    ...tailoredNotes(rows, [...table.columns.keys()], o),
    ...subsampleNotes(rows, o),
    ...geomeanNotes(table.columns, o),
  ]
  return notes.length ? `${notes.join(o.eol ?? '\n')}${o.eol ?? '\n'}` : ''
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
  const grouped = multiGroup(rows)
  const out: (string | number | null)[][] = [
    [
      'sample',
      ...(grouped ? ['group'] : []),
      'population',
      'population_name',
      'statistic',
      'parameter',
      'label',
      'value',
      'tailored',
      // only when a sample is a subsample: keep every n-th event
      ...(rows.some((r) => r.sample.every) ? ['subsample_every'] : []),
      // only when a column is computed on the displayed scale
      ...(table.columns.some((c) => c.space === 'scale') ? ['space'] : []),
    ],
  ]
  const sub = rows.some((r) => r.sample.every)
  const spaced = table.columns.some((c) => c.space === 'scale')
  for (const r of rows)
    for (const [i, c] of table.columns.entries()) {
      const v = fileNumber(c, r.cells[i] ?? null, o.decimals, o.lims)
      const p = c.param ?? ''
      const g = grouped ? [r.group ?? ''] : []
      const row = isMetaColumn(c)
        ? [
            r.sample.name,
            ...g,
            '',
            '',
            p.startsWith('tag:') ? 'tag' : p.startsWith('qc:') ? 'qc' : 'keyword',
            p.slice(p.indexOf(':') + 1),
            c.label,
            v ?? '',
            '',
          ]
        : [
            r.sample.name,
            ...g,
            populationText(c, gates, true),
            populationText(c, gates),
            c.stat === 'percent_ancestor' ? statText(c, gates, true) : statLabel(c.stat),
            c.param ? (pl[c.param] ?? c.param) : '',
            c.label,
            v,
            (r.tailored?.[i] ?? []).join('; '),
          ]
      if (sub) row.push(r.sample.every ? String(r.sample.every) : '')
      if (spaced)
        row.push(c.param && !isMetaColumn(c) ? (c.space === 'scale' ? 'scale' : 'data') : '')
      out.push(row.map((x) => (typeof x === 'string' ? textOf(x, o) : x)))
    }
  return lines(out, ',', o.eol)
}

export interface PrismTable {
  /** Statistic of the table, e.g. `Median (BUV496-A · CD4)`. */
  statistic: string
  csv: string
}

/**
 * Prism grouped tables: one per statistic (statistic and parameter), populations as rows and
 * samples as columns. Keyword and tag columns are left out (Prism tables hold numbers).
 *
 * With `groupBy` (a sample's group name, keyword or tag value), samples become Prism data sets:
 * the first header row names each data set over its replicate sub-columns (padded to the largest
 * set), the second names the samples. Pasted into a Prism grouped table with that many replicates,
 * each data set is one condition (Unstim, Stim) and each row a population.
 */
export function serializePrism(
  table: TableDoc,
  rows: TableRow[],
  gates: Record<string, GateDoc>,
  pl: ParamLabels = {},
  o: ExportOptions = exportOptions(table),
  groupBy?: (r: TableRow) => string,
): PrismTable[] {
  const groups = new Map<string, number[]>()
  for (const [i, c] of table.columns.entries()) {
    if (isMetaColumn(c)) continue
    const key = `${statText(c, gates)}${paramText(c, pl)}`
    groups.set(key, [...(groups.get(key) ?? []), i])
  }
  // Data sets in first-seen order, each with its rows; sub-columns padded to the largest set.
  const sets = new Map<string, TableRow[]>()
  if (groupBy) for (const r of rows) sets.set(groupBy(r), [...(sets.get(groupBy(r)) ?? []), r])
  const width = Math.max(0, ...[...sets.values()].map((l) => l.length))
  const pad = <T>(l: T[], fill: T) => [...l, ...Array<T>(width - l.length).fill(fill)]
  return [...groups].map(([statistic, cols]) => {
    const head: (string | number | null)[][] = groupBy
      ? [
          ['Population', ...[...sets.keys()].flatMap((k) => pad([textOf(k, o)], ''))],
          [
            '',
            ...[...sets.values()].flatMap((l) =>
              pad(
                l.map((r) => textOf(r.sample.name, o)),
                '',
              ),
            ),
          ],
        ]
      : [['Population', ...rows.map((r) => textOf(r.sample.name, o))]]
    const out = [...head]
    for (const i of cols) {
      const c = table.columns[i] as TableColumn
      const missing = isMissingColumn(c, gates)
      const name = c.label
        ? missing
          ? `${c.label} (deleted)`
          : c.label
        : c.stat === 'formula'
          ? columnIdentity(c, gates, pl)
          : populationText(c, gates, !!o.headerPaths)
      const value = (r: TableRow) => fileNumber(c, r.cells[i] ?? null, o.decimals, o.lims)
      out.push([
        textOf(name, o),
        ...(groupBy ? [...sets.values()].flatMap((l) => pad(l.map(value), null)) : rows.map(value)),
      ])
    }
    const notes = o.notes
      ? [
          ...tailoredNotes(rows, cols, o),
          ...subsampleNotes(rows, o),
          ...geomeanNotes(
            cols.map((i) => table.columns[i] as TableColumn),
            o,
          ),
        ]
      : []
    if (notes.length) out.push([], ...notes.map((n) => [n]))
    return { statistic: textOf(statistic, o), csv: lines(out, ',', o.eol) }
  })
}

/**
 * How Prism data sets are formed: `group` (the sample's group), `kw:<keyword>` or `tag:<tag>`.
 * Samples without a value form the data set "(no value)".
 */
export function prismGroupKey(
  by: string,
  groupName: (s: SampleDoc) => string,
): (r: TableRow) => string {
  if (by === 'group') return (r) => r.group ?? groupName(r.sample)
  const key = by.slice(by.indexOf(':') + 1)
  const fromKw = by.startsWith('kw:')
  return (r) => (fromKw ? r.sample.keywords[key] : r.sample.tags[key]) || '(no value)'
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
 * Group for a counts table: the first preferred group that has samples and gates, else the gated
 * group with the most samples; when no group has gates, as `pickTableGroup`.
 */
export function pickGatedGroup(doc: GroupSource, preferred: (string | null | undefined)[]): string {
  const n = new Map<string, number>()
  for (const id of doc.sampleOrder) {
    const g = doc.samples[id]?.groupId
    if (g) n.set(g, (n.get(g) ?? 0) + 1)
  }
  const gated = (g: string) => (doc.groups[g]?.gateOrder.length ?? 0) > 0
  for (const g of preferred) if (g && doc.groups[g] && (n.get(g) ?? 0) > 0 && gated(g)) return g
  const best = doc.groupOrder
    .filter((g) => doc.groups[g] && gated(g) && (n.get(g) ?? 0) > 0)
    .sort((a, b) => (n.get(b) ?? 0) - (n.get(a) ?? 0))[0]
  return best ?? pickTableGroup(doc, preferred)
}

/**
 * Rows of a new table: every group that has all the table's populations by path (the groups
 * sharing the home group's gate tree). 'all' when that is every non-control group; undefined
 * (the home group alone) when no other group qualifies.
 */
export function defaultScope(
  doc: Pick<WorkspaceDoc, 'groups' | 'groupOrder'> & Partial<Pick<WorkspaceDoc, 'samples'>>,
  home: string,
  columns: TableColumn[],
): TableDoc['scope'] {
  // an empty group (the "All samples" left behind by a keyword rule) neither counts nor blocks 'all'
  const all = Object.values(doc.samples ?? {})
  const filled = (g: string) => all.length === 0 || g === home || all.some((s) => s.groupId === g)
  const cands = doc.groupOrder.filter((g) => doc.groups[g] && !doc.groups[g]?.controls && filled(g))
  const share = cands.filter(
    (g) =>
      g === home || groupView(doc, { groupId: home, columns }, g).absent.every((a) => a === null),
  )
  if (cands.length < 2 || share.length < 2 || !share.includes(home)) return undefined
  return share.length === cands.length ? 'all' : share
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

/**
 * Every combination of populations × statistics × parameters (statistics without a parameter once
 * per population), skipping combinations the table already has and `% of parent` of all events.
 */
export function combinationColumns(
  existing: TableColumn[],
  pops: (string | null)[],
  stats: TableColumn['stat'][],
  params: string[],
  newId: () => string,
  space?: 'scale',
): TableColumn[] {
  const key = (c: Pick<TableColumn, 'population' | 'stat' | 'param' | 'space'>) =>
    `${c.population}|${c.stat}|${c.param}|${c.space ?? ''}`
  const seen = new Set(existing.filter((c) => !isMetaColumn(c)).map(key))
  const out: TableColumn[] = []
  for (const population of pops)
    for (const stat of stats) {
      const needs = COLUMN_STATS.find((s) => s.id === stat)?.needsParam ?? false
      if (population === null && (stat === 'percent_parent' || stat === 'percent_grandparent'))
        continue
      for (const param of needs ? params : [null]) {
        const c = { population, stat, param, ...(needs && space ? { space } : {}) }
        if (seen.has(key(c))) continue
        seen.add(key(c))
        out.push({ id: newId(), ...c, label: '' })
      }
    }
  return out
}

/**
 * A template's columns for a table of home group `home`: new ids, populations re-bound by path
 * (formula references follow the new ids).
 */
export function columnsFromTemplate(
  doc: Pick<WorkspaceDoc, 'groups'>,
  home: string,
  columns: TableColumn[],
  newId: () => string,
): TableColumn[] {
  const ids = Object.fromEntries(columns.map((c) => [c.id, newId()]))
  return rebindColumns(doc, home, home, columns, ids)
}

/**
 * Existing columns followed by the template's: a template column whose header (its label, else the
 * name shown for it) is already taken gets a numbered label ("Count (2)") so headers stay unique.
 */
export function appendTemplateColumns(
  existing: TableColumn[],
  incoming: TableColumn[],
  gates: Record<string, GateDoc>,
  pl: ParamLabels = {},
): TableColumn[] {
  const taken = new Set(existing.map((c) => columnLabel(c, gates, pl)))
  const added = incoming.map((c) => {
    const head = columnLabel(c, gates, pl)
    if (!taken.has(head)) {
      taken.add(head)
      return c
    }
    let k = 2
    while (taken.has(`${head} (${k})`)) k++
    const label = `${head} (${k})`
    taken.add(label)
    return { ...c, label }
  })
  return [...existing, ...added]
}

/** A table's columns as a template (paths kept, deletion marks dropped). */
export function templateColumns(doc: Pick<WorkspaceDoc, 'groups'>, table: TableDoc): TableColumn[] {
  return columnsWithPaths(doc, table.groupId, table.columns).map(({ missing: _, ...c }) => c)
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
