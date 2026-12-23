import type { ChartDoc, GateDoc, SampleDoc, TableColumn, TableDoc } from '@flowstate/state'
import {
  type ChartData,
  type ChartSeries,
  rowTip,
  seriesAnalysis,
  seriesLabel,
} from '../../export/charts'
import { safeColor } from '../../export/svgText'
import { categoricalColor } from '../analysis/lib'
import {
  columnTitle,
  isMetaColumn,
  isMissingColumn,
  isPercent,
  type ParamLabels,
  populationText,
  statLabel,
  type TableRow,
} from '../tables/compute'
import type { ComparisonRow } from './compare'
import { formatP, g6, mean, shapiroWilk, summarize } from './stats'

/** Charts of a table, in document order. */
export function chartsOf(
  doc: { charts?: Record<string, ChartDoc> | undefined; chartOrder?: string[] | undefined },
  tableId: string,
): ChartDoc[] {
  return (doc.chartOrder ?? []).flatMap((id) => {
    const c = doc.charts?.[id]
    return c && c.tableId === tableId ? [c] : []
  })
}

/** A new chart over the first plottable columns of `table`. */
export function defaultChart(
  id: string,
  name: string,
  table: TableDoc,
  multiGroup: boolean,
): ChartDoc {
  // A count column is the same for every sample when all events are counted: prefer a statistic.
  const first =
    table.columns.find((c) => plottable(c) && c.stat !== 'count') ??
    table.columns.find((c) => plottable(c))
  return {
    id,
    name,
    tableId: table.id,
    columnIds: first ? [first.id] : [],
    kind: 'box',
    groupBy: multiGroup ? 'group' : 'none',
  }
}

/** Columns that hold numbers (not keyword/tag columns). */
export const plottable = (c: TableColumn): boolean => !isMetaColumn(c)

const unitOf = (c: TableColumn): ChartSeries['unit'] =>
  isPercent(c.stat) ? '%' : c.stat === 'count' ? 'events' : ''

/** Sample's value of a grouping key: `group`, `kw:<keyword>`, `tag:<tag>`; `none` = one group. */
export function keyValue(
  key: string,
  s: SampleDoc,
  groupName: (id: string) => string,
): string | undefined {
  if (key === 'none') return 'All samples'
  if (key === 'group') return groupName(s.groupId)
  if (key.startsWith('kw:')) return s.keywords[key.slice(3)]?.trim() || undefined
  if (key.startsWith('tag:')) return s.tags[key.slice(4)]?.trim() || undefined
  return undefined
}

/** File keywords worth grouping by, in this order, when the samples have them. */
const GROUP_BY_KEYWORDS = [
  '$DATE',
  '$CYT',
  '$OP',
  '$SRC',
  '$INST',
  '$PROJ',
  '$SMNO',
  '$COM',
  '$CELLS',
  '$WELLID',
  '$PLATENAME',
  '$PLATEID',
  'EXPERIMENT NAME',
  'TUBE NAME',
  'SAMPLE ID',
  'WELL ID',
  'PLATE NAME',
  'PLATE ID',
]
/** Instrument settings and per-file stamps written by acquisition software: not sample properties. */
const INSTRUMENT_KEYWORD =
  /GUID|EXPORT|LASER|DELAY|ASF$|SPILL|THRESHOLD|WINDOW EXT|AUTOBS|CREATOR|CYTNUM|COMPENSATION|^CST |CYTOMETER|^FSC |^SSC |^P\d+|DISPLAY/i

/**
 * The Group by list's keywords and the rest (under "All keywords…"): keywords of the samples' own
 * (no "$") that take 2 to 20 values and are not instrument settings, then the well-known file
 * keywords ($DATE, $CYT, $OP, $SRC, well and plate names). System keywords ($FIL, $BEGINDATA,
 * $P1B…) only in the full list.
 */
export function groupByKeywords(
  samples: Pick<SampleDoc, 'keywords'>[],
  keys: readonly string[],
): { short: string[]; more: string[] } {
  const distinct = (k: string) =>
    new Set(samples.map((s) => s.keywords[k]?.trim()).filter((v) => v)).size
  const own = keys.filter((k) => {
    if (k.startsWith('$') || INSTRUMENT_KEYWORD.test(k)) return false
    const n = distinct(k)
    return n >= 2 && n <= 20
  })
  const known = keys
    .filter((k) => !own.includes(k) && GROUP_BY_KEYWORDS.includes(k.toUpperCase()))
    .sort(
      (a, b) =>
        GROUP_BY_KEYWORDS.indexOf(a.toUpperCase()) - GROUP_BY_KEYWORDS.indexOf(b.toUpperCase()),
    )
  const short = [...own, ...known]
  return { short, more: keys.filter((k) => !short.includes(k)) }
}

