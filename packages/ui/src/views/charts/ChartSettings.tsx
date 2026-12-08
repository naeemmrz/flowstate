import type { ChartDoc, ChartMarker, TableColumn } from '@flowstate/state'
import { ChevronDown, ChevronRight, Copy } from 'lucide-react'
import { type ReactNode, useId, useState } from 'react'
import {
  bracketRows,
  type ChartData,
  DEFAULT_FIGURE,
  FIGURE_PRESETS,
  figureOf,
  pairId,
  seriesAnalysis,
} from '../../export/charts'
import { columnTitle, type ParamLabels } from '../tables/compute'
import { ADJUST_NAME } from './compare'
import { type GroupInfo, keyTitle, MARKERS, NO_VALUE_KEY, pairName } from './data'

export type Patch = (changes: { [K in keyof ChartDoc]?: ChartDoc[K] | undefined }) => void

const KINDS: [ChartDoc['kind'], string][] = [
  ['box', 'Box plot'],
  ['bar', 'Bar (mean ± error)'],
  ['strip', 'Strip (every sample)'],
  ['violin', 'Violin'],
  ['paired', 'Paired (before / after)'],
]

const MARKER_NAME: Record<ChartMarker, string> = {
  circle: 'Circle',
  square: 'Square',
  triangle: 'Triangle',
  diamond: 'Diamond',
}

/** Per-chart colour sets; `null` is the default colours of the app. */
const PALETTES: [string, string | null, string[] | null][] = [
  ['default', 'Default (Okabe-Ito)', null],
  [
    'dark2',
    'Dark2',
    ['#1b9e77', '#d95f02', '#7570b3', '#e7298a', '#66a61e', '#e6ab02', '#a6761d', '#666666'],
  ],
  [
    'grey',
    'Greyscale',
    ['#000000', '#555555', '#999999', '#cccccc', '#333333', '#777777', '#bbbbbb', '#dddddd'],
  ],
  ['bw', 'Black and blue', ['#000000', '#0072b2', '#555555', '#56b4e9', '#999999', '#004a75']],
]

/** A popover opened by a button with a caret; the panel keeps one open at a time and closes it on Escape. */
export function Popover(p: {
  id: string
  open: string | null
  setOpen: (id: string | null) => void
  label: ReactNode
  title?: string
  testId?: string
  children: ReactNode
}) {
  const isOpen = p.open === p.id
  return (
    <div className="fsx-chart-cols" data-pop={p.id}>
      <button
        type="button"
        className="fsx-btn fsx-chart-popbtn"
        aria-expanded={isOpen}
        aria-haspopup="true"
        title={p.title}
        onClick={() => p.setOpen(isOpen ? null : p.id)}
      >
        {p.label}
        <ChevronDown size={12} className="fsx-caret" aria-hidden="true" />
      </button>
      {isOpen && (
        <fieldset className="fsx-chart-colpop" data-testid={p.testId}>
          {p.children}
        </fieldset>
      )}
    </div>
  )
}

/** Group by entry that opens the keyword search (not a grouping key). */
const ALL_KEYWORDS = '\u0001all-keywords'

/** Every keyword of the samples, searchable (the Group by list holds the useful ones). */
function AllKeywords(p: {
  keys: string[]
  pop: string | null
  setPop: (id: string | null) => void
  onPick: (k: string) => void
}) {
  const [q, setQ] = useState('')
  const hits = p.keys.filter((k) => k.toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <Popover
      id="allkw"
      open={p.pop}
      setOpen={p.setPop}
      title="Group by any keyword of the files"
      testId="all-keywords"
      label="All keywords…"
    >
      <legend className="fsx-chart-sr">All keywords</legend>
      <input
        className="fsx-input"
        aria-label="Search keywords"
        placeholder="Search keywords"
        value={q}
        // biome-ignore lint/a11y/noAutofocus: the search field is what the popover is for
        autoFocus
        onChange={(e) => setQ(e.target.value)}
      />
      <div
        className="fsx-chart-orow"
        style={{ flexDirection: 'column', alignItems: 'stretch', maxHeight: 220, overflow: 'auto' }}
      >
        {hits.slice(0, 200).map((k) => (
          <button
            key={k}
            type="button"
            className="fsx-btn fsx-btn-ghost"
            onClick={() => p.onPick(k)}
          >
            {k}
          </button>
        ))}
        {hits.length === 0 && <span className="fsx-faint">No keyword matches</span>}
      </div>
    </Popover>
  )
}

