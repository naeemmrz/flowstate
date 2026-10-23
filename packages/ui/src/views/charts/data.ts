import type { ChartDoc, GateDoc, SampleDoc, TableColumn, TableDoc } from '@flowstate/state'
import {
  type ChartData,
  type ChartSeries,
  rowTip,
  seriesComparisons,
  seriesLabel,
} from '../../export/charts'
import { categoricalColor } from '../analysis/lib'
import {
  columnTitle,
  isMetaColumn,
  isMissingColumn,
  isPercent,
  type ParamLabels,
  type TableRow,
} from '../tables/compute'
import { formatP, summarize } from './stats'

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
  const first = table.columns.find((c) => plottable(c))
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

export const keyTitle = (key: string): string =>
  key === 'none'
    ? 'No grouping (all samples)'
    : key === 'group'
      ? 'Group'
      : key.startsWith('kw:')
        ? `Keyword ${key.slice(3)}`
        : `Tag ${key.slice(4)}`

/** Groups of the chart in the default order: document order for `group`, natural text order otherwise. */
export function defaultGroupOrder(
  chart: Pick<ChartDoc, 'groupBy'>,
  rows: TableRow[],
  groupName: (id: string) => string,
): string[] {
  const order: string[] = []
  for (const r of rows) {
    const k = keyValue(chart.groupBy, r.sample, groupName) ?? '(none)'
    if (!order.includes(k)) order.push(k)
  }
  // numeric keys (donor 1, 2, 10) and plain text keep a natural order
  if (chart.groupBy !== 'group')
    order.sort((a, b) =>
      a === '(none)' ? 1 : b === '(none)' ? -1 : a.localeCompare(b, undefined, { numeric: true }),
    )
  return order
}

/** `names` in the chart's manual order; groups it does not list go last, in their given order. */
export function chartGroupOrder(chart: Pick<ChartDoc, 'groupOrder'>, names: string[]): string[] {
  const manual = chart.groupOrder
  if (!manual?.length) return names
  const rank = (n: string) => {
    const i = manual.indexOf(n)
    return i < 0 ? manual.length : i
  }
  return names
    .map((n, i) => ({ n, i }))
    .sort((a, b) => rank(a.n) - rank(b.n) || a.i - b.i)
    .map((x) => x.n)
}

/**
 * The chart's numbers from the table's rows (no recomputation): one series per chosen column,
 * one group per distinct value of the grouping key, one point per sample.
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
  const keyOf = (r: TableRow) => keyValue(chart.groupBy, r.sample, groupName) ?? '(none)'
  const base = defaultGroupOrder(chart, rows, groupName)
  const order = chartGroupOrder(chart, base)
  const pairKey = (r: TableRow) =>
    chart.pairBy ? keyValue(chart.pairBy, r.sample, groupName) : undefined
  const series: ChartSeries[] = cols.map(({ c, i }) => ({
    id: c.id,
    title: isMissingColumn(c, gates)
      ? `${c.label || 'Column'} (missing)`
      : columnTitle(c, gates, pl),
    unit: unitOf(c),
    groups: order.map((name) => ({
      name,
      color: categoricalColor(Math.max(0, base.indexOf(name))),
      points: rows.flatMap((r) => {
        const v = r.cells[i]
        if (keyOf(r) !== name || typeof v !== 'number' || !Number.isFinite(v)) return []
        const pair = pairKey(r)
        return [
          {
            id: r.sample.id,
            label: r.sample.name,
            value: v,
            ...(pair !== undefined ? { pair } : {}),
          },
        ]
      }),
    })),
  }))
  return { series }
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
  p: string
  adjusted: string
  tip: string
}

/** Every comparison of every series, as text for the table under the chart and its copy. */
export function statsTable(chart: ChartDoc, data: ChartData): StatsTableRow[] {
  return data.series.flatMap((s) =>
    seriesComparisons(chart, s).map((r) => ({
      series: seriesLabel(s),
      comparison: r.omnibus ? 'All groups' : `${r.nameA} vs ${r.nameB}`,
      nA: r.nA,
      nB: r.omnibus ? '' : r.nB,
      test: r.test + (r.method === 'exact' ? ' (exact)' : ''),
      statistic: num(r.statistic),
      p: formatP(r.p),
      adjusted: r.omnibus || r.adj === r.p ? '' : formatP(r.adj),
      tip: rowTip(r),
    })),
  )
}

export const statsTsv = (rows: StatsTableRow[]): string =>
  `${[
    'series\tcomparison\tn_a\tn_b\ttest\tstatistic\tp\tadjusted_p',
    ...rows.map((r) =>
      [clean(r.series), clean(r.comparison), r.nA, r.nB, r.test, r.statistic, r.p, r.adjusted].join(
        '\t',
      ),
    ),
  ].join('\n')}\n`