export const keyTitle = (key: string): string =>
  key === 'none'
    ? 'No grouping (all samples)'
    : key === 'group'
      ? 'Group'
      : key.startsWith('kw:')
        ? `Keyword ${key.slice(3)}`
        : `Tag ${key.slice(4)}`

/** Name of a pairing key for messages: the keyword or tag name ("Donor"). */
export const pairName = (key: string): string =>
  key.startsWith('kw:') ? key.slice(3) : key.startsWith('tag:') ? key.slice(4) : key

/** A group of a chart: `key` survives renames (a group's id, or the keyword / tag value), `name` is shown. */
export interface GroupInfo {
  key: string
  name: string
}

/** The group of a sample under the chart's grouping; undefined when the key has no value. */
function groupOf(
  groupBy: string,
  s: SampleDoc,
  groupName: (id: string) => string,
): GroupInfo | undefined {
  if (groupBy === 'group') return { key: s.groupId, name: groupName(s.groupId) }
  const v = keyValue(groupBy, s, groupName)
  return v === undefined ? undefined : { key: v, name: v }
}

/** Samples without a value for the group-by keyword or tag (never a normalisation reference). */
export const NO_VALUE_KEY = '(none)'
const NONE: GroupInfo = { key: NO_VALUE_KEY, name: '(no value)' }

/** Groups of the chart in the default order: document order for `group`, natural text order otherwise. */
export function chartGroups(
  chart: Pick<ChartDoc, 'groupBy'>,
  rows: TableRow[],
  groupName: (id: string) => string,
): GroupInfo[] {
  const order: GroupInfo[] = []
  for (const r of rows) {
    const g = groupOf(chart.groupBy, r.sample, groupName) ?? NONE
    if (!order.some((o) => o.key === g.key)) order.push(g)
  }
  // numeric keys (donor 1, 2, 10) and plain text keep a natural order
  if (chart.groupBy !== 'group')
    order.sort((a, b) =>
      a.key === NONE.key
        ? 1
        : b.key === NONE.key
          ? -1
          : a.name.localeCompare(b.name, undefined, { numeric: true }),
    )
  return order
}

/** Keys of the groups in the default order. */
export const defaultGroupOrder = (
  chart: Pick<ChartDoc, 'groupBy'>,
  rows: TableRow[],
  groupName: (id: string) => string,
): string[] => chartGroups(chart, rows, groupName).map((g) => g.key)

/**
 * `keys` in the chart's manual order; groups it does not list go last, in their given order. The
 * manual order holds keys; names (older files) match too, through `nameOf`.
 */
export function chartGroupOrder(
  chart: Pick<ChartDoc, 'groupOrder'>,
  keys: string[],
  nameOf: (key: string) => string = (k) => k,
): string[] {
  const manual = chart.groupOrder
  if (!manual?.length) return keys
  const rank = (k: string) => {
    let i = manual.indexOf(k)
    if (i < 0) i = manual.indexOf(nameOf(k))
    return i < 0 ? manual.length : i
  }
  return keys
    .map((n, i) => ({ n, i }))
    .sort((a, b) => rank(a.n) - rank(b.n) || a.i - b.i)
    .map((x) => x.n)
}

/** The chart's groups in its order (manual order applied). */
export function orderedGroups(
  chart: Pick<ChartDoc, 'groupBy' | 'groupOrder'>,
  rows: TableRow[],
  groupName: (id: string) => string,
): GroupInfo[] {
  const base = chartGroups(chart, rows, groupName)
  const name = new Map(base.map((g) => [g.key, g.name]))
  return chartGroupOrder(
    chart,
    base.map((g) => g.key),
    (k) => name.get(k) ?? k,
  ).map((k) => ({ key: k, name: name.get(k) ?? k }))
}

