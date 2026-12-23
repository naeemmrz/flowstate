import { type ChartDoc, type ChartMarker, DEFAULT_LAYOUT_STYLE } from '@flowstate/state'
import {
  alignPairs,
  type CompareOutcome,
  type ComparisonRow,
  compareGroupsFull,
} from '../views/charts/compare'
import {
  bracketPText,
  formatP,
  kde,
  mean,
  type Summary,
  stars,
  summarize,
} from '../views/charts/stats'
import { esc, labelTspans, n2, safeColor } from './svgText'

/**
 * SVG renderer of statistics charts, shared by the Charts view and layout pages:
 * `renderChartSvg(spec, data, size?, style?)` returns a self-contained SVG string. The figure has
 * its own size (the chart's width and height in mm, default 90 x 60) and base font size (pt,
 * default 8): everything is derived from those, never from the window, so the preview, the file
 * and a layout item draw the same chart. Layout items pass the item's box in points and keep the
 * chart's font sizes.
 */

export interface ChartPoint {
  /** Sample id. */
  id: string
  label: string
  value: number
  /** Pairing key for paired tests. */
  pair?: string
  /** Level of the second factor (two-way ANOVA). */
  level?: string
}
export interface ChartGroup {
  /** Stable key: a group's id, or the keyword / tag value. */
  key: string
  name: string
  color: string
  marker?: ChartMarker
  points: ChartPoint[]
}
export interface ChartSeries {
  id: string
  /** Statistic name with its population, e.g. "CD4+ · % of parent". */
  title: string
  /** Default axis title ("CD4+ (% of parent)"); falls back to `title` with the unit. */
  label?: string
  /** The statistic alone ("% of parent", "events", "Median FI of CD69"), for a shared axis. */
  unitText?: string
  unit: '' | '%' | 'events'
  groups: ChartGroup[]
  /** Samples of the table that have no value for this column (not plotted, not tested). */
  missing?: { id: string; label: string; reason: string }[]
  /** Values were normalised: "fold of Ctrl" or "difference from Ctrl". */
  normalized?: string
}
export interface ChartData {
  series: ChartSeries[]
}

export interface ChartStyle {
  fontFamily: string
  /** Text and line colour. */
  ink: string
  /** Background; null leaves the SVG transparent. */
  paper: string | null
}

export const DEFAULT_CHART_STYLE: ChartStyle = {
  fontFamily: DEFAULT_LAYOUT_STYLE.fontFamily,
  ink: '#1a1a1a',
  paper: '#ffffff',
}

/** Points per millimetre. */
export const PT_PER_MM = 72 / 25.4

export const DEFAULT_FIGURE = { widthMm: 90, heightMm: 60, fontPt: 8 } as const
export const FIGURE_PRESETS: { id: string; label: string; widthMm: number; heightMm: number }[] = [
  { id: 'default', label: 'Default 90 × 60 mm', widthMm: 90, heightMm: 60 },
  { id: 'single', label: 'Single column 85 mm', widthMm: 85, heightMm: 60 },
  { id: 'double', label: 'Double column 180 mm', widthMm: 180, heightMm: 70 },
]

/** The figure's size and base font size from the chart's settings (clamped to usable values). */
/**
 * Default figure width for a chart's panels: 90 mm for one, wider for side-by-side panels so their
 * y labels do not wrap (two 140 mm, three or more the 180 mm double column).
 */
export function defaultWidthMm(spec: Partial<Pick<ChartDoc, 'columnIds' | 'layout'>>): number {
  const n = spec.layout === 'grouped' ? 1 : (spec.columnIds?.length ?? 1)
  return n <= 1 ? DEFAULT_FIGURE.widthMm : n === 2 ? 140 : 180
}

export function figureOf(
  spec: Pick<ChartDoc, 'widthMm' | 'heightMm' | 'fontPt'> &
    Partial<Pick<ChartDoc, 'columnIds' | 'layout'>>,
): {
  widthMm: number
  heightMm: number
  fontPt: number
  width: number
  height: number
} {
  const clamp = (v: number | undefined, d: number, lo: number, hi: number) =>
    v !== undefined && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d
  const widthMm = clamp(spec.widthMm, defaultWidthMm(spec), 30, 500)
  const heightMm = clamp(spec.heightMm, DEFAULT_FIGURE.heightMm, 20, 500)
  const fontPt = clamp(spec.fontPt, DEFAULT_FIGURE.fontPt, 4, 24)
  return {
    widthMm,
    heightMm,
    fontPt,
    width: Number((widthMm * PT_PER_MM).toFixed(2)),
    height: Number((heightMm * PT_PER_MM).toFixed(2)),
  }
}

/** Panels per row and rows for `n` series on a page `width` wide with base font `fs`. */
export function chartGrid(n: number, width: number, fs = 8): { cols: number; rows: number } {
  const cols = Math.max(1, Math.min(n, 3, Math.floor(width / (fs * 14))))
  return { cols, rows: Math.max(1, Math.ceil(n / cols)) }
}

/** Axis label: the statistic name with its unit. */
export const seriesLabel = (s: Pick<ChartSeries, 'title' | 'unit'>): string =>
  s.unit && !s.title.includes(s.unit === '%' ? '%' : s.unit) ? `${s.title} (${s.unit})` : s.title

/** The axis title of a series: the chart's own "Y label", else the default for the column. */
export const axisTitle = (spec: Pick<ChartDoc, 'yLabel'>, s: ChartSeries): string =>
  spec.yLabel?.trim() || s.label || seriesLabel(s)

const emptyOutcome = (): CompareOutcome => ({ rows: [], notes: [], dropped: [], excluded: [] })

/** The keyword / tag name behind a pairing key. */
const pairNameOf = (key: string): string =>
  key.startsWith('kw:') ? key.slice(3) : key.startsWith('tag:') ? key.slice(4) : key

