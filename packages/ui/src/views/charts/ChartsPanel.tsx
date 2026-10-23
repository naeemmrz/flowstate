import {
  type ChartDoc,
  type GateDoc,
  type SampleDoc,
  type TableDoc,
  useWorkspace,
} from '@flowstate/state'
import { useAtom } from 'jotai'
import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  Copy,
  Download,
  FileImage,
  HelpCircle,
  Plus,
  Trash2,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { copyImageOrSave, copyTextOrSave } from '../../design-system/clipboard'
import { EmptyState } from '../../design-system/components'
import { chartGrid, chartSummary, renderChartSvg } from '../../export/charts'
import { downloadBlob } from '../../export/download'
import { embedSvgFonts } from '../../export/fonts'
import { pagesToPdf } from '../../export/pdf'
import { domRaster } from '../../export/raster'
import { safeFileName } from '../../project'
import { columnTitle, type ParamLabels, rankKeywords, type TableRow } from '../tables/compute'
import { selectedChartAtom } from '../tables/state'
import {
  buildChartData,
  chartGroupOrder,
  chartsOf,
  dataTsv,
  defaultGroupOrder,
  keyTitle,
  plottable,
  statsTable,
  statsTsv,
  summaryRows,
} from './data'
import { ADJUST_NAME } from './stats'
import './charts.css'

export const CHART_HELP =
  'Box: line = median, box = quartiles (Q1 to Q3), whiskers reach the most extreme value within 1.5 x IQR of the box, open circles are outliers. ' +
  'Bar: mean with SD or SEM (n - 1). Strip: every sample, line = mean. Violin: Gaussian kernel density (Silverman bandwidth), line = median. ' +
  'Tests (two-sided): Welch t-test and Mann-Whitney U for two groups (U is exact for up to 20 per group without ties, else a normal approximation with tie correction); ' +
  'one-way ANOVA or Kruskal-Wallis for more groups, then pairwise Welch or Mann-Whitney tests with Benjamini-Hochberg or Holm adjustment; ' +
  'paired t-test or Wilcoxon signed-rank (exact up to n = 25) when samples are paired by a keyword. ' +
  'Brackets: ns p >= 0.05, * < 0.05, ** < 0.01, *** < 0.001, **** < 0.0001 (hover for the p value).'

const fmt = (v: number): string => (Number.isFinite(v) ? String(Number(v.toPrecision(4))) : '—')
const KINDS: [ChartDoc['kind'], string][] = [
  ['box', 'Box plot'],
  ['bar', 'Bar (mean ± error)'],
  ['strip', 'Strip (every sample)'],
  ['violin', 'Violin'],
]

export interface ChartsPanelProps {
  table: TableDoc
  samples: SampleDoc[]
  rows: TableRow[]
  gates: Record<string, GateDoc>
  pl: ParamLabels
  groupName: (id: string) => string
  multiGroup: boolean
  /** Computing: some sample statistics are not in yet. */
  busy: boolean
  onNew: () => void
}

/** Width of the element, tracked with a ResizeObserver (a sensible default before the first layout). */
function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [w, setW] = useState(720)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const set = () => setW(Math.max(280, Math.min(1400, Math.floor(el.clientWidth))))
    set()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(set)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return w
}

/** Logical size of the chart for `n` series in a container `width` wide. */
function chartSize(n: number, width: number): { width: number; height: number } {
  const { cols, rows } = chartGrid(n, width)
  const per = Math.max(260, Math.min(380, (width / cols) * 0.78))
  return { width, height: Math.round(rows * per) }
}

function NameField({ chart }: { chart: ChartDoc }) {
  const dispatch = useWorkspace((s) => s.dispatch)
  const [draft, setDraft] = useState(chart.name)
  useEffect(() => setDraft(chart.name), [chart.name])
  const commit = () => {
    const v = draft.trim()
    if (!v) setDraft(chart.name)
    else if (v !== chart.name) dispatch({ type: 'updateChart', chart: { ...chart, name: v } })
  }
  return (
    <input
      className="fsx-input"
      aria-label="Chart name"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
        if (e.key === 'Escape') setDraft(chart.name)
      }}
    />
  )
}