/** Sample ids of every group key of the chart. */
export function groupMembers(
  chart: Pick<ChartDoc, 'groupBy'>,
  rows: TableRow[],
  groupName: (id: string) => string,
): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const r of rows) {
    const k = (groupOf(chart.groupBy, r.sample, groupName) ?? NONE).key
    const list = out[k] ?? []
    list.push(r.sample.id)
    out[k] = list
  }
  return out
}

type FollowFields = Pick<
  ChartDoc,
  'groupBy' | 'groupOrder' | 'groupSamples' | 'groupStyle' | 'control' | 'normalize' | 'pairsShown'
>

/**
 * Groups are keyed by value, so editing a keyword value (Stim -> Treated on the same samples) would
 * drop the value from the manual order. When a value of the order has vanished and a new one holds
 * its samples, the new value takes its place (also in colours, control, normalisation, shown
 * pairs). Returns the changes to make, or null. Without a sample record (older files) one vanished
 * and one new value are taken as the same group.
 */
export function followValues(
  chart: FollowFields,
  rows: TableRow[],
  groupName: (id: string) => string,
): Partial<ChartDoc> | null {
  if (chart.groupBy === 'group' || chart.groupBy === 'none' || !chart.groupOrder?.length)
    return null
  const now = groupMembers(chart, rows, groupName)
  const have = new Set(chart.groupOrder)
  const gone = chart.groupOrder.filter((k) => !(k in now) && k !== NONE.key)
  const fresh = Object.keys(now).filter((k) => !have.has(k) && k !== NONE.key)
  if (gone.length === 0 || fresh.length === 0) return null
  const map = new Map<string, string>()
  const taken = new Set<string>()
  for (const g of gone) {
    const was = new Set(chart.groupSamples?.[g])
    let best: string | undefined
    let score = 0
    if (was.size > 0) {
      for (const f of fresh) {
        if (taken.has(f)) continue
        const o = (now[f] ?? []).filter((id) => was.has(id)).length
        if (o > score) {
          score = o
          best = f
        }
      }
    } else if (gone.length === 1 && fresh.length === 1) best = fresh[0]
    if (best !== undefined) {
      map.set(g, best)
      taken.add(best)
    }
  }
  if (map.size === 0) return null
  const re = (k: string) => map.get(k) ?? k
  const out: Partial<ChartDoc> = {
    groupOrder: chart.groupOrder.map(re),
    groupSamples: Object.fromEntries(
      Object.entries(chart.groupSamples ?? {}).map(([k, v]) => [
        re(k),
        map.has(k) ? (now[re(k)] ?? v) : v,
      ]),
    ),
  }
  if (chart.groupStyle)
    out.groupStyle = Object.fromEntries(
      Object.entries(chart.groupStyle).map(([k, v]) => [re(k), v]),
    )
  if (chart.control !== undefined && map.has(chart.control)) out.control = re(chart.control)
  if (chart.normalize && map.has(chart.normalize.to))
    out.normalize = { ...chart.normalize, to: re(chart.normalize.to) }
  if (chart.pairsShown)
    out.pairsShown = chart.pairsShown.map((id) => {
      let r = id
      for (const [o, n] of map) {
        if (r.startsWith(`${o}|`)) r = `${n}${r.slice(o.length)}`
        if (r.endsWith(`|${o}`)) r = `${r.slice(0, r.length - o.length)}${n}`
      }
      return r
    })
  return out
}

/** Marker shapes in the order a new chart would use them (colour carries the group, shape is a second cue). */
export const MARKERS = ['circle', 'square', 'triangle', 'diamond'] as const

/** Colour of the group at position `index` of the default order. */
export const groupColor = (
  chart: Pick<ChartDoc, 'palette' | 'groupStyle'>,
  key: string,
  index: number,
) =>
  safeColor(
    chart.groupStyle?.[key]?.color ??
      (chart.palette?.length ? chart.palette[index % chart.palette.length] : undefined),
    categoricalColor(Math.max(0, index)),
  )

