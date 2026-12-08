import {
  type ChartDoc,
  type GateDoc,
  type SampleDoc,
  type TableDoc,
  useWorkspace,
} from '@flowstate/state'
import { useAtom } from 'jotai'
import { BarChart3, FileImage, HelpCircle, Plus, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { copyImageOrSave, copyTextOrSave } from '../../design-system/clipboard'
import { EmptyState } from '../../design-system/components'
import { axisTitle, chartSummary, figureOf, renderChartSvg } from '../../export/charts'
import { downloadBlob } from '../../export/download'
import { embedSvgFonts } from '../../export/fonts'
import { pagesToPdf } from '../../export/pdf'
import { withPngDpi } from '../../export/png'
import { domRaster } from '../../export/raster'
import { safeFileName } from '../../project'
import { type ParamLabels, rankKeywords, type TableRow } from '../tables/compute'
import { selectedChartAtom } from '../tables/state'
import { ChartSettings, type Patch } from './ChartSettings'
import { ADJUST_NAME } from './compare'
import {
  buildChartData,
  chartsOf,
  dataTsv,
  followValues,
  groupByKeywords,
  groupMembers,
  keyTitle,
  orderedGroups,
  plottable,
  statsReport,
  statsTsv,
  summaryRows,
} from './data'
import { formatP } from './stats'
import './charts.css'

import { CHART_HELP } from './help'

export { CHART_HELP }

const fmt = (v: number): string => (Number.isFinite(v) ? String(Number(v.toPrecision(4))) : '—')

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
      title={draft}
      // as wide as the name (16 to 40 characters), so "Lines by well" is not cut to "ines by well"
      style={{ width: `${Math.min(40, Math.max(16, draft.length + 2))}ch`, maxWidth: '100%' }}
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

/** The y axis title, edited next to the figure it labels. */
function YLabel(p: { chart: ChartDoc; patch: Patch; placeholder: string }) {
  const stored = p.chart.yLabel ?? ''
  const [draft, setDraft] = useState(stored)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const patchRef = useRef(p.patch)
  patchRef.current = p.patch
  const storedRef = useRef(stored)
  storedRef.current = stored
  const commit = (text: string) => {
    clearTimeout(timer.current)
    const v = text.trim()
    if (v !== storedRef.current) patchRef.current({ yLabel: v || undefined })
  }
  // changed elsewhere (undo, another chart): show it
  // biome-ignore lint/correctness/useExhaustiveDependencies: reacts to the stored label only
  useEffect(() => {
    setDraft((d) => (d.trim() === stored ? d : stored))
  }, [stored])
  // biome-ignore lint/correctness/useExhaustiveDependencies: unmount only
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <label className="fsx-chart-ylab">
      <span className="fsx-muted">Y label</span>
      <input
        type="text"
        className="fsx-input"
        aria-label="Y label"
        placeholder={p.placeholder}
        title="Title of the y axis; empty = the default for the column (statistic, population and unit)"
        value={draft}
        onChange={(e) => {
          const text = e.target.value
          setDraft(text)
          // the figure follows the typing
          clearTimeout(timer.current)
          timer.current = setTimeout(() => commit(text), 250)
        }}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        }}
      />
    </label>
  )
}

/** The figure as a file: the drawing with its fonts embedded (as drawn when that is not possible). */
async function fileSvg(raw: string): Promise<string> {
  try {
    return await embedSvgFonts(raw)
  } catch {
    return raw
  }
}