/** A named group of settings the user can fold away. */
function Section(p: { title: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  const id = useId()
  return (
    <fieldset className="fsx-chart-sec" aria-label={`${p.title} settings`}>
      <button
        type="button"
        className="fsx-chart-sec-h"
        aria-expanded={p.open}
        aria-controls={id}
        onClick={p.onToggle}
      >
        {p.open ? (
          <ChevronDown size={12} aria-hidden="true" />
        ) : (
          <ChevronRight size={12} aria-hidden="true" />
        )}
        {p.title}
      </button>
      {p.open && (
        <div id={id} className="fsx-chart-sec-b">
          {p.children}
        </div>
      )}
    </fieldset>
  )
}

const num = (v: string): number | undefined => {
  const n = Number(v)
  return v.trim() !== '' && Number.isFinite(n) ? n : undefined
}

/** A number box that commits on blur / Enter; empty means "automatic". */
function NumberBox(p: {
  label: string
  value: number | undefined
  placeholder?: string
  onCommit: (v: number | undefined) => void
  width?: number
  step?: number
  min?: number
  max?: number
}) {
  return (
    <label className="fsx-chart-num">
      <span className="fsx-muted">{p.label}</span>
      <input
        key={`${p.value ?? ''}`}
        type="number"
        className="fsx-input"
        style={{ width: p.width ?? 64 }}
        defaultValue={p.value ?? ''}
        placeholder={p.placeholder}
        step={p.step ?? 'any'}
        {...(p.min !== undefined ? { min: p.min } : {})}
        {...(p.max !== undefined ? { max: p.max } : {})}
        onBlur={(e) => {
          const v = num(e.target.value)
          if (v !== p.value) p.onCommit(v)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        }}
      />
    </label>
  )
}

export interface ChartSettingsProps {
  chart: ChartDoc
  patch: Patch
  columns: TableColumn[]
  gates: Parameters<typeof columnTitle>[1]
  pl: ParamLabels
  keyOptions: [string, string][]
  /** Keywords not in `keyOptions` (listed under "All keywords…", with a search). */
  moreKeys: string[]
  groups: GroupInfo[]
  /** Sample ids per group key (to keep an edited keyword value in place). */
  members: Record<string, string[]>
  data: ChartData
  pop: string | null
  setPop: (id: string | null) => void
  onCopyData: () => void
  onCopyStats: () => void
  open: { data: boolean; stats: boolean; figure: boolean }
  toggle: (k: 'data' | 'stats' | 'figure') => void
}

/** Data, Statistics and Figure settings of a chart (Figure folded by default). */
/** The key that most likely names the individual behind each sample (a tag like Patient, not a file GUID). */
export function pairingPick<T extends readonly [string, ...unknown[]]>(
  cand: T[],
  strict = false,
): T | undefined {
  const name = (k: string) => k.replace(/^(kw|tag):/, '')
  const who = (k: string) => /donor|subject|patient|animal|mouse|individual/i.test(name(k))
  const ident = (k: string) => /^(id|pid|sid)$|[_ ]id$/i.test(name(k))
  return (
    cand.find(([k]) => k.startsWith('tag:') && who(k)) ??
    cand.find(([k]) => who(k)) ??
    cand.find(([k]) => ident(k)) ??
    (strict ? undefined : cand.find(([k]) => k.startsWith('tag:'))) ??
    (strict ? undefined : cand.find(([k]) => !/guid/i.test(k))) ??
    (strict ? undefined : cand[0])
  )
}

export function ChartSettings(p: ChartSettingsProps) {
  const { chart, patch, groups } = p
  const statsOn = !!chart.stats
  const nGroups = groups.length
  const family = chart.test ?? 'parametric'
  const paired = !!chart.pairBy
  const multi = chart.columnIds.length > 1
  const fig = figureOf(chart)
  const preset = FIGURE_PRESETS.find(
    (x) => x.widthMm === fig.widthMm && x.heightMm === fig.heightMm,
  )?.id
  const move = (i: number, d: number) => {
    const next = groups.map((g) => g.key)
    const [g] = next.splice(i, 1)
    if (g === undefined) return
    next.splice(i + d, 0, g)
    const byValue = chart.groupBy.startsWith('kw:') || chart.groupBy.startsWith('tag:')
    patch({
      groupOrder: next,
      ...(byValue
        ? { groupSamples: Object.fromEntries(next.map((k) => [k, p.members[k] ?? []])) }
        : {}),
    })
  }
  const setStyle = (key: string, v: { color?: string; marker?: ChartMarker }) =>
    patch({ groupStyle: { ...chart.groupStyle, [key]: { ...chart.groupStyle?.[key], ...v } } })
  const design = p.keyOptions.filter(([k]) => k !== 'none' && k !== 'group' && k !== chart.groupBy)
  const palId = PALETTES.find(
    (x) => JSON.stringify(x[2]) === JSON.stringify(chart.palette ?? null),
  )?.[0]

  // comparisons the brackets could show (the first series)
  const first = p.data.series[0]
  const cands =
    first && statsOn
      ? seriesAnalysis(chart, first).rows.filter(
          (r) => r.bracket && !r.omnibus && Number.isFinite(r.p),
        )
      : []
  const shownNow = new Set(
    first ? bracketRows(chart, cands, first.groups).rows.map((r) => `${r.a}|${r.b}`) : [],
  )
  const togglePair = (r: { a: number; b: number }) => {
    if (!first) return
    const id = `${r.a}|${r.b}`
    const next = new Set(shownNow)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    patch({
      pairsShown: cands
        .filter((c) => next.has(`${c.a}|${c.b}`))
        .map((c) => pairId(first.groups[c.a]?.key ?? '', first.groups[c.b]?.key ?? '')),
    })
  }

  const setKind = (kind: ChartDoc['kind']) => {
    if (kind === 'paired' && !chart.pairBy) {
      const cand = p.keyOptions.filter(
        ([k]) => (k.startsWith('kw:') || k.startsWith('tag:')) && k !== chart.groupBy,
      )
      const pick = pairingPick(cand)
      patch({ kind, ...(pick ? { pairBy: pick[0], stats: chart.stats ?? true } : {}) })
    } else patch({ kind })
  }

  return (
    <div className="fsx-toolbar fsx-chart-settings" role="toolbar" aria-label="Chart settings">
      <Section title="Data" open={p.open.data} onToggle={() => p.toggle('data')}>
        <Popover
          id="columns"
          open={p.pop}
          setOpen={p.setPop}
          title="Statistics (table columns) to chart"
          label={`Columns (${chart.columnIds.filter((id) => p.columns.some((c) => c.id === id)).length})`}
        >
          <legend className="fsx-chart-sr">Columns to chart</legend>
          {p.columns.length === 0 && (
            <span className="fsx-muted">This table has no columns yet</span>
          )}
          {p.columns.map((c) => {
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
        </Popover>
        <label className="fsx-chart-sr" htmlFor="chart-groupby">
          Group by
        </label>
        <select
          id="chart-groupby"
          className="fsx-select"
          value={chart.groupBy}
          onChange={(e) => {
            // the last entry opens the searchable list of every keyword
            if (e.target.value === ALL_KEYWORDS) p.setPop('allkw')
            else patch({ groupBy: e.target.value })
          }}
        >
          {!p.keyOptions.some(([k]) => k === chart.groupBy) && (
            <option value={chart.groupBy}>{keyTitle(chart.groupBy)}</option>
          )}
          {p.keyOptions.map(([k, t]) => (
            <option key={k} value={k}>
              {t}
            </option>
          ))}
          {p.moreKeys.length > 0 && (
            <>
              <option disabled>──────────</option>
              <option value={ALL_KEYWORDS}>All keywords…</option>
            </>
          )}
        </select>
        {p.moreKeys.length > 0 && (
          <AllKeywords
            keys={p.moreKeys}
            pop={p.pop}
            setPop={p.setPop}
            onPick={(k) => {
              patch({ groupBy: `kw:${k}` })
              p.setPop(null)
            }}
          />
        )}
        {groups.length > 1 && (
          <Popover
            id="order"
            open={p.pop}
            setOpen={p.setPop}
            title="Order of the groups along the x axis"
            testId="group-order"
            label="Group order"
          >
            <legend className="fsx-chart-sr">Group order</legend>
            {groups.map((g, i) => (
              <div key={g.key} className="fsx-chart-orow">
                <span className="fsx-chart-oname" title={g.name}>
                  {g.name}
                </span>
                <button
                  type="button"
                  className="fsx-btn fsx-btn-ghost"
                  aria-label={`Move ${g.name} up`}
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="fsx-btn fsx-btn-ghost"
                  aria-label={`Move ${g.name} down`}
                  disabled={i === groups.length - 1}
                  onClick={() => move(i, 1)}
                >
                  ↓
                </button>
              </div>
            ))}
            <button
              type="button"
              className="fsx-btn"
              disabled={!chart.groupOrder}
              onClick={() => patch({ groupOrder: undefined, groupSamples: undefined })}
            >
              Alphabetical
            </button>
          </Popover>
        )}
        <select
          className="fsx-select"
          aria-label="Chart type"
          value={chart.kind}
          onChange={(e) => setKind(e.target.value as ChartDoc['kind'])}
        >
          {KINDS.map(([k, t]) => (
            <option key={k} value={k}>
              {t}
            </option>
          ))}
        </select>
        {chart.kind !== 'strip' && chart.kind !== 'paired' && (
          <label className="fsx-tcheck" title="Draw every sample over the boxes, bars and violins">
            <input
              type="checkbox"
              aria-label="Show samples"
              checked={chart.points !== false}
              onChange={(e) => patch({ points: e.target.checked })}
            />
            Samples
          </label>
        )}
        <label
          className="fsx-tcheck"
          title="Log10 axis; values at or below 0 are drawn as hollow markers at the axis floor (tests still use them)"
        >
          <input
            type="checkbox"
            aria-label="Log scale"
            checked={!!chart.log}
            onChange={(e) => patch({ log: e.target.checked })}
          />
          Log
        </label>
        <button
          type="button"
          className="fsx-btn"
          aria-label="Copy data"
          title="Copy every plotted value as TSV"
          onClick={p.onCopyData}
        >
          <Copy size={14} />
        </button>
      </Section>

      <Section title="Statistics" open={p.open.stats} onToggle={() => p.toggle('stats')}>
        <label className="fsx-tcheck" title="Tests between the groups, with brackets">
          <input
            type="checkbox"
            aria-label="Statistics"
            checked={statsOn}
            onChange={(e) => patch({ stats: e.target.checked })}
          />
          Tests
        </label>
        {statsOn && (
          <>
            <select
              className="fsx-select"
              aria-label="Test"
              value={family}
              onChange={(e) => {
                const f = e.target.value as 'parametric' | 'nonparametric'
                const bad =
                  (chart.adjust === 'tukey' || chart.adjust === 'dunnett') && f !== 'parametric'
                patch({ test: f, ...(bad ? { adjust: undefined } : {}) })
              }}
            >
              <option value="parametric">
                {paired ? 'Paired t / RM-ANOVA' : 'Welch t / ANOVA'}
              </option>
              <option value="nonparametric">
                {paired ? 'Wilcoxon / Friedman' : 'Mann-Whitney / Kruskal-Wallis'}
              </option>
            </select>
            {(nGroups > 2 || chart.adjust === 'tukey' || chart.adjust === 'dunnett') && (
              <select
                className="fsx-select"
                aria-label="Multiple comparisons"
                title="Adjustment of the pairwise p values when there are more than two groups (with two groups Tukey and Dunnett are the Welch t-test)"
                value={chart.adjust ?? 'bh'}
                onChange={(e) => patch({ adjust: e.target.value as ChartDoc['adjust'] })}
              >
                <option value="bh">{ADJUST_NAME.bh}</option>
                <option value="holm">{ADJUST_NAME.holm}</option>
                <option value="sidak">{ADJUST_NAME.sidak}</option>
                <option value="tukey" disabled={family !== 'parametric' || paired}>
                  {ADJUST_NAME.tukey}
                </option>
                <option value="dunnett" disabled={family !== 'parametric' || paired}>
                  {ADJUST_NAME.dunnett} (vs control)
                </option>
              </select>
            )}
            {nGroups > 2 && chart.adjust === 'dunnett' && (
              <select
                className="fsx-select"
                aria-label="Control group"
                value={chart.control ?? groups[0]?.key ?? ''}
                onChange={(e) => patch({ control: e.target.value })}
              >
                {groups.map((g) => (
                  <option key={g.key} value={g.key}>
                    Control: {g.name}
                  </option>
                ))}
              </select>
            )}
            <select
              className="fsx-select"
              aria-label="Pair samples by"
              title="Design of the comparison. Unpaired: independent groups. Paired by: samples with the same value of this keyword are matched across groups (e.g. donor) and it must name exactly one sample per group. Two-way ANOVA: the groups are factor 1, this keyword is factor 2 (type II sums of squares, interaction reported in the statistics table)"
              value={chart.pairBy ?? (chart.factor2 ? `2way:${chart.factor2}` : '')}
              onChange={(e) => {
                const v = e.target.value
                if (v.startsWith('2way:')) patch({ factor2: v.slice(5), pairBy: undefined })
                else {
                  const bad = chart.adjust === 'tukey' || chart.adjust === 'dunnett'
                  patch({
                    pairBy: v || undefined,
                    factor2: undefined,
                    ...(bad && v ? { adjust: undefined } : {}),
                  })
                }
              }}
            >
              <option value="">Unpaired</option>
              {design.map(([k]) => (
                <option key={k} value={k}>
                  Paired by: {k.startsWith('tag:') ? `tag ${pairName(k)}` : pairName(k)}
                </option>
              ))}
              {chart.groupBy !== 'none' && (
                <optgroup label="Two-way ANOVA">
                  {chart.factor2 && !p.keyOptions.some(([k]) => k === chart.factor2) && (
                    <option value={`2way:${chart.factor2}`}>
                      Two-way with {pairName(chart.factor2)}
                    </option>
                  )}
                  {p.keyOptions
                    .filter(([k]) => k !== 'none' && k !== chart.groupBy)
                    .map(([k]) => (
                      <option key={k} value={`2way:${k}`}>
                        Two-way with{' '}
                        {k === 'group'
                          ? 'Group'
                          : k.startsWith('tag:')
                            ? `tag ${pairName(k)}`
                            : pairName(k)}
                      </option>
                    ))}
                </optgroup>
              )}
            </select>
            {paired && (
              <label
                className="fsx-tcheck"
                title="A pair key that names several samples in a group is an error; tick to average the replicates per key and test the means (n = number of keys)"
              >
                <input
                  type="checkbox"
                  checked={!!chart.pairAverage}
                  onChange={(e) => patch({ pairAverage: e.target.checked || undefined })}
                />
                Average replicates per key
              </label>
            )}
          </>
        )}
        {statsOn && (
          <button
            type="button"
            className="fsx-btn"
            aria-label="Copy stats table"
            title="Copy the statistics table as TSV at full precision (statistic, df, p, adjusted p, difference with 95 % CI, effect size)"
            onClick={p.onCopyStats}
          >
            <Copy size={14} />
          </button>
        )}
      </Section>

      <Section title="Figure" open={p.open.figure} onToggle={() => p.toggle('figure')}>
        {multi && (
          <select
            className="fsx-select"
            aria-label="Panels"
            title="Several columns: one panel each, or side by side on one axis"
            value={chart.layout ?? 'panels'}
            onChange={(e) => patch({ layout: e.target.value as 'panels' | 'grouped' })}
          >
            <option value="panels">Panel: one per column</option>
            <option value="grouped">Grouped on one axis</option>
          </select>
        )}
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
        {(chart.kind === 'strip' || chart.kind === 'paired') && (
          <select
            className="fsx-select"
            aria-label="Mean overlay"
            title="Mean line with SD or SEM whiskers"
            value={chart.meanError ?? 'none'}
            onChange={(e) => patch({ meanError: e.target.value as 'none' | 'sd' | 'sem' })}
          >
            <option value="none">Mean line</option>
            <option value="sd">Mean ± SD</option>
            <option value="sem">Mean ± SEM</option>
          </select>
        )}
        <select
          className="fsx-select"
          aria-label="Figure size"
          title="Size of the exported figure; the preview shows the same drawing"
          value={preset ?? 'custom'}
          onChange={(e) => {
            const f = FIGURE_PRESETS.find((x) => x.id === e.target.value)
            if (f) patch({ widthMm: f.widthMm, heightMm: f.heightMm })
          }}
        >
          {FIGURE_PRESETS.map((x) => (
            <option key={x.id} value={x.id}>
              {x.label}
            </option>
          ))}
          {!preset && <option value="custom">Custom</option>}
        </select>
        <NumberBox
          label="Width mm"
          value={fig.widthMm}
          min={30}
          max={500}
          onCommit={(v) => patch({ widthMm: v ?? DEFAULT_FIGURE.widthMm })}
        />
        <NumberBox
          label="Height mm"
          value={fig.heightMm}
          min={20}
          max={500}
          onCommit={(v) => patch({ heightMm: v ?? DEFAULT_FIGURE.heightMm })}
        />
        <NumberBox
          label="Font pt"
          value={fig.fontPt}
          min={4}
          max={24}
          width={52}
          onCommit={(v) => patch({ fontPt: v ?? DEFAULT_FIGURE.fontPt })}
        />
        <select
          className="fsx-select"
          aria-label="PNG resolution"
          value={chart.dpi ?? 300}
          onChange={(e) => patch({ dpi: Number(e.target.value) === 600 ? 600 : 300 })}
        >
          <option value={300}>PNG 300 dpi</option>
          <option value={600}>PNG 600 dpi</option>
        </select>
        <label
          className="fsx-tcheck"
          title="SVG file: carry the font inside the file (Illustrator and Inkscape ignore it and use their own); off writes a plain font-family"
        >
          <input
            type="checkbox"
            checked={chart.svgEmbedFont !== false}
            onChange={(e) => patch({ svgEmbedFont: e.target.checked ? undefined : false })}
          />
          Embed font (SVG)
        </label>
        <label
          className="fsx-tcheck"
          title="SVG file: no white background rectangle (the preview, PNG and PDF keep the white paper)"
        >
          <input
            type="checkbox"
            checked={!!chart.svgTransparent}
            onChange={(e) => patch({ svgTransparent: e.target.checked || undefined })}
          />
          Transparent background (SVG)
        </label>
        <label className="fsx-tcheck">
          <input
            type="checkbox"
            checked={chart.grid !== false}
            onChange={(e) => patch({ grid: e.target.checked ? undefined : false })}
          />
          Gridlines
        </label>
        <label className="fsx-tcheck">
          <input
            type="checkbox"
            checked={chart.legend ?? (multi && chart.layout === 'grouped')}
            onChange={(e) => patch({ legend: e.target.checked })}
          />
          Legend
        </label>
        <NumberBox
          label="Y min"
          value={chart.yMin}
          placeholder="auto"
          onCommit={(v) => patch({ yMin: v })}
        />
        <NumberBox
          label="Y max"
          value={chart.yMax}
          placeholder="auto"
          onCommit={(v) => patch({ yMax: v })}
        />
        {statsOn && (
          <>
            <select
              className="fsx-select"
              aria-label="Bracket text"
              value={chart.bracketText ?? 'stars'}
              onChange={(e) => patch({ bracketText: e.target.value as 'stars' | 'p' | 'both' })}
            >
              <option value="stars">Brackets: stars</option>
              <option value="p">Brackets: p value</option>
              <option value="both">Brackets: stars and p</option>
            </select>
            <label className="fsx-tcheck">
              <input
                type="checkbox"
                checked={!!chart.hideNs}
                onChange={(e) => patch({ hideNs: e.target.checked || undefined })}
              />
              Hide ns
            </label>
            {cands.length > 0 && (
              <Popover
                id="pairs"
                open={p.pop}
                setOpen={p.setPop}
                title="Which comparisons get a bracket"
                testId="pairs-shown"
                label="Comparisons shown"
              >
                <legend className="fsx-chart-sr">Comparisons shown</legend>
                {cands.map((r) => (
                  <label key={`${r.a}|${r.b}`} className="fsx-tcheck">
                    <input
                      type="checkbox"
                      checked={shownNow.has(`${r.a}|${r.b}`)}
                      onChange={() => togglePair(r)}
                    />
                    {r.nameA} vs {r.nameB}
                  </label>
                ))}
                <button
                  type="button"
                  className="fsx-btn"
                  disabled={!chart.pairsShown}
                  onClick={() => patch({ pairsShown: undefined })}
                >
                  Default (all significant)
                </button>
              </Popover>
            )}
          </>
        )}
        <select
          className="fsx-select"
          aria-label="Normalise to"
          title="Divide (fold change) or subtract (difference) the mean of this group before plotting and testing"
          value={chart.normalize?.to ?? ''}
          onChange={(e) =>
            patch({
              normalize: e.target.value
                ? { to: e.target.value, mode: chart.normalize?.mode ?? 'fold' }
                : undefined,
            })
          }
        >
          <option value="">No normalisation</option>
          {groups
            .filter((g) => g.key !== NO_VALUE_KEY)
            .map((g) => (
              <option key={g.key} value={g.key}>
                Normalise to {g.name}
              </option>
            ))}
        </select>
        {chart.normalize && (
          <select
            className="fsx-select"
            aria-label="Normalisation"
            value={chart.normalize.mode}
            onChange={(e) =>
              patch({
                normalize: {
                  to: chart.normalize?.to ?? '',
                  mode: e.target.value as 'fold' | 'diff',
                },
              })
            }
          >
            <option value="fold">Fold change</option>
            <option value="diff">Difference</option>
          </select>
        )}
        <Popover
          id="groups"
          open={p.pop}
          setOpen={p.setPop}
          title="Colour and marker of each group"
          testId="group-style"
          label="Colours and markers"
        >
          <legend className="fsx-chart-sr">Colours and markers</legend>
          <select
            className="fsx-select"
            aria-label="Palette"
            value={palId ?? 'default'}
            onChange={(e) =>
              patch({
                palette: PALETTES.find((x) => x[0] === e.target.value)?.[2] ?? undefined,
                groupStyle: undefined,
              })
            }
          >
            {PALETTES.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          {groups.map((g) => (
            <div key={g.key} className="fsx-chart-orow">
              <input
                type="color"
                aria-label={`Colour of ${g.name}`}
                value={(
                  first?.groups.find((x) => x.key === g.key)?.color ?? '#888888'
                ).toLowerCase()}
                onChange={(e) => setStyle(g.key, { color: e.target.value })}
              />
              <span className="fsx-chart-oname" title={g.name}>
                {g.name}
              </span>
              <select
                className="fsx-select"
                aria-label={`Marker of ${g.name}`}
                value={chart.groupStyle?.[g.key]?.marker ?? 'circle'}
                onChange={(e) => setStyle(g.key, { marker: e.target.value as ChartMarker })}
              >
                {MARKERS.map((m) => (
                  <option key={m} value={m}>
                    {MARKER_NAME[m]}
                  </option>
                ))}
              </select>
            </div>
          ))}
          <button
            type="button"
            className="fsx-btn"
            disabled={!chart.groupStyle && !chart.palette}
            onClick={() => patch({ groupStyle: undefined, palette: undefined })}
          >
            Reset colours
          </button>
        </Popover>
      </Section>
    </div>
  )
}