/** Axis title and the unit text of a column: "CD25+ (% of parent)", "Median FI of CD69 in CD4+". */
function axisTexts(
  c: TableColumn,
  gates: Record<string, GateDoc>,
  pl: ParamLabels,
): { label: string; unitText: string } {
  const title = columnTitle(c, gates, pl)
  if (c.stat === 'formula') return { label: title, unitText: title }
  const pop = populationText(c, gates)
  const stat = statLabel(c.stat)
  if (c.stat === 'count')
    return {
      label: c.label || (c.population === null ? 'Events' : `${pop} (events)`),
      unitText: 'events',
    }
  if (isPercent(c.stat) && c.param === null) {
    const text = c.stat === 'percent_ancestor' ? (title.split(' · ')[1] ?? stat) : stat
    return { label: c.label || `${pop} (${text})`, unitText: text }
  }
  const p = c.param ? (pl[c.param] ?? c.param) : ''
  const short = p.includes(' · ') ? (p.split(' · ').pop() as string) : p
  const what =
    c.stat === 'cv' || c.stat === 'rcv' ? `${stat} (%) of ${short}` : `${stat} FI of ${short}`
  return { label: c.label || `${what} in ${pop}`, unitText: what }
}

/**
 * The chart's numbers from the table's rows (no recomputation): one series per chosen column,
 * one group per distinct value of the grouping key, one point per sample that has a value; samples
 * without one are listed per series (`missing`).
 */
export function buildChartData(
  chart: ChartDoc,
  table: TableDoc,
  rows: TableRow[],
  gates: Record<string, GateDoc>,
  pl: ParamLabels,
  groupName: (id: string) => string,
): ChartData {
  const cols = chart.columnIds.flatMap((id) => {
    const i = table.columns.findIndex((c) => c.id === id)
    const c = table.columns[i]
    return c && plottable(c) ? [{ c, i }] : []
  })
  const base = chartGroups(chart, rows, groupName)
  const order = orderedGroups(chart, rows, groupName)
  const baseIndex = new Map(base.map((g, i) => [g.key, i]))
  const keyOf = (r: TableRow) => groupOf(chart.groupBy, r.sample, groupName)?.key ?? NONE.key
  const pairKey = (r: TableRow) => {
    const v = chart.pairBy ? keyValue(chart.pairBy, r.sample, groupName) : undefined
    return v === undefined || v === '' ? undefined : v
  }
  const levelOf = (r: TableRow) =>
    chart.factor2 ? keyValue(chart.factor2, r.sample, groupName) || undefined : undefined
  const norm = chart.normalize
  const series: ChartSeries[] = cols.map(({ c, i }) => {
    const missing: ChartSeries['missing'] = []
    const groups = order.map((g) => ({
      key: g.key,
      name: g.name,
      color: groupColor(chart, g.key, baseIndex.get(g.key) ?? 0),
      marker: chart.groupStyle?.[g.key]?.marker ?? 'circle',
      points: [] as ChartSeries['groups'][number]['points'],
    }))
    const at = new Map(groups.map((g) => [g.key, g]))
    for (const r of rows) {
      const v = r.cells[i]
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        missing.push({
          id: r.sample.id,
          label: r.sample.name,
          reason:
            r.missing?.find((m) => m.columnId === c.id)?.reason ?? r.absent?.[i] ?? 'no value',
        })
        continue
      }
      const pair = pairKey(r)
      const level = levelOf(r)
      at.get(keyOf(r))?.points.push({
        id: r.sample.id,
        label: r.sample.name,
        value: v,
        ...(pair !== undefined ? { pair } : {}),
        ...(level !== undefined ? { level } : {}),
      })
    }
    const t = axisTexts(c, gates, pl)
    const gone = isMissingColumn(c, gates)
    const out: ChartSeries = {
      id: c.id,
      title: gone ? `${c.label || 'Column'} (missing)` : columnTitle(c, gates, pl),
      label: t.label,
      unitText: t.unitText,
      unit: unitOf(c),
      groups,
      missing,
    }
    return norm ? normalizeSeries(out, norm) : out
  })
  return { series }
}

/** Divides (fold) or reduces (difference) every value by the mean of the reference group's. */
export function normalizeSeries(
  s: ChartSeries,
  n: { to: string; mode: 'fold' | 'diff' },
): ChartSeries {
  const ref = s.groups.find((g) => g.key === n.to)
  if (!ref || ref.points.length === 0) return s
  const m = mean(ref.points.map((p) => p.value))
  const fold = n.mode === 'fold'
  if (fold && m === 0) return s
  const missing = [...(s.missing ?? [])]
  return {
    ...s,
    label: fold ? `${s.label}, fold of ${ref.name}` : `${s.label}, difference from ${ref.name}`,
    unit: fold ? '' : s.unit,
    normalized: fold
      ? `fold of ${ref.name} mean (${g6(m)})`
      : `difference from ${ref.name} mean (${g6(m)})`,
    groups: s.groups.map((g) => ({
      ...g,
      points: g.points.map((p) => ({ ...p, value: fold ? p.value / m : p.value - m })),
    })),
    missing,
  }
}