/** Every test of one series, with what was left out and why (empty when statistics are off). */
export function seriesAnalysis(spec: ChartDoc, s: ChartSeries): CompareOutcome {
  if (!spec.stats) return emptyOutcome()
  const control = s.groups.findIndex((g) => g.key === spec.control)
  return compareGroupsFull(
    s.groups.map((g) => ({
      key: g.key,
      name: g.name,
      values: g.points.map((p) => p.value),
      labels: g.points.map((p) => p.label),
      ...(spec.pairBy ? { pairs: g.points.map((p) => p.pair) } : {}),
      ...(spec.factor2 ? { levels: g.points.map((p) => p.level) } : {}),
    })),
    {
      family: spec.test ?? 'parametric',
      adjust: spec.adjust ?? 'bh',
      paired: !!spec.pairBy,
      pairing: spec.pairAverage ? 'average' : 'strict',
      pairName: spec.pairBy ? pairNameOf(spec.pairBy) : 'key',
      ...(control >= 0 ? { control } : {}),
      ...(spec.factor2
        ? {
            twoWay: {
              nameA: spec.groupBy === 'group' ? 'Group' : pairNameOf(spec.groupBy),
              nameB: pairNameOf(spec.factor2),
            },
          }
        : {}),
    },
  )
}

/** The comparison rows of a series (see `seriesAnalysis`). */
export const seriesComparisons = (spec: ChartDoc, s: ChartSeries): ComparisonRow[] =>
  seriesAnalysis(spec, s).rows

/** Brackets are all drawn up to this many comparisons; beyond it only the significant ones. */
export const MAX_ALL_BRACKETS = 6
/** More groups than this: brackets for the significant pairs only, whatever the settings say. */
export const MAX_GROUPS_ALL = 10

/** The p a bracket shows: adjusted when more than two groups, else raw. */
export const bracketP = (r: ComparisonRow): number => (Number.isFinite(r.adj) ? r.adj : r.p)

/** Id of a compared pair in `ChartDoc.pairsShown`. */
export const pairId = (a: string, b: string): string => `${a}|${b}`

/** The comparisons that get a bracket, from the chart's settings. */
export function bracketRows(
  spec: Pick<ChartDoc, 'pairsShown' | 'hideNs'>,
  rows: ComparisonRow[],
  groups: Pick<ChartGroup, 'key'>[],
): { rows: ComparisonRow[]; limited: boolean } {
  const all = rows.filter((r) => r.bracket && !r.omnibus && Number.isFinite(bracketP(r)))
  const sig = (r: ComparisonRow) => bracketP(r) < 0.05
  const limited = groups.length > MAX_GROUPS_ALL
  let out: ComparisonRow[]
  if (limited) out = all.filter(sig)
  else if (spec.pairsShown) {
    const want = new Set(spec.pairsShown)
    out = all.filter((r) => {
      const a = groups[r.a]?.key ?? ''
      const b = groups[r.b]?.key ?? ''
      return want.has(pairId(a, b)) || want.has(pairId(b, a))
    })
  } else out = all.length <= MAX_ALL_BRACKETS ? all : all.filter(sig)
  if (spec.hideNs) out = out.filter(sig)
  return { rows: out, limited }
}

/** Text of a bracket: stars, the p value, or both. */
export function bracketLabel(p: number, mode: ChartDoc['bracketText']): string {
  if (mode === 'p') return bracketPText(p)
  if (mode === 'both') return `${stars(p)} ${bracketPText(p)}`
  return stars(p)
}

function niceStep(raw: number): number {
  const e = 10 ** Math.floor(Math.log10(raw))
  const f = raw / e
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * e
}

export interface Axis {
  lo: number
  hi: number
  ticks: number[]
  log: boolean
}

/** Linear axis with nice ticks over [lo, hi] (extended to tick marks), about `target` intervals. */
export function linearAxis(
  lo: number,
  hi: number,
  fromZero: boolean,
  cap?: number,
  target = 5,
): Axis {
  if (!(hi > lo)) {
    const c = Number.isFinite(lo) ? lo : 0
    lo = c - 1
    hi = c + 1
  }
  if (fromZero && lo > 0) lo = 0
  const step = niceStep((hi - lo) / target)
  let a = Math.floor(lo / step + 1e-9) * step
  let b = Math.ceil(hi / step - 1e-9) * step
  if (cap !== undefined && hi <= cap + 1e-9) b = Math.min(b, cap)
  if (fromZero && lo >= 0) a = 0
  const ticks: number[] = []
  for (let v = a; v <= b + step * 1e-6; v += step) ticks.push(Number(v.toPrecision(12)))
  return { lo: a, hi: b, ticks, log: false }
}

/** Log10 axis from the decade below `lo` to the decade above `hi` (both > 0). */
export function logAxis(lo: number, hi: number): Axis {
  let a = Math.floor(Math.log10(lo) + 1e-9)
  let b = Math.ceil(Math.log10(hi) - 1e-9)
  if (b <= a) b = a + 1
  if (b - a > 12) a = b - 12
  const ticks: number[] = []
  for (let e = a; e <= b; e++) ticks.push(10 ** e)
  return { lo: 10 ** a, hi: 10 ** b, ticks, log: true }
}

const SUPS = '⁰¹²³⁴⁵⁶⁷⁸⁹'
const sup = (n: number) =>
  `${n < 0 ? '⁻' : ''}${[...String(Math.abs(n))].map((d) => SUPS[Number(d)]).join('')}`

function tickText(v: number, log: boolean): string {
  if (log) {
    const e = Math.round(Math.log10(v))
    return e >= 0 && e <= 3 ? String(10 ** e) : `10${sup(e)}`
  }
  if (v === 0) return '0'
  return Math.abs(v) >= 1e6 || Math.abs(v) < 1e-3
    ? v.toExponential(1).replace('e+', 'e')
    : String(Number(v.toPrecision(6)))
}