export function ChartsPanel(p: ChartsPanelProps) {
  const { table, rows } = p
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const [selected, setSelected] = useAtom(selectedChartAtom)
  const charts = chartsOf(doc, table.id)
  const chart = charts.find((c) => c.id === selected) ?? charts[0]
  const figRef = useRef<HTMLDivElement>(null)
  const width = useWidth(figRef)
  const [note, setNote] = useState('')

  const keywords = useMemo(() => rankKeywords(p.samples), [p.samples])
  const tags = useMemo(
    () => [...new Set(p.samples.flatMap((s) => Object.keys(s.tags)))].sort(),
    [p.samples],
  )
  const keyOptions: [string, string][] = [
    ['none', keyTitle('none')],
    ...(p.multiGroup ? ([['group', keyTitle('group')]] as [string, string][]) : []),
    ...[...keywords.common, ...keywords.other.slice(0, 40)].map((k): [string, string] => [
      `kw:${k}`,
      keyTitle(`kw:${k}`),
    ]),
    ...tags.map((t): [string, string] => [`tag:${t}`, keyTitle(`tag:${t}`)]),
  ]
  const data = useMemo(
    () => (chart ? buildChartData(chart, table, rows, p.gates, p.pl, p.groupName) : null),
    [chart, table, rows, p.gates, p.pl, p.groupName],
  )
  const groupNames = useMemo(
    () =>
      chart
        ? chartGroupOrder(chart, defaultGroupOrder(chart, rows, p.groupName))
        : ([] as string[]),
    [chart, rows, p.groupName],
  )
  const size = useMemo(() => chartSize(data?.series.length ?? 1, width), [data, width])
  const svg = useMemo(
    () =>
      chart && data ? renderChartSvg(chart, data, size, { ink: 'currentColor', paper: null }) : '',
    [chart, data, size],
  )
  const stats = useMemo(() => (chart && data ? statsTable(chart, data) : []), [chart, data])
  const summary = useMemo(() => (data ? summaryRows(data) : []), [data])

  const patch = (changes: { [K in keyof ChartDoc]?: ChartDoc[K] | undefined }) => {
    if (!chart) return
    const next = { ...chart, ...changes } as ChartDoc
    for (const k of Object.keys(changes) as (keyof ChartDoc)[])
      if (next[k] === undefined) delete (next as unknown as Record<string, unknown>)[k]
    dispatch({ type: 'updateChart', chart: next })
  }

  const moveGroup = (i: number, d: number) => {
    const next = [...groupNames]
    const [g] = next.splice(i, 1)
    if (g === undefined) return
    next.splice(i + d, 0, g)
    patch({ groupOrder: next })
  }

  if (!chart || !data) {
    return (
      <div className="fsx-chart-pane">
        <EmptyState
          icon={BarChart3}
          title="No charts for this table yet"
          hint="A chart compares populations between groups of samples: a box, bar, strip or violin per group, with optional statistics (Welch / Mann-Whitney, ANOVA / Kruskal-Wallis, paired tests)."
          action={{ label: 'New chart', onClick: p.onNew, icon: Plus, testId: 'chart-new' }}
        />
      </div>
    )
  }

  const columns = table.columns.filter(plottable)
  const nGroups = data.series[0]?.groups.length ?? 0
  const statsOn = !!chart.stats
  const base = safeFileName(chart.name || 'chart')

  const fileSvg = async (): Promise<string> => {
    const raw = renderChartSvg(chart, data, size)
    try {
      return await embedSvgFonts(raw)
    } catch {
      return raw
    }
  }
  const run = async (what: string, f: () => Promise<void>) => {
    try {
      await f()
      setNote(what)
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e))
    }
  }
  const copyPng = () =>
    run('Copied the chart as PNG', async () => {
      const blob = await domRaster.svgToPng(await fileSvg(), size.width, size.height, 3)
      await copyImageOrSave(blob, { fileName: `${base}.png` })
    })
  const saveSvg = () =>
    run('Saved the chart as SVG', async () =>
      downloadBlob(`${base}.svg`, new Blob([await fileSvg()], { type: 'image/svg+xml' })),
    )
  const savePdf = () =>
    run('Saved the chart as PDF', async () => {
      const blob = await pagesToPdf([{ svg: await fileSvg(), ...size }], undefined, {
        title: chart.name,
      })
      downloadBlob(`${base}.pdf`, blob)
    })
  const copyData = () =>
    run('Copied the data', async () => {
      await copyTextOrSave(dataTsv(data), { fileName: `${base}_data.tsv` })
    })
  const copyStats = () =>
    run('Copied the statistics table', async () => {
      await copyTextOrSave(statsTsv(stats), { fileName: `${base}_stats.tsv` })
    })

  return (
    <div className="fsx-chart-pane" data-testid="charts-pane">
      <div className="fsx-toolbar" role="toolbar" aria-label="Charts of this table">
        <div role="listbox" aria-label="Charts" className="fsx-chart-chips">
          {charts.map((c) => (
            <button
              key={c.id}
              type="button"
              role="option"
              className="fsx-btn"
              aria-selected={c.id === chart.id}
              onClick={() => setSelected(c.id)}
            >
              {c.name}
            </button>
          ))}
        </div>
        <button type="button" className="fsx-btn" onClick={p.onNew} data-testid="chart-new">
          <Plus size={14} /> New chart
        </button>
        <span className="fsx-spacer" />
        <NameField chart={chart} />
        <button
          type="button"
          className="fsx-btn fsx-btn-danger"
          onClick={() => {
            dispatch({ type: 'removeChart', id: chart.id })
            setSelected(null)
          }}
        >
          <Trash2 size={14} /> Delete chart
        </button>
      </div>

      <div className="fsx-toolbar" role="toolbar" aria-label="Chart settings">
        <details className="fsx-chart-cols">
          <summary className="fsx-btn" title="Statistics (table columns) to chart, one panel each">
            Columns ({chart.columnIds.filter((id) => columns.some((c) => c.id === id)).length})
          </summary>
          <fieldset className="fsx-chart-colpop" aria-label="Columns to chart">
            {columns.length === 0 && (
              <span className="fsx-muted">This table has no columns yet</span>
            )}
            {columns.map((c) => {
              const on = chart.columnIds.includes(c.id)
              return (
                <label key={c.id} className="fsx-tcheck">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() =>
                      patch({
                        columnIds: on
                          ? chart.columnIds.filter((x) => x !== c.id)
                          : [...chart.columnIds, c.id],
                      })
                    }
                  />
                  {columnTitle(c, p.gates, p.pl)}
                </label>
              )
            })}
          </fieldset>
        </details>
        <label className="fsx-muted" htmlFor="chart-groupby">
          Group by
        </label>
        <select
          id="chart-groupby"
          className="fsx-select"
          value={chart.groupBy}
          onChange={(e) => patch({ groupBy: e.target.value })}
        >
          {!keyOptions.some(([k]) => k === chart.groupBy) && (
            <option value={chart.groupBy}>{keyTitle(chart.groupBy)}</option>
          )}
          {keyOptions.map(([k, t]) => (
            <option key={k} value={k}>
              {t}
            </option>
          ))}
        </select>
        {groupNames.length > 1 && (
          <details className="fsx-chart-cols">
            <summary className="fsx-btn" title="Order of the groups along the x axis">
              Group order
            </summary>
            <fieldset
              className="fsx-chart-colpop"
              aria-label="Group order"
              data-testid="group-order"
            >
              {groupNames.map((g, i) => (
                <div key={g} className="fsx-chart-orow">
                  <span className="fsx-chart-oname" title={g}>
                    {g}
                  </span>
                  <button
                    type="button"
                    className="fsx-btn fsx-btn-ghost"
                    aria-label={`Move ${g} up`}
                    disabled={i === 0}
                    onClick={() => moveGroup(i, -1)}
                  >
                    <ArrowUp size={13} />
                  </button>
                  <button
                    type="button"
                    className="fsx-btn fsx-btn-ghost"
                    aria-label={`Move ${g} down`}
                    disabled={i === groupNames.length - 1}
                    onClick={() => moveGroup(i, 1)}
                  >
                    <ArrowDown size={13} />
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="fsx-btn"
                disabled={!chart.groupOrder}
                onClick={() => patch({ groupOrder: undefined })}
              >
                Alphabetical
              </button>
            </fieldset>
          </details>
        )}
        <select
          className="fsx-select"
          aria-label="Chart type"
          value={chart.kind}
          onChange={(e) => patch({ kind: e.target.value as ChartDoc['kind'] })}
        >
          {KINDS.map(([k, t]) => (
            <option key={k} value={k}>
              {t}
            </option>
          ))}
        </select>
        {chart.kind === 'bar' && (
          <select
            className="fsx-select"
            aria-label="Error bars"
            value={chart.error ?? 'sd'}
            onChange={(e) => patch({ error: e.target.value as 'sd' | 'sem' })}
          >
            <option value="sd">± SD</option>
            <option value="sem">± SEM</option>
          </select>
        )}
        {chart.kind !== 'strip' && (
          <label className="fsx-tcheck">
            <input
              type="checkbox"
              checked={chart.points !== false}
              onChange={(e) => patch({ points: e.target.checked })}
            />
            Show samples
          </label>
        )}
        <label
          className="fsx-tcheck"
          title="Log10 axis; values at or below 0 are drawn as hollow markers at the axis floor (tests still use them)"
        >
          <input
            type="checkbox"
            checked={!!chart.log}
            onChange={(e) => patch({ log: e.target.checked })}
          />
          Log scale
        </label>
      </div>

      <div className="fsx-toolbar" role="toolbar" aria-label="Statistics and export">
        <label className="fsx-tcheck">
          <input
            type="checkbox"
            checked={statsOn}
            onChange={(e) => patch({ stats: e.target.checked })}
          />
          Statistics
        </label>
        {statsOn && (
          <>
            <select
              className="fsx-select"
              aria-label="Test"
              value={chart.test ?? 'parametric'}
              onChange={(e) => patch({ test: e.target.value as 'parametric' | 'nonparametric' })}
            >
              <option value="parametric">Welch t / ANOVA</option>
              <option value="nonparametric">Mann-Whitney / Kruskal-Wallis</option>
            </select>
            <select
              className="fsx-select"
              aria-label="Multiple comparisons"
              title="Adjustment of the pairwise p values when there are more than two groups"
              value={chart.adjust ?? 'bh'}
              onChange={(e) => patch({ adjust: e.target.value as 'bh' | 'holm' })}
            >
              <option value="bh">Adjust: Benjamini-Hochberg</option>
              <option value="holm">Adjust: Holm</option>
            </select>
            <select
              className="fsx-select"
              aria-label="Pair samples by"
              title="Paired tests: samples with the same value of this keyword are matched across groups (e.g. donor)"
              value={chart.pairBy ?? ''}
              onChange={(e) => patch({ pairBy: e.target.value || undefined })}
            >
              <option value="">Unpaired</option>
              {keyOptions
                .filter(([k]) => k !== 'none' && k !== 'group' && k !== chart.groupBy)
                .map(([k, t]) => (
                  <option key={k} value={k}>
                    Paired by {t.toLowerCase()}
                  </option>
                ))}
            </select>
          </>
        )}
        <button
          type="button"
          className="fsx-btn fsx-btn-ghost"
          aria-label="About the chart and its statistics"
          title={CHART_HELP}
        >
          <HelpCircle size={14} />
        </button>
        <span className="fsx-spacer" />
        <button type="button" className="fsx-btn" onClick={() => void copyPng()}>
          <FileImage size={14} /> Copy as PNG
        </button>
        <button type="button" className="fsx-btn" onClick={() => void saveSvg()}>
          <Download size={14} /> Save SVG
        </button>
        <button type="button" className="fsx-btn" onClick={() => void savePdf()}>
          <Download size={14} /> Save PDF
        </button>
        <button type="button" className="fsx-btn" onClick={() => void copyData()}>
          <Copy size={14} /> Copy data
        </button>
        {statsOn && (
          <button type="button" className="fsx-btn" onClick={() => void copyStats()}>
            <Copy size={14} /> Copy stats table
          </button>
        )}
      </div>

      <div className="fsx-scroll fsx-chart-scroll">
        {p.busy && (
          <p className="fsx-muted fsx-chart-note" role="status">
            Computing statistics…
          </p>
        )}
        {note && (
          <p className="fsx-muted fsx-chart-note" role="status" data-testid="chart-note">
            {note}
          </p>
        )}
        {data.series.length === 0 ? (
          <EmptyState
            title="Pick a column to chart"
            hint="Open Columns above and tick the statistics to plot, or add columns in the table."
            style={{ height: 200 }}
          />
        ) : (
          <figure
            ref={figRef}
            className="fsx-chart-fig"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: the chart is reachable by keyboard; its text alternative is the summary table below
            tabIndex={0}
            aria-label={`Chart ${chart.name}: ${chartSummary(data)}`}
            data-testid="chart-figure"
            // biome-ignore lint/security/noDangerouslySetInnerHtml: SVG built by renderChartSvg from escaped text
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        )}
        {statsOn && nGroups < 2 && (
          <p className="fsx-muted fsx-chart-note">
            Statistics compare groups: group the chart by a keyword or group.
          </p>
        )}
        {statsOn && stats.length > 0 && (
          <section aria-label="Statistics table">
            <h3 className="fsx-h">Statistics</h3>
            <table className="fsx-tbl-grid fsx-chart-table" data-testid="chart-stats">
              <thead>
                <tr>
                  <th>Series</th>
                  <th>Comparison</th>
                  <th>n (first)</th>
                  <th>n (second)</th>
                  <th>Test</th>
                  <th>Statistic</th>
                  <th>p</th>
                  <th
                    title={`Pairwise tests of more than two groups: ${ADJUST_NAME[chart.adjust ?? 'bh']}`}
                  >
                    Adjusted p
                  </th>
                </tr>
              </thead>
              <tbody>
                {stats.map((r) => (
                  <tr key={`${r.series}-${r.comparison}-${r.test}`} title={r.tip}>
                    <td>{r.series}</td>
                    <td>{r.comparison}</td>
                    <td>{r.nA}</td>
                    <td>{r.nB}</td>
                    <td>{r.test}</td>
                    <td>{r.statistic}</td>
                    <td>{r.p}</td>
                    <td>{r.adjusted}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
        {summary.length > 0 && (
          <section aria-label="Chart summary">
            <h3 className="fsx-h">Summary</h3>
            <table className="fsx-tbl-grid fsx-chart-table" data-testid="chart-summary">
              <thead>
                <tr>
                  <th>Series</th>
                  <th>Group</th>
                  <th>n</th>
                  <th>Mean</th>
                  <th>SD</th>
                  <th>SEM</th>
                  <th>Median</th>
                  <th>Q1</th>
                  <th>Q3</th>
                </tr>
              </thead>
              <tbody>
                {summary.map((r) => (
                  <tr key={`${r.series}-${r.group}`}>
                    <td>{r.series}</td>
                    <td>{r.group}</td>
                    <td>{r.n}</td>
                    <td>{fmt(r.mean)}</td>
                    <td>{fmt(r.sd)}</td>
                    <td>{fmt(r.sem)}</td>
                    <td>{fmt(r.median)}</td>
                    <td>{fmt(r.q1)}</td>
                    <td>{fmt(r.q3)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
      </div>
    </div>
  )
}