const num = (v: number): string => (Number.isFinite(v) ? String(Number(v.toPrecision(6))) : '')
const clean = (s: string) => s.replace(/[\t\r\n]+/g, ' ')

/** Long table (TSV): sample, group, series, value. */
export function dataTsv(data: ChartData): string {
  const out = ['sample\tgroup\tseries\tvalue']
  for (const s of data.series)
    for (const g of s.groups)
      for (const p of g.points)
        out.push([clean(p.label), clean(g.name), clean(seriesLabel(s)), num(p.value)].join('\t'))
  return `${out.join('\n')}\n`
}

/** Per group: n, mean, SD, SEM, median, quartiles, whiskers, for the text alternative and export. */
export function summaryRows(data: ChartData): {
  series: string
  group: string
  n: number
  mean: number
  sd: number
  sem: number
  median: number
  q1: number
  q3: number
  /** Shapiro-Wilk p of the group (NaN when n < 3 or all values are equal). */
  shapiro: number
}[] {
  return data.series.flatMap((s) =>
    s.groups.map((g) => {
      const m = summarize(g.points.map((p) => p.value))
      return {
        series: seriesLabel(s),
        group: g.name,
        n: m.n,
        mean: m.mean,
        sd: m.sd,
        sem: m.sem,
        median: m.median,
        q1: m.q1,
        q3: m.q3,
        shapiro: shapiroWilk(g.points.map((p) => p.value)).p,
      }
    }),
  )
}

export interface StatsTableRow {
  series: string
  comparison: string
  nA: number
  nB: number | ''
  test: string
  statistic: string
  df: string
  p: string
  adjusted: string
  /** Difference A - B, its 95 % CI and the effect size, as shown. */
  diff: string
  ci: string
  effect: string
  note: string
  tip: string
  /** Full-precision values for the copied table. */
  raw: {
    statistic: number
    p: number
    adj: number
    adjustment: string
    diff: number | undefined
    ci: [number, number] | undefined
    ciName: string
    effect: number | undefined
    effectName: string
  }
}

const EFFECT_SYMBOL: Record<string, string> = {
  'Hedges g': 'g',
  'rank-biserial r': 'r',
  'eta-squared': '\u03b7\u00b2',
  'epsilon-squared': '\u03b5\u00b2',
  'partial eta-squared': '\u03b7p\u00b2',
  "Kendall's W": 'W',
}
const f4 = (v: number): string => (Number.isFinite(v) ? String(Number(v.toPrecision(4))) : '')

/** Test name as shown: the pairwise tests say they are two-sided ("Welch t-test (two-sided)"). */
function testLabel(r: ComparisonRow): string {
  const sided = /^(Welch|Paired|Mann|Wilcoxon)/.test(r.test)
  const text = sided
    ? r.method === 'exact'
      ? `${r.test} (exact), two-sided`
      : `${r.test} (two-sided)`
    : r.test === 'Tukey HSD'
      ? 'Tukey HSD (statistic q, studentized range)'
      : r.test + (r.method === 'exact' ? ' (exact)' : '')
  return r.means ? `${text}, on means` : text
}

/** Remark of a row for the copied table: its own note, the Greenhouse-Geisser correction. */
function rowNote(r: ComparisonRow): string {
  const gg =
    r.epsilon !== undefined && r.omnibus && r.nA > 0 && r.test.includes('Greenhouse')
      ? `Greenhouse-Geisser epsilon = ${g6(r.epsilon)}; uncorrected p = ${g6(r.pUncorrected ?? Number.NaN)}; df corrected`
      : ''
  return [r.note ?? '', gg].filter(Boolean).join('; ')
}

/** What the statistics said besides the table rows: remarks, errors, samples left out. */
export interface StatsReport {
  rows: StatsTableRow[]
  /** Remarks (degenerate groups, replicates averaged, ...), one per line, with the series when several. */
  notes: string[]
  /** Paired design errors (no paired test was run). */
  errors: string[]
  dropped: { series: string; group: string; label: string; reason: string }[]
}