export function ChartsPanel(p: ChartsPanelProps) {
  const { table, rows } = p
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const [selected, setSelected] = useAtom(selectedChartAtom)
  const charts = chartsOf(doc, table.id)
  const chart = charts.find((c) => c.id === selected) ?? charts[0]
  const paneRef = useRef<HTMLDivElement>(null)
  const [note, setNote] = useState('')
  // one popover open at a time; Escape or a click elsewhere closes it
  const [pop, setPop] = useState<string | null>(null)
  const [open, setOpen] = useState({ data: true, stats: true, figure: false })

  useEffect(() => {
    if (pop === null) return
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setPop(null)
      }
    }
    const down = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest(`[data-pop="${pop}"]`)) setPop(null)
    }
    document.addEventListener('keydown', key, true)
    document.addEventListener('pointerdown', down, true)
    return () => {
      document.removeEventListener('keydown', key, true)
      document.removeEventListener('pointerdown', down, true)
    }
  }, [pop])

  // an edited keyword value keeps its place in the manual order
  useEffect(() => {
    if (!chart) return
    const change = followValues(chart, rows, p.groupName)
    if (change) dispatch({ type: 'updateChart', chart: { ...chart, ...change } })
  }, [chart, rows, p.groupName, dispatch])

  const keywords = useMemo(() => rankKeywords(p.samples), [p.samples])
  const tags = useMemo(
    () => [...new Set(p.samples.flatMap((s) => Object.keys(s.tags)))].sort(),
    [p.samples],
  )
  // Tags and groups first, then the samples' own keywords and the well-known file keywords; the
  // rest (instrument, system and per-parameter keywords) sit under "All keywords…".
  const allKw = useMemo(() => [...keywords.common, ...keywords.other], [keywords])
  const kw = useMemo(() => groupByKeywords(p.samples, allKw), [p.samples, allKw])
  const keyOptions: [string, string][] = [
    ['none', keyTitle('none')],
    ...(p.multiGroup ? ([['group', keyTitle('group')]] as [string, string][]) : []),
    ...tags.map((t): [string, string] => [`tag:${t}`, keyTitle(`tag:${t}`)]),
    ...kw.short.map((k): [string, string] => [`kw:${k}`, keyTitle(`kw:${k}`)]),
  ]
  const moreKeys = kw.more
  const data = useMemo(
    () => (chart ? buildChartData(chart, table, rows, p.gates, p.pl, p.groupName) : null),
    [chart, table, rows, p.gates, p.pl, p.groupName],
  )
  const groups = useMemo(
    () => (chart ? orderedGroups(chart, rows, p.groupName) : []),
    [chart, rows, p.groupName],
  )
  const members = useMemo(
    () => (chart ? groupMembers(chart, rows, p.groupName) : {}),
    [chart, rows, p.groupName],
  )
  // the drawing is the export: same size, same fonts, whatever the window
  const svg = useMemo(() => (chart && data ? renderChartSvg(chart, data) : ''), [chart, data])
  const report = useMemo(() => (chart && data ? statsReport(chart, data) : null), [chart, data])
  const summary = useMemo(() => (data ? summaryRows(data) : []), [data])

  const patch: Patch = (changes) => {
    if (!chart) return
    const next = { ...chart, ...changes } as ChartDoc
    for (const k of Object.keys(changes) as (keyof ChartDoc)[])
      if (next[k] === undefined) delete (next as unknown as Record<string, unknown>)[k]
    dispatch({ type: 'updateChart', chart: next })
  }

  if (!chart || !data || !report) {
    return (
      <div className="fsx-chart-pane">
        <EmptyState
          icon={BarChart3}
          title="No charts for this table yet"
          hint="A chart compares populations between groups of samples: a box, bar, strip, violin or paired plot per group, with optional statistics (Welch / Mann-Whitney, ANOVA / Kruskal-Wallis, paired tests, repeated measures)."
          action={{ label: 'New chart', onClick: p.onNew, icon: Plus, testId: 'chart-new' }}
        />
      </div>
    )
  }

  const columns = table.columns.filter(plottable)
  const nGroups = data.series[0]?.groups.length ?? 0
  const statsOn = !!chart.stats
  const base = safeFileName(chart.name || 'chart').replace(/ +/g, '_')
  const fig = figureOf(chart)
  const dpi = chart.dpi ?? 300

  const run = async (what: string, f: () => Promise<void>) => {
    try {
      await f()
      setNote(what)
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e))
    }
  }
  /** The figure for PDF: the same drawing with its size in points (the page is the figure). */
  const pdfSvg = (s: string) =>
    s.replace(/width="[^"]*mm" height="[^"]*mm"/, `width="${fig.width}" height="${fig.height}"`)
  /** The figure as PNG at `dpi`, the resolution recorded (pHYs) so it imports at its size. */
  const figurePng = async () => {
    const blob = await domRaster.svgToPng(
      pdfSvg(await fileSvg(svg)),
      fig.width,
      fig.height,
      dpi / 72,
    )
    const bytes = withPngDpi(new Uint8Array(await blob.arrayBuffer()), dpi)
    return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' })
  }
  const copyPng = () =>
    run(`Copied the chart as PNG (${dpi} dpi, ${fig.widthMm} × ${fig.heightMm} mm)`, async () => {
      await copyImageOrSave(await figurePng(), { fileName: `${base}.png` })
    })
  const savePng = () =>
    run(`Saved the chart as PNG (${dpi} dpi)`, async () => {
      downloadBlob(`${base}.png`, await figurePng())
    })
  const saveSvg = () =>
    run('Saved the chart as SVG', async () => {
      const raw = chart.svgTransparent
        ? renderChartSvg(chart, data, undefined, { paper: null })
        : svg
      const text = chart.svgEmbedFont === false ? raw : await fileSvg(raw)
      downloadBlob(`${base}.svg`, new Blob([text], { type: 'image/svg+xml' }))
    })
  const savePdf = () =>
    run('Saved the chart as PDF', async () => {
      const blob = await pagesToPdf(
        [{ svg: pdfSvg(await fileSvg(svg)), width: fig.width, height: fig.height }],
        undefined,
        { title: chart.name },
      )
      downloadBlob(`${base}.pdf`, blob)
    })
  const copyData = () =>
    run('Copied the data', async () => {
      await copyTextOrSave(dataTsv(data), { fileName: `${base}_data.tsv` })
    })
  const copyStats = () =>
    run('Copied the statistics table (full precision)', async () => {
      await copyTextOrSave(statsTsv(report.rows), { fileName: `${base}_stats.tsv` })
    })

  const yDefault = data.series[0] ? axisTitle({}, data.series[0]) : ''
  const tukeyRows = report.rows.filter((r) => r.nB !== '')
  const allTukey = tukeyRows.length > 0 && tukeyRows.every((r) => r.test.startsWith('Tukey'))
  const cmp = statsOn && report.rows.length > 0
  const two = statsOn
    ? report.rows.filter((r) => typeof r.nB === 'number' && Math.min(r.nA, r.nB) === 2)
    : []
  const smallN =
    two.length === 0
      ? null
      : two.every((r) => r.nA === 2 && r.nB === 2)
        ? ('all' as const)
        : ('some' as const)
  const sized = chart.columnIds.length > 1 && chart.layout !== 'grouped' ? data.series.length : 1

  return (
    <div className="fsx-chart-pane" data-testid="charts-pane" ref={paneRef}>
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
        <NameField chart={chart} />
        <button
          type="button"
          className="fsx-btn fsx-btn-danger"
          aria-label="Delete chart"
          title="Delete chart"
          onClick={() => {
            dispatch({ type: 'removeChart', id: chart.id })
            setSelected(null)
          }}
        >
          <Trash2 size={14} />
        </button>
        <button
          type="button"
          className="fsx-btn fsx-btn-ghost"
          aria-label="About the chart and its statistics"
          title={CHART_HELP}
        >
          <HelpCircle size={14} />
        </button>
        <span className="fsx-spacer" />
        <button
          type="button"
          className="fsx-btn"
          aria-label="Copy as PNG"
          title={`Copy the figure as PNG at ${dpi} dpi`}
          onClick={() => void copyPng()}
        >
          <FileImage size={14} />
        </button>
        <span className="fsx-muted">Save</span>
        <button
          type="button"
          className="fsx-btn"
          aria-label="Save PNG"
          title={`Save the figure as PNG at ${dpi} dpi, ${fig.widthMm} × ${fig.heightMm} mm`}
          onClick={() => void savePng()}
        >
          PNG
        </button>
        <button
          type="button"
          className="fsx-btn"
          aria-label="Save SVG"
          title={`Save the figure as SVG, ${fig.widthMm} × ${fig.heightMm} mm`}
          onClick={() => void saveSvg()}
        >
          SVG
        </button>
        <button
          type="button"
          className="fsx-btn"
          aria-label="Save PDF"
          title={`Save the figure as PDF, ${fig.widthMm} × ${fig.heightMm} mm`}
          onClick={() => void savePdf()}
        >
          PDF
        </button>
      </div>

      <ChartSettings
        chart={chart}
        patch={patch}
        columns={columns}
        gates={p.gates}
        pl={p.pl}
        keyOptions={keyOptions}
        moreKeys={moreKeys}
        groups={groups}
        members={members}
        data={data}
        pop={pop}
        setPop={setPop}
        onCopyData={() => void copyData()}
        onCopyStats={() => void copyStats()}
        open={open}
        toggle={(k) => setOpen((o) => ({ ...o, [k]: !o[k] }))}
      />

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
        {report.errors.map((e) => (
          <p key={e} className="fsx-chart-error" role="alert" data-testid="chart-pairing-error">
            {e}.{' '}
            {!chart.pairAverage && (
              <button
                type="button"
                className="fsx-btn"
                onClick={() => patch({ pairAverage: true })}
                title="Average the replicates of each key and test the means"
              >
                Average replicates per key
              </button>
            )}
          </p>
        ))}
        {data.series.length === 0 ? (
          <EmptyState
            title="Pick a column to chart"
            hint="Open Columns above and tick the statistics to plot, or add columns in the table."
            style={{ height: 200 }}
          />
        ) : (
          <>
            <figure
              className="fsx-chart-fig"
              // biome-ignore lint/a11y/noNoninteractiveTabindex: the chart is reachable by keyboard; its text alternative is the summary table below
              tabIndex={0}
              aria-label={`Chart ${chart.name}: ${chartSummary(data)}`}
              data-testid="chart-figure"
              data-width-mm={fig.widthMm}
              data-height-mm={fig.heightMm}
              // biome-ignore lint/security/noDangerouslySetInnerHtml: SVG built by renderChartSvg from escaped text
              dangerouslySetInnerHTML={{ __html: svg }}
            />
            <YLabel chart={chart} patch={patch} placeholder={yDefault} />
            <p className="fsx-muted fsx-chart-note fsx-chart-size">
              Figure {fig.widthMm} × {fig.heightMm} mm, {fig.fontPt} pt text
              {sized > 1 ? ` (${sized} panels share this size: widen it under Figure)` : ''}; the
              preview is scaled, the file is exactly this size.
            </p>
          </>
        )}
        {statsOn && nGroups < 2 && (
          <p className="fsx-muted fsx-chart-note">
            Statistics compare groups: group the chart by a keyword or group.
          </p>
        )}
        {statsOn && report.notes.length > 0 && (
          <ul
            className="fsx-chart-notes"
            data-testid="chart-stats-notes"
            aria-label="Notes on the statistics"
          >
            {report.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        )}
        {cmp && (
          <section aria-label="Statistics table">
            <h3 className="fsx-h">Statistics</h3>
            {smallN && (
              <p className="fsx-muted fsx-chart-note" data-testid="chart-stats-n2">
                {smallN === 'all'
                  ? 'n = 2 per group: p values are unreliable'
                  : 'A group has n = 2: its p values are unreliable'}
              </p>
            )}
            <table className="fsx-tbl-grid fsx-chart-table" data-testid="chart-stats">
              <thead>
                <tr>
                  <th>Series</th>
                  <th>Comparison</th>
                  <th>n (first)</th>
                  <th>n (second)</th>
                  <th>Test</th>
                  <th
                    title={
                      allTukey
                        ? 'Tukey HSD: q, the studentized range statistic (|t| x sqrt 2, always positive; the sign is in Difference)'
                        : 'Test statistic (t, F, U, W...); Tukey HSD rows give q, the studentized range (positive)'
                    }
                  >
                    {allTukey ? 'q' : 'Statistic'}
                  </th>
                  <th title="Degrees of freedom: Welch-Satterthwaite, ANOVA df1, df2 (Greenhouse-Geisser corrected for repeated measures), n - 1 for paired t">
                    df
                  </th>
                  <th>p</th>
                  <th
                    title={`Adjustment for the pairwise tests of more than two groups: ${ADJUST_NAME[chart.adjust ?? 'bh']}. With two groups it equals p.`}
                  >
                    Adjusted p
                  </th>
                  <th title="Difference of the first minus the second group: mean difference, or the Hodges-Lehmann shift for the rank tests">
                    Difference
                  </th>
                  <th title="95 % confidence interval of the difference: t-based for Welch and paired t, Hodges-Lehmann for Mann-Whitney and Wilcoxon, simultaneous (studentized range / multivariate t) for Tukey HSD and Dunnett">
                    95 % CI
                  </th>
                  <th title="Hedges g (t tests), rank-biserial r (rank tests), eta-squared / epsilon-squared / Kendall's W (omnibus tests)">
                    Effect size
                  </th>
                </tr>
              </thead>
              <tbody>
                {report.rows.map((r) => (
                  <tr key={`${r.series}-${r.comparison}-${r.test}`} title={r.tip}>
                    <td>{r.series}</td>
                    <td>{r.comparison}</td>
                    <td>{r.nA}</td>
                    <td>{r.nB}</td>
                    <td>{r.test}</td>
                    <td>{r.statistic}</td>
                    <td title={r.note || undefined}>{r.df}</td>
                    <td>{r.p}</td>
                    <td>{r.adjusted}</td>
                    <td>{r.diff}</td>
                    <td>{r.ci}</td>
                    <td>{r.effect}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
        {statsOn && report.dropped.length > 0 && (
          <section aria-label="Samples left out of the paired tests">
            <h3 className="fsx-h">Samples left out</h3>
            <table className="fsx-tbl-grid fsx-chart-table" data-testid="chart-dropped">
              <thead>
                <tr>
                  <th>Sample</th>
                  <th>Group</th>
                  <th>Series</th>
                  <th>Why</th>
                </tr>
              </thead>
              <tbody>
                {report.dropped.map((d) => (
                  <tr key={`${d.series}-${d.group}-${d.label}`}>
                    <td>{d.label}</td>
                    <td>{d.group}</td>
                    <td>{d.series}</td>
                    <td>{d.reason}</td>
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
                  <th title="Shapiro-Wilk normality test: p < 0.05 suggests the values are not normal (needs n >= 3 and some spread)">
                    Shapiro-Wilk p
                  </th>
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
                    <td>{Number.isFinite(r.shapiro) ? formatP(r.shapiro) : 'n/a'}</td>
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