const channel = (v: number) => {
  const c = v / 255
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

/**
 * Stroke for a mark filled with `hex` at low opacity: the colour darkened until it has at least
 * 3:1 contrast against white, so pale colours (sky blue, yellow) still show their outline.
 */
export function strokeColor(hex: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) return hex
  let rgb = [0, 2, 4].map((i) => Number.parseInt((m[1] as string).slice(i, i + 2), 16))
  for (let n = 0; n < 20; n++) {
    const l =
      0.2126 * channel(rgb[0] as number) +
      0.7152 * channel(rgb[1] as number) +
      0.0722 * channel(rgb[2] as number)
    if (1.05 / (l + 0.05) >= 3.2) break
    rgb = rgb.map((v) => Math.round(v * 0.9))
  }
  return `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

/** Estimated text width (points) for layout; label placement does not need exact metrics. */
const textW = (s: string, size: number) => s.length * size * 0.56

/**
 * Text that fits `maxW` without losing a character: word-wrapped onto up to `maxLines` lines, and
 * a little smaller when a word is still too long (down to half the size, then it just wraps).
 */
function fitLines(
  text: string,
  maxW: number,
  size: number,
  maxLines = 3,
): { lines: string[]; size: number } {
  let s = size
  for (;;) {
    const lines = wrap(text, maxW, s)
    const widest = Math.max(...lines.map((l) => textW(l, s)))
    if ((widest <= maxW && lines.length <= maxLines) || s <= size * 0.5) return { lines, size: s }
    s = Math.max(size * 0.5, s * 0.92)
  }
}

/** Font size at which `text` fits on one line `maxW` points wide (never larger than `size`). */
const fitSize = (text: string, maxW: number, size: number): number =>
  Math.min(size, (size * maxW) / Math.max(1, textW(text, size)))

/** Greedy word wrap to `maxW` points (an over-long word stays whole on its line). */
function wrap(text: string, maxW: number, size: number): string[] {
  const lines: string[] = []
  let cur = ''
  for (const w of text.split(/\s+/)) {
    const next = cur ? `${cur} ${w}` : w
    if (cur && textW(next, size) > maxW) {
      lines.push(cur)
      cur = w
    } else cur = next
  }
  if (cur) lines.push(cur)
  return lines
}

/** Deterministic spread in (-0.5, 0.5) so a chart renders identically every time. */
const jitterAt = (i: number): number => ((i * 0.6180339887 + 0.17) % 1) - 0.5

interface PanelBox {
  x: number
  y: number
  w: number
  h: number
}

interface Shown {
  group: ChartGroup
  series: ChartSeries
  /** Position along the x axis (group slot, then series within it). */
  pos: number
  gi: number
  si: number
  color: string
  marker: ChartMarker
  points: ChartPoint[]
  /** Log axis: values at or below 0, drawn hollow at the axis floor. */
  floor: ChartPoint[]
  sum: Summary
  /** Drawn as a box although the chart asks for a violin (too few values). */
  asBox: boolean
}

/** Marker of `shape` centred on (x, y) with radius r; `title` becomes its tooltip. */
function mark(
  shape: ChartMarker,
  x: number,
  y: number,
  r: number,
  o: {
    fill: string
    stroke: string
    sw: number
    attrs: string
    strokeOpacity?: number
    title?: string
  },
): string {
  const common = `${o.attrs} fill="${esc(o.fill)}" stroke="${esc(o.stroke)}" stroke-width="${n2(o.sw)}"${o.strokeOpacity !== undefined ? ` stroke-opacity="${o.strokeOpacity}"` : ''}`
  const body = (tag: string, geometry: string) =>
    o.title === undefined
      ? `<${tag} ${geometry} ${common}/>`
      : `<${tag} ${geometry} ${common}><title>${esc(o.title)}</title></${tag}>`
  if (shape === 'square')
    return body(
      'rect',
      `x="${n2(x - r * 0.9)}" y="${n2(y - r * 0.9)}" width="${n2(r * 1.8)}" height="${n2(r * 1.8)}"`,
    )
  if (shape === 'triangle')
    return body(
      'path',
      `d="M${n2(x)} ${n2(y - r * 1.15)} L${n2(x + r * 1.05)} ${n2(y + r * 0.8)} L${n2(x - r * 1.05)} ${n2(y + r * 0.8)} Z"`,
    )
  if (shape === 'diamond')
    return body(
      'path',
      `d="M${n2(x)} ${n2(y - r * 1.25)} L${n2(x + r * 1.25)} ${n2(y)} L${n2(x)} ${n2(y + r * 1.25)} L${n2(x - r * 1.25)} ${n2(y)} Z"`,
    )
  return body('circle', `cx="${n2(x)}" cy="${n2(y)}" r="${n2(r)}"`)
}

/** What a panel reports besides its marks (the figure puts it in the notes). */
interface PanelReport {
  notes: string[]
}

/** Colours of the series when several columns share one axis (Okabe-Ito). */
const SERIES_COLORS = [
  '#0072B2',
  '#D55E00',
  '#009E73',
  '#CC79A7',
  '#E69F00',
  '#56B4E9',
  '#F0E442',
  '#7F7F7F',
]

function panelSvg(
  spec: ChartDoc,
  sers: ChartSeries[],
  analyses: CompareOutcome[],
  box: PanelBox,
  st: ChartStyle,
  fs: number,
  report: PanelReport,
): string {
  const kind = spec.kind
  const k = fs / 8
  const log = !!spec.log
  const err = spec.error ?? 'sd'
  const meanErr = spec.meanError ?? 'none'
  const overlay = kind === 'strip' || kind === 'paired' || spec.points !== false
  const grouped = sers.length > 1
  const nS = sers.length
  const base = sers[0] as ChartSeries
  const nG = base.groups.length
  const grid = spec.grid !== false
  const ax = fs * 1.1

  const shown: Shown[] = []
  const seriesColor = (si: number) =>
    safeColor(
      spec.palette?.length ? spec.palette[si % spec.palette.length] : undefined,
      SERIES_COLORS[si % SERIES_COLORS.length] as string,
    )
  for (const [si, s] of sers.entries())
    for (const [gi, group] of s.groups.entries()) {
      const points = log ? group.points.filter((p) => p.value > 0) : group.points
      const floor = log ? group.points.filter((p) => !(p.value > 0)) : []
      const sum = summarize(points.map((p) => p.value))
      const asBox = kind === 'violin' && sum.n < 4
      shown.push({
        group,
        series: s,
        pos: gi * nS + si,
        gi,
        si,
        color: grouped ? seriesColor(si) : group.color,
        marker: grouped ? 'circle' : (group.marker ?? 'circle'),
        points,
        floor,
        sum,
        asBox,
      })
    }
  if (asBoxNames(shown).length)
    report.notes.push(`Violin needs n ≥ 4: ${asBoxNames(shown).join(', ')} drawn as a box`)

  // value extent (points, whiskers, bar tops and error bars)
  const vals: number[] = []
  for (const g of shown) {
    for (const p of g.points) vals.push(p.value)
    const drawsBar = kind === 'bar'
    const drawsErr = (kind === 'strip' || kind === 'paired') && meanErr !== 'none'
    if ((drawsBar || drawsErr) && g.sum.n > 0) {
      const e = (drawsBar ? err : meanErr) === 'sem' ? g.sum.sem : g.sum.sd
      vals.push(g.sum.mean + (Number.isFinite(e) ? e : 0))
      if (!log) vals.push(g.sum.mean - (Number.isFinite(e) ? e : 0))
    }
  }
  const finite = vals.filter(Number.isFinite)
  const positive = finite.filter((v) => v > 0)
  const noPositive = log && positive.length === 0
  const lo = finite.length ? Math.min(...finite) : 0
  const hi = finite.length ? Math.max(...finite) : 1
  const pctLike = base.unit === '%' || base.unit === 'events'
  const target = Math.max(3, Math.min(8, Math.floor((box.h * 0.6) / (fs * 2.6))))
  const room = (hi - lo || Math.abs(hi) || 1) * 0.05
  const axis = log
    ? logAxis(positive.length ? Math.min(...positive) : 1, positive.length ? hi : 10)
    : linearAxis(
        kind === 'bar' || pctLike ? Math.min(lo, 0) : lo - room,
        hi + room,
        kind === 'bar' || pctLike,
        base.unit === '%' ? 100 : undefined,
        target,
      )
  // an explicit range replaces the automatic ends
  const yMin = spec.yMin
  const yMax = spec.yMax
  if (yMin !== undefined && Number.isFinite(yMin) && (log ? yMin > 0 : true)) {
    axis.lo = yMin
    axis.ticks = axis.ticks.filter((t) => t >= yMin - 1e-9 * Math.abs(yMin))
  }
  if (yMax !== undefined && Number.isFinite(yMax) && yMax > axis.lo) {
    axis.hi = yMax
    axis.ticks = axis.ticks.filter((t) => t <= yMax + 1e-9 * Math.abs(yMax))
  }
  if (axis.hi <= axis.lo) axis.hi = axis.lo + 1
  if (!log && (yMin !== undefined || yMax !== undefined)) {
    // ticks across the explicit range
    const stepT = niceStep((axis.hi - axis.lo) / target)
    const t0 = Math.ceil(axis.lo / stepT - 1e-9)
    axis.ticks = []
    for (let v = t0 * stepT; v <= axis.hi + stepT * 1e-6; v += stepT)
      axis.ticks.push(Number(v.toPrecision(12)))
  }
  if (axis.ticks.length < 2) axis.ticks = [axis.lo, axis.hi]

  // brackets (series by series; one series per panel unless grouped)
  const levels: number[][] = []
  const placed: { r: ComparisonRow; a: number; b: number; lv: number; si: number }[] = []
  for (const [si, s] of sers.entries()) {
    const sel = bracketRows(spec, analyses[si]?.rows ?? [], s.groups)
    if (sel.limited)
      report.notes.push(
        `${nG} groups: only the significant comparisons are drawn as brackets (all are in the table)`,
      )
    for (const r of sel.rows) {
      const pa = r.a * nS + si
      const pb = r.b * nS + si
      placed.push({ r, a: Math.min(pa, pb), b: Math.max(pa, pb), lv: 0, si })
    }
  }
  placed.sort((p, q) => p.b - p.a - (q.b - q.a) || p.a - q.a)
  for (const it of placed) {
    let lv = 0
    // a bracket sits on the lowest level whose spans do not overlap it
    while (
      levels[lv]?.some((kk) => {
        const [ka, kb] = [kk >> 8, kk & 255]
        return !(it.b < ka || it.a > kb)
      })
    )
      lv++
    levels[lv] ??= []
    levels[lv]?.push((it.a << 8) | it.b)
    it.lv = lv
  }
  const omni = !grouped
    ? analyses[0]?.rows.find((r) => r.omnibus && !r.test.startsWith('Two-way'))
    : undefined
  const step = fs * 2.1
  const topNote = omni ? fs * 1.7 : 0
  // the lowest bracket row stands clear of the top gridline
  const bracketRoom = placed.length ? levels.length * step + 6.5 * k : 0

  // margins
  const maxTick = Math.max(...axis.ticks.map((t) => textW(tickText(t, axis.log), fs)), fs)
  const right = 6 * k
  const top = 6 * k + topNote + bracketRoom
  const nSlots = Math.max(1, nG)
  const names = base.groups.map((g) => g.name)
  const left0 = ax * 1.6 + maxTick + 8 * k
  const slot0 = (box.w - left0 - right) / nSlots
  const rotate = names.some((n) => textW(n, fs) > slot0 - 4 * k)
  const nLabel = (g: ChartGroup) => `n=${g.points.length}`
  const longest = Math.max(...base.groups.map((g) => textW(`${g.name} (${nLabel(g)})`, fs)), 0)
  const bottom = rotate
    ? Math.min(longest * 0.72 + 8 * k, box.h * 0.4)
    : fs * (grouped ? 1.9 : 2.9) + 5 * k
  const ph = box.h - top - bottom
  // the axis title wraps (or shrinks) to the plot height, and the margin grows with its lines
  const label = grouped ? spec.yLabel?.trim() || sharedLabel(sers) : axisTitle(spec, base)
  const title = fitLines(label, Math.max(ax * 2, ph) * 0.97, ax)
  const lineH = title.size * 1.1
  const left = ax * 1.6 + (title.lines.length - 1) * lineH + maxTick + 8 * k
  const pw = box.w - left - right
  const px = box.x + left
  const py = box.y + top
  const slot = pw / nSlots
  const sub = slot / nS
  const y = (v: number) => {
    const t = axis.log
      ? (Math.log10(Math.max(v, axis.lo)) - Math.log10(axis.lo)) /
        (Math.log10(axis.hi) - Math.log10(axis.lo))
      : (v - axis.lo) / (axis.hi - axis.lo)
    return py + ph - Math.max(0, Math.min(1, t)) * ph
  }
  const cxPos = (pos: number) => px + sub * (pos + 0.5)
  const ink = st.ink
  const out: string[] = []
  const line = (x1: number, y1: number, x2: number, y2: number, w = 1, extra = '', col = ink) =>
    `<line x1="${n2(x1)}" y1="${n2(y1)}" x2="${n2(x2)}" y2="${n2(y2)}" stroke="${col}" stroke-width="${n2(w)}"${extra}/>`

  // grid, ticks, frame
  for (const t of axis.ticks) {
    const yy = y(t)
    if (grid) out.push(line(px, yy, px + pw, yy, 0.5 * k, ' stroke-opacity="0.12"'))
    out.push(line(px - 3 * k, yy, px, yy, 0.8 * k))
    out.push(
      `<text x="${n2(px - 5 * k)}" y="${n2(yy + fs * 0.35)}" font-size="${n2(fs)}" text-anchor="end" fill="${ink}">${labelTspans(tickText(t, axis.log), fs)}</text>`,
    )
  }
  out.push(line(px, py, px, py + ph, 0.9 * k))
  out.push(line(px, py + ph, px + pw, py + ph, 0.9 * k))

  // axis title (rotated), wrapped onto as many lines as the plot height needs
  out.push(
    `<text data-testid="chart-ylabel" transform="translate(${n2(box.x + ax * 0.95)} ${n2(py + ph / 2)}) rotate(-90)" font-size="${n2(title.size)}" text-anchor="middle" fill="${ink}"><title>${esc(label)}</title>${title.lines
      .map((l, i) => `<tspan x="0" y="${n2(i * lineH)}">${labelTspans(l, title.size)}</tspan>`)
      .join('')}</text>`,
  )

  // marks
  const half = Math.min(sub * 0.3, 4.25 * fs)
  const dot = Math.max(1.8 * k, Math.min(2.8 * k, sub / 14))
  const maxDensity = (() => {
    if (kind !== 'violin') return 1
    let m = 0
    for (const g of shown)
      if (!g.asBox && g.points.length > 1) {
        const v = g.points.map((p) => p.value)
        m = Math.max(m, ...kde(v, grid2(g.sum.min, g.sum.max, 40)))
      }
    return m || 1
  })()
  const errOf = (g: Shown, which: 'sd' | 'sem') => {
    const e = which === 'sem' ? g.sum.sem : g.sum.sd
    return Number.isFinite(e) ? e : 0
  }
  const drawBox = (g: Shown, x0: number): string[] => {
    const c = g.color
    const sc = strokeColor(c)
    return [
      `<rect x="${n2(x0 - half)}" y="${n2(y(g.sum.q3))}" width="${n2(half * 2)}" height="${n2(Math.max(0.5, y(g.sum.q1) - y(g.sum.q3)))}" fill="${c}" fill-opacity="0.25" stroke="${sc}" stroke-width="${n2(1.1 * k)}"/>`,
      line(x0 - half, y(g.sum.median), x0 + half, y(g.sum.median), 2 * k, '', sc),
      line(x0, y(g.sum.q3), x0, y(g.sum.whiskerHi), 1.1 * k, '', sc),
      line(x0, y(g.sum.q1), x0, y(g.sum.whiskerLo), 1.1 * k, '', sc),
      line(x0 - half / 2, y(g.sum.whiskerHi), x0 + half / 2, y(g.sum.whiskerHi), 1.1 * k, '', sc),
      line(x0 - half / 2, y(g.sum.whiskerLo), x0 + half / 2, y(g.sum.whiskerLo), 1.1 * k, '', sc),
    ]
  }
  const drawErr = (x0: number, m: number, e: number, col: string): string[] => {
    if (!(e > 0)) return []
    const up = y(m + e)
    const dn = y(axis.log ? Math.max(m - e, axis.lo) : m - e)
    return [
      line(x0, up, x0, dn, 1.1 * k, '', col),
      line(x0 - half / 2, up, x0 + half / 2, up, 1.1 * k, '', col),
      line(x0 - half / 2, dn, x0 + half / 2, dn, 1.1 * k, '', col),
    ]
  }
  // paired kind: one dot per pairing key and group, joined across the groups
  const pairedXY = new Map<string, { x: number; y: number }[]>()
  const pairInfo = kind === 'paired' && spec.pairBy ? pairedPoints(spec) : null
  for (const g of shown) {
    const c = g.color
    const x0 = cxPos(g.pos)
    const n = g.sum.n
    const gOut: string[] = []
    if (n > 0) {
      const kd = g.asBox ? 'box' : kind
      if (kd === 'box') {
        gOut.push(...drawBox(g, x0))
      } else if (kd === 'bar') {
        const e = errOf(g, err)
        const topY = y(g.sum.mean)
        const baseY = y(axis.log ? axis.lo : Math.max(axis.lo, Math.min(0, axis.hi)))
        gOut.push(
          `<rect x="${n2(x0 - half)}" y="${n2(Math.min(topY, baseY))}" width="${n2(half * 2)}" height="${n2(Math.abs(baseY - topY))}" fill="${c}" fill-opacity="0.4" stroke="${strokeColor(c)}" stroke-width="${n2(1.1 * k)}"/>`,
          ...drawErr(x0, g.sum.mean, e, ink),
        )
      } else if (kd === 'violin' && n > 1 && g.sum.max > g.sum.min) {
        const ys = grid2(g.sum.min, g.sum.max, 40)
        const d = kde(
          g.points.map((p) => p.value),
          ys,
        )
        const w = sub * 0.42
        const rightSide = ys.map(
          (v, i) => `${n2(x0 + ((d[i] as number) / maxDensity) * w)},${n2(y(v))}`,
        )
        const leftSide = ys
          .map((v, i) => `${n2(x0 - ((d[i] as number) / maxDensity) * w)},${n2(y(v))}`)
          .reverse()
        gOut.push(
          `<polygon points="${[...rightSide, ...leftSide].join(' ')}" fill="${c}" fill-opacity="0.25" stroke="${strokeColor(c)}" stroke-width="${n2(1.1 * k)}"/>`,
          line(
            x0 - half * 0.7,
            y(g.sum.median),
            x0 + half * 0.7,
            y(g.sum.median),
            1.8 * k,
            '',
            strokeColor(c),
          ),
        )
      } else if (kd === 'strip' || kd === 'paired') {
        gOut.push(line(x0 - half, y(g.sum.mean), x0 + half, y(g.sum.mean), 1.4 * k))
        if (meanErr !== 'none') gOut.push(...drawErr(x0, g.sum.mean, errOf(g, meanErr), ink))
      }
      if (kd === 'box') {
        for (const o of g.sum.outliers)
          gOut.push(
            `<circle data-outlier="1" cx="${n2(x0)}" cy="${n2(y(o))}" r="${n2(dot)}" fill="none" stroke="${strokeColor(c)}" stroke-width="${n2(1.1 * k)}"/>`,
          )
      }
      if (overlay) {
        const spread = kd === 'strip' ? half * 1.7 : kd === 'violin' ? half * 1.2 : half * 1.3
        const skip = kd === 'box' ? new Set(g.sum.outliers) : null
        if (kind === 'paired') {
          const dots: PairedDot[] = pairInfo
            ? pairInfo.dots(g.points)
            : g.points.map((p) => ({ p, label: p.label }))
          for (const d of dots) {
            const yy = y(d.p.value)
            if (d.key) {
              const arr = pairedXY.get(d.key) ?? []
              arr[g.gi] = { x: x0, y: yy }
              pairedXY.set(d.key, arr)
            }
            gOut.push(
              mark(g.marker, x0, yy, dot, {
                fill: c,
                stroke: ink,
                sw: 0.4 * k,
                attrs: 'data-point="1"',
                strokeOpacity: 0.55,
                title: `${d.label}: ${tickText(d.p.value, false)}`,
              }),
            )
          }
        } else
          for (const [pi, p] of g.points.entries()) {
            // an outlier is already drawn as a ring
            if (skip?.has(p.value)) continue
            gOut.push(
              mark(g.marker, x0 + jitterAt(pi) * spread, y(p.value), dot, {
                fill: c,
                stroke: ink,
                sw: 0.4 * k,
                attrs: 'data-point="1"',
                strokeOpacity: 0.55,
                title: `${p.label}: ${tickText(p.value, false)}`,
              }),
            )
          }
      }
    }
    if (g.floor.length) {
      const spread = kind === 'strip' ? half * 1.7 : half * 1.3
      for (const [pi, p] of g.floor.entries())
        gOut.push(
          mark(g.marker, x0 + jitterAt(pi) * spread, py + ph, dot, {
            fill: 'none',
            stroke: c,
            sw: 1.1 * k,
            attrs: 'data-floor="1"',
            title: `${p.label}: ${tickText(p.value, false)} (at or below 0, shown at the floor)`,
          }),
        )
    }
    out.push(
      `<g data-group="${esc(g.group.name)}"${grouped ? ` data-series="${esc(g.series.id)}"` : ''}>${gOut.join('')}</g>`,
    )
  }
  // lines joining the paired dots, under the dots' own group (drawn after, with low opacity)
  if (pairedXY.size > 0) {
    const ls: string[] = []
    for (const [key, arr] of pairedXY)
      for (let gi = 0; gi + 1 < arr.length; gi++) {
        const a = arr[gi]
        const b = arr[gi + 1]
        if (a && b)
          ls.push(
            `<line data-pair-line="${esc(key)}" x1="${n2(a.x)}" y1="${n2(a.y)}" x2="${n2(b.x)}" y2="${n2(b.y)}" stroke="${ink}" stroke-opacity="0.55" stroke-width="${n2(0.7 * k)}"/>`,
          )
      }
    // insert before the first group so the dots sit on top of the lines
    const at = out.findIndex((s) => s.startsWith('<g data-group'))
    out.splice(at < 0 ? out.length : at, 0, `<g data-testid="pair-lines">${ls.join('')}</g>`)
  }

  // category labels: group names under the slot (and n unless several series share the slot)
  for (const [gi, g] of base.groups.entries()) {
    const x0 = px + slot * (gi + 0.5)
    const nn = nLabel(g)
    if (rotate) {
      const text = `${g.name}${grouped ? '' : ` (${nn})`}`
      const lfs = fitSize(text, Math.max(fs * 2, (bottom - 8 * k) / 0.72), fs)
      out.push(
        `<text transform="translate(${n2(x0 + fs * 0.3)} ${n2(py + ph + 7 * k)}) rotate(-40)" font-size="${n2(lfs)}" text-anchor="end" fill="${ink}">${esc(text)}</text>`,
      )
    } else {
      out.push(
        `<text x="${n2(x0)}" y="${n2(py + ph + fs + 3 * k)}" font-size="${n2(fs)}" text-anchor="middle" fill="${ink}">${esc(g.name)}</text>`,
      )
      if (!grouped)
        out.push(
          `<text data-testid="chart-n" x="${n2(x0)}" y="${n2(py + ph + fs * 2.2 + 3 * k)}" font-size="${n2(fs * 0.9)}" text-anchor="middle" fill="${ink}" fill-opacity="0.6">${nn}</text>`,
        )
    }
  }

  if (noPositive)
    out.push(
      `<text data-testid="chart-floor-note" x="${n2(px + pw / 2)}" y="${n2(py + ph / 2)}" font-size="${n2(fs)}" text-anchor="middle" fill="${ink}" fill-opacity="0.75">${esc(`No positive values: ${finiteCount(shown)} value${finiteCount(shown) === 1 ? '' : 's'} ≤ 0 cannot be drawn on a log axis`)}</text>`,
    )
  else {
    const nFloor = shown.reduce((a, g) => a + g.floor.length, 0)
    if (nFloor)
      out.push(
        `<text data-testid="chart-floor-note" x="${n2(px + pw - 3 * k)}" y="${n2(py + fs)}" font-size="${n2(fs * 0.9)}" text-anchor="end" fill="${ink}" fill-opacity="0.7">${esc(`${nFloor} value${nFloor === 1 ? '' : 's'} ≤ 0 shown at the floor`)}</text>`,
      )
  }

  // omnibus note and brackets, above the plot area
  if (omni) {
    const text = `${omni.test.replace('(Greenhouse-Geisser)', '(GG)')}: p = ${formatP(omni.p)}`
    out.push(
      `<text x="${n2(px)}" y="${n2(box.y + 6 * k + fs)}" font-size="${n2(fitSize(text, pw, fs))}" fill="${ink}" fill-opacity="0.8" data-testid="chart-omnibus"><title>${esc(rowTip(omni))}</title>${esc(text)}</text>`,
    )
  }
  for (const it of placed) {
    const yy = py - 5.5 * k - it.lv * step
    const x1 = cxPos(it.a)
    const x2 = cxPos(it.b)
    const p = bracketP(it.r)
    const mode = spec.bracketText ?? 'stars'
    const text = bracketLabel(p, mode)
    const col = grouped ? seriesColor(it.si) : ink
    const size = mode === 'stars' ? (text === 'ns' ? fs : fs * 1.3) : fs * 0.95
    out.push(
      `<g data-testid="chart-bracket" data-stars="${stars(p)}" data-p="${esc(bracketPText(p))}"><title>${esc(rowTip(it.r))}</title>` +
        `<path d="M${n2(x1)} ${n2(yy + 3.5 * k)} L${n2(x1)} ${n2(yy)} L${n2(x2)} ${n2(yy)} L${n2(x2)} ${n2(yy + 3.5 * k)}" fill="none" stroke="${col}" stroke-width="${n2(0.9 * k)}"/>` +
        `<text x="${n2((x1 + x2) / 2)}" y="${n2(yy - 1.5 * k)}" font-size="${n2(size)}" text-anchor="middle" fill="${ink}">${esc(text)}</text></g>`,
    )
  }
  return `<g>${out.join('')}</g>`
}

const asBoxNames = (shown: Shown[]): string[] => [
  ...new Set(shown.filter((g) => g.asBox && g.sum.n > 0).map((g) => g.group.name)),
]
const finiteCount = (shown: Shown[]): number => shown.reduce((a, g) => a + g.floor.length, 0)

/** Axis title of several series on one axis: their common statistic, else "Value". */
function sharedLabel(sers: ChartSeries[]): string {
  const units = new Set(sers.map((s) => s.unitText ?? s.label ?? s.title))
  const norm = sers.find((s) => s.normalized)?.normalized
  const base = units.size === 1 ? ([...units][0] as string) : 'Value'
  return norm ? `${base}, ${norm}` : base
}

/**
 * Dots of the paired kind. Strict: a key with one sample in the group is a dot that gets joined
 * to the same key in the next group; a key with several samples is plotted without a line.
 * Average: one dot per key, the mean of its samples.
 */
interface PairedDot {
  p: ChartPoint
  label: string
  key?: string
}

function pairedPoints(spec: ChartDoc) {
  const avg = !!spec.pairAverage
  return {
    dots(points: ChartPoint[]): PairedDot[] {
      const by = new Map<string, ChartPoint[]>()
      for (const p of points) {
        const key = p.pair?.trim()
        if (key) by.set(key, [...(by.get(key) ?? []), p])
      }
      const out: PairedDot[] = []
      for (const p of points) {
        const key = p.pair?.trim()
        if (!key) {
          out.push({ p, label: p.label })
          continue
        }
        const group = by.get(key) as ChartPoint[]
        if (avg) {
          if (group[0] === p)
            out.push({
              p: { ...p, value: mean(group.map((q) => q.value)) },
              label: group.length > 1 ? `${key} (mean of ${group.length})` : p.label,
              key,
            })
        } else out.push(group.length === 1 ? { p, label: p.label, key } : { p, label: p.label })
      }
      return out
    },
  }
}

const grid2 = (a: number, b: number, n: number): number[] =>
  Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n)

/** Tooltip text of one comparison. */
export function rowTip(r: ComparisonRow): string {
  const stat = Number.isFinite(r.statistic)
    ? `, statistic = ${Number(r.statistic.toPrecision(4))}`
    : ''
  const df = r.df ? `, df = ${r.df}` : ''
  const adj =
    r.adj !== r.p && Number.isFinite(r.adj) && !r.omnibus
      ? `, adjusted p = ${formatP(r.adj)}${r.adjustment ? ` (${r.adjustment})` : ''}`
      : ''
  const who = r.omnibus ? r.nameA : `${r.nameA} vs ${r.nameB}`
  return `${who}: ${r.test}${stat}${df}, p = ${formatP(r.p)}${adj}`
}

/** Text alternative of the chart: a line per series with each group's n and median. */
export function chartSummary(data: ChartData): string {
  return data.series
    .map((s) => {
      const parts = s.groups.map((g) => {
        const m = summarize(g.points.map((p) => p.value))
        return `${g.name} n=${m.n}${m.n ? `, median ${Number(m.median.toPrecision(4))}` : ''}`
      })
      return `${seriesLabel(s)}: ${parts.join('; ')}`
    })
    .join('. ')
}

export interface ChartSize {
  width: number
  height: number
}

/** "1 sample has no value (ctrl_d3)": the samples a series could not plot. */
function missingNote(s: ChartSeries, many: boolean): string | null {
  const m = s.missing ?? []
  if (m.length === 0) return null
  const names = m.slice(0, 3).map((x) => x.label)
  const more = m.length > 3 ? `, +${m.length - 3} more` : ''
  const what = `${m.length} sample${m.length === 1 ? ' has' : 's have'} no value (${names.join(', ')}${more})`
  return many ? `${axisTitleShort(s)}: ${what}` : what
}
const axisTitleShort = (s: ChartSeries): string => s.unitText ?? s.label ?? s.title

/**
 * The chart as an SVG string. Without `size` it is the figure itself: the chart's width and height
 * in mm (`width="90mm"`, viewBox in points). With `size` (a layout item's box in points) the same
 * drawing is fitted to that box, the font sizes staying the chart's.
 */
export function renderChartSvg(
  spec: ChartDoc,
  data: ChartData,
  size?: ChartSize,
  style: Partial<ChartStyle> = {},
): string {
  const st: ChartStyle = { ...DEFAULT_CHART_STYLE, ...style }
  const fig = figureOf(spec)
  const width = size?.width ?? fig.width
  const height = size?.height ?? fig.height
  const fs = fig.fontPt
  const k = fs / 8
  const many = data.series.length > 1
  const grouped = spec.layout === 'grouped' && many
  const analyses = data.series.map((s) => seriesAnalysis(spec, s))

  // notes and legend under the plots
  const notes: { text: string; id?: string }[] = []
  for (const [i, a] of analyses.entries()) {
    const tag = many ? `${axisTitleShort(data.series[i] as ChartSeries)}: ` : ''
    if (a.error) notes.push({ text: `${tag}${a.error}`, id: 'chart-pair-error' })
    for (const n of a.notes) notes.push({ text: `${tag}${n}` })
  }
  const s0 = data.series[0]
  if (spec.kind === 'paired' && spec.pairBy && !spec.stats && s0) {
    // no tests, but the lines still need a one-to-one key
    const al = alignPairs(
      s0.groups.map((g) => ({
        name: g.name,
        values: g.points.map((p) => p.value),
        pairs: g.points.map((p) => p.pair),
        labels: g.points.map((p) => p.label),
      })),
      spec.pairAverage ? 'average' : 'strict',
      pairNameOf(spec.pairBy),
    )
    if (al.error) notes.push({ text: al.error, id: 'chart-pair-error' })
  }
  if (spec.kind === 'paired' && !spec.pairBy)
    notes.push({ text: 'Pick "Pair samples by" to join the paired dots' })
  for (const s of data.series) {
    const m = missingNote(s, many)
    if (m) notes.push({ text: m, id: 'chart-missing' })
  }
  const norm = data.series.find((s) => s.normalized)?.normalized
  if (norm) notes.push({ text: `Values as ${norm}` })

  const noteFs = fs * 0.85
  const maxW = width - 12 * k
  const legendOn = spec.legend ?? grouped
  const palette = (si: number) =>
    safeColor(
      spec.palette?.length ? spec.palette[si % spec.palette.length] : undefined,
      SERIES_COLORS[si % SERIES_COLORS.length] as string,
    )
  const legendItems: { name: string; color: string; marker: ChartMarker }[] = !legendOn
    ? []
    : grouped
      ? data.series.map((s, si) => ({
          name: s.title,
          color: palette(si),
          marker: 'circle' as ChartMarker,
        }))
      : (s0?.groups ?? []).map((g) => ({
          name: g.name,
          color: g.color,
          marker: g.marker ?? 'circle',
        }))
  const legendRows: (typeof legendItems)[] = []
  {
    let cur: typeof legendItems = []
    let w = 0
    for (const it of legendItems) {
      const iw = fs * 1.6 + textW(it.name, fs) + fs
      if (cur.length && w + iw > maxW) {
        legendRows.push(cur)
        cur = []
        w = 0
      }
      cur.push(it)
      w += iw
    }
    if (cur.length) legendRows.push(cur)
  }
  const legendH = legendRows.length ? legendRows.length * fs * 1.5 + 2 * k : 0
  const { cols, rows } = grouped ? { cols: 1, rows: 1 } : chartGrid(data.series.length, width, fs)
  const drawPanels = (plotH: number, report: PanelReport): string[] => {
    const pw = width / cols
    const ph = plotH / rows
    return grouped
      ? [panelSvg(spec, data.series, analyses, { x: 0, y: 0, w: width, h: plotH }, st, fs, report)]
      : data.series.map((s, i) =>
          panelSvg(
            spec,
            [s],
            [analyses[i] as CompareOutcome],
            { x: (i % cols) * pw, y: Math.floor(i / cols) * ph, w: pw, h: ph },
            st,
            fs,
            report,
          ),
        )
  }
  // the panels report remarks of their own (violin drawn as a box ...): draw once to learn them,
  // then again in the room the notes leave
  const wrapped = (list: { text: string; id?: string }[]) =>
    list.flatMap((n) =>
      wrap(n.text, maxW, noteFs).map((text, i) => ({
        text,
        full: i === 0 ? n.text : '',
        ...(n.id ? { id: n.id } : {}),
      })),
    )
  const heightOf = (lines: number) => (lines ? lines * noteFs * 1.3 + 2 * k : 0)
  const first: PanelReport = { notes: [] }
  drawPanels(height * 0.6, first)
  const allNotes = wrapped([...notes, ...[...new Set(first.notes)].map((text) => ({ text }))])
  const footerH = Math.min(heightOf(allNotes.length) + legendH, height * 0.45)
  const usedPlotH = height - footerH
  const svgPanels = drawPanels(usedPlotH, { notes: [] })

  // footer: legend row(s), then the notes
  const foot: string[] = []
  let fy = usedPlotH
  for (const row of legendRows) {
    fy += fs * 1.5
    let x = 6 * k
    for (const it of row) {
      foot.push(
        mark(it.marker, x + fs * 0.5, fy - fs * 0.35, fs * 0.33, {
          fill: it.color,
          stroke: st.ink,
          sw: 0.4 * k,
          attrs: 'data-legend="1"',
        }),
        `<text x="${n2(x + fs * 1.2)}" y="${n2(fy)}" font-size="${n2(fs)}" fill="${st.ink}">${esc(it.name)}</text>`,
      )
      x += fs * 1.6 + textW(it.name, fs) + fs
    }
  }
  if (legendRows.length) fy += 2 * k
  for (const l of allNotes) {
    fy += noteFs * 1.3
    foot.push(
      `<text data-testid="${l.id ?? 'chart-figure-note'}" x="${n2(6 * k)}" y="${n2(fy - noteFs * 0.25)}" font-size="${n2(noteFs)}" fill="${st.ink}" fill-opacity="0.8">${l.full ? `<title>${esc(l.full)}</title>` : ''}${esc(l.text)}</text>`,
    )
  }

  const desc = chartSummary(data)
  const empty =
    data.series.length === 0
      ? `<text x="${n2(width / 2)}" y="${n2(height / 2)}" font-size="${n2(fs * 1.1)}" text-anchor="middle" fill="${st.ink}">No data</text>`
      : ''
  const dims = size
    ? `width="${n2(width)}" height="${n2(height)}"`
    : `width="${n2(fig.widthMm)}mm" height="${n2(fig.heightMm)}mm"`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" ${dims} viewBox="0 0 ${n2(width)} ${n2(height)}" font-family="${esc(st.fontFamily)}" role="img" aria-label="${esc(spec.name || 'Chart')}">` +
    `<title>${esc(spec.name || 'Chart')}</title><desc>${esc(desc)}</desc>` +
    (st.paper ? `<rect width="${n2(width)}" height="${n2(height)}" fill="${st.paper}"/>` : '') +
    svgPanels.join('') +
    foot.join('') +
    empty +
    '</svg>'
  )
}