/** Every comparison of every series, as text for the table under the chart and its copy. */
export function statsReport(chart: ChartDoc, data: ChartData): StatsReport {
  const many = data.series.length > 1
  const rep: StatsReport = { rows: [], notes: [], errors: [], dropped: [] }
  for (const s of data.series) {
    const an = seriesAnalysis(chart, s)
    const tag = many ? `${seriesLabel(s)}: ` : ''
    if (an.error) rep.errors.push(`${tag}${an.error}`)
    for (const n of an.notes) rep.notes.push(`${tag}${n}`)
    for (const d of an.dropped) rep.dropped.push({ series: seriesLabel(s), ...d })
    for (const r of an.rows)
      rep.rows.push({
        series: seriesLabel(s),
        comparison: r.omnibus
          ? r.nameA === 'all groups'
            ? 'All groups'
            : r.nameA === 'all conditions'
              ? 'All conditions'
              : r.nameA
          : `${r.nameA} vs ${r.nameB}`,
        nA: r.nA,
        nB: r.omnibus ? '' : r.nB,
        test: testLabel(r),
        statistic: num(r.statistic),
        df: r.df,
        p: formatP(r.p),
        adjusted: r.omnibus ? '' : formatP(r.adj),
        diff: r.diff === undefined ? '' : f4(r.diff),
        ci: r.ci ? `${f4(r.ci[0])} to ${f4(r.ci[1])}` : '',
        effect:
          r.effect === undefined || !Number.isFinite(r.effect)
            ? ''
            : `${EFFECT_SYMBOL[r.effectName ?? ''] ?? ''} = ${f4(r.effect)}`,
        note: rowNote(r),
        tip: rowTip(r),
        raw: {
          statistic: r.statistic,
          p: r.p,
          adj: r.omnibus ? Number.NaN : r.adj,
          adjustment: r.omnibus ? '' : r.adjustment || (Number.isFinite(r.adj) ? 'none' : ''),
          diff: r.diff,
          ci: r.ci,
          ciName: r.ciName ?? '',
          effect: r.effect,
          effectName: r.effectName ?? '',
        },
      })
  }
  if (chart.stats && (chart.test ?? 'parametric') === 'parametric') {
    for (const s of data.series) {
      const low = s.groups
        .filter((g) => shapiroWilk(g.points.map((p) => p.value)).p < 0.05)
        .map((g) => g.name)
      if (low.length > 0)
        rep.notes.push(
          `${many ? `${seriesLabel(s)}: ` : ''}Shapiro-Wilk p < 0.05 in ${low.slice(0, 4).join(', ')}${low.length > 4 ? ` and ${low.length - 4} more` : ''}: the values may not be normal; consider the rank tests (Mann-Whitney / Kruskal-Wallis, Wilcoxon / Friedman)`,
        )
    }
  }
  rep.notes = [...new Set(rep.notes)]
  return rep
}

/** The rows alone (see `statsReport`). */
export const statsTable = (chart: ChartDoc, data: ChartData): StatsTableRow[] =>
  statsReport(chart, data).rows

/**
 * The statistics table as TSV, at full precision (6 significant digits, as %.6g): statistic, df,
 * p, adjusted p (always given), the difference A - B with its 95 % CI and an effect size.
 */
export const statsTsv = (rows: StatsTableRow[]): string =>
  `${[
    'series\tcomparison\tn_a\tn_b\ttest\tstatistic\tdf\tp\tadjusted_p\tadjustment\tdifference\tci95_low\tci95_high\tci_method\teffect_size\teffect_name\tnote',
    ...rows.map((r) =>
      [
        clean(r.series),
        clean(r.comparison),
        r.nA,
        r.nB,
        clean(r.test),
        g6(r.raw.statistic),
        clean(r.df.replace(', ', '/')),
        g6(r.raw.p),
        g6(r.raw.adj),
        r.raw.adjustment,
        r.raw.diff === undefined ? '' : g6(r.raw.diff),
        r.raw.ci ? g6(r.raw.ci[0]) : '',
        r.raw.ci ? g6(r.raw.ci[1]) : '',
        r.raw.ci ? (r.raw.ciName === 't' ? 't' : r.raw.ciName) : '',
        r.raw.effect === undefined ? '' : g6(r.raw.effect),
        r.raw.effectName,
        clean(r.note),
      ].join('\t'),
    ),
  ].join('\n')}\n`
