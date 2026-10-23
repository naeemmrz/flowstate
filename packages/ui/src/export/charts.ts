import { type ChartDoc, DEFAULT_LAYOUT_STYLE } from '@flowstate/state'
import {
  type ComparisonRow,
  compareGroups,
  formatP,
  kde,
  type Summary,
  stars,
  summarize,
} from '../views/charts/stats'
import { esc, labelTspans, n2 } from './svgText'

/**
 * SVG renderer of statistics charts, shared by the Charts view and (later) layout pages:
 * `renderChartSvg(spec, data, size)` returns a self-contained SVG string in `size` units (points).
 * One panel per series (statistic column), one box / bar / strip / violin per group, optional
 * significance brackets from `compareGroups`.
 */

export interface ChartPoint {
  /** Sample id. */
  id: string
  label: string
  value: number
  /** Pairing key for paired tests. */
  pair?: string
}
export interface ChartGroup {
  name: string
  color: string
  points: ChartPoint[]
}
export interface ChartSeries {
  id: string
  /** Statistic name with its population, e.g. "CD4+ · % of parent". */
  title: string
  unit: '' | '%' | 'events'
  groups: ChartGroup[]
}
export interface ChartData {
  series: ChartSeries[]
}

export interface ChartStyle {
  fontFamily: string
  axisFont: number
  tickFont: number
  /** Text and line colour. */
  ink: string
  /** Background; null leaves the SVG transparent. */
  paper: string | null
}

export const DEFAULT_CHART_STYLE: ChartStyle = {
  fontFamily: DEFAULT_LAYOUT_STYLE.fontFamily,
  axisFont: DEFAULT_LAYOUT_STYLE.axisFont,
  tickFont: DEFAULT_LAYOUT_STYLE.tickFont,
  ink: '#1a1a1a',
  paper: '#ffffff',
}

/** Panels per row and rows for `n` series on a page `width` wide. */
export function chartGrid(n: number, width: number): { cols: number; rows: number } {
  const cols = Math.max(1, Math.min(n, 3, Math.floor(width / 300)))
  return { cols, rows: Math.max(1, Math.ceil(n / cols)) }
}

/** Axis label: the statistic name with its unit. */
export const seriesLabel = (s: Pick<ChartSeries, 'title' | 'unit'>): string =>
  s.unit && !s.title.includes(s.unit === '%' ? '%' : s.unit) ? `${s.title} (${s.unit})` : s.title

/** Groups of a series as the tests see them (every value; pairs from the pairing key). */
export function seriesComparisons(spec: ChartDoc, s: ChartSeries): ComparisonRow[] {
  if (!spec.stats) return []
  return compareGroups(
    s.groups.map((g) => ({
      name: g.name,
      values: g.points.map((p) => p.value),
      ...(spec.pairBy ? { pairs: g.points.map((p) => p.pair ?? p.id) } : {}),
    })),
    {
      family: spec.test ?? 'parametric',
      adjust: spec.adjust ?? 'bh',
      paired: !!spec.pairBy,
    },
  )
}

/** Brackets are all drawn up to this many comparisons; beyond it only the significant ones. */
export const MAX_ALL_BRACKETS = 6

/** The p a bracket shows: adjusted when more than two groups, else raw. */
export const bracketP = (r: ComparisonRow): number => (Number.isFinite(r.adj) ? r.adj : r.p)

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

/** Linear axis with nice ticks over [lo, hi] (extended to tick marks unless `exact`). */
export function linearAxis(lo: number, hi: number, fromZero: boolean, cap?: number): Axis {
  if (!(hi > lo)) {
    const c = Number.isFinite(lo) ? lo : 0
    lo = c - 1
    hi = c + 1
  }
  if (fromZero && lo > 0) lo = 0
  const step = niceStep((hi - lo) / 5)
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

/** Estimated text width (points) for layout; label placement does not need exact metrics. */
const textW = (s: string, size: number) => s.length * size * 0.56

function ellipsis(s: string, maxW: number, size: number): string {
  if (textW(s, size) <= maxW) return s
  const n = Math.max(1, Math.floor(maxW / (size * 0.56)) - 1)
  return `${s.slice(0, n)}…`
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
  index: number
  points: ChartPoint[]
  /** Log axis: values at or below 0, drawn hollow at the axis floor. */
  floor: ChartPoint[]
  sum: Summary
}

function panelSvg(
  spec: ChartDoc,
  s: ChartSeries,
  box: PanelBox,
  st: ChartStyle,
  rows: ComparisonRow[],
): string {
  const kind = spec.kind
  const log = !!spec.log
  const err = spec.error ?? 'sd'
  const overlay = kind === 'strip' || spec.points !== false
  const shown: Shown[] = s.groups.map((group, index) => {
    const points = log ? group.points.filter((p) => p.value > 0) : group.points
    const floor = log ? group.points.filter((p) => !(p.value > 0)) : []
    return { group, index, points, floor, sum: summarize(points.map((p) => p.value)) }
  })
  const label = seriesLabel(s)
  const fs = st.tickFont
  const ax = st.axisFont

  // value extent (points, whiskers, bar tops and error bars)
  const vals: number[] = []
  for (const g of shown) {
    for (const p of g.points) vals.push(p.value)
    if (kind === 'bar' && g.sum.n > 0) {
      const e = err === 'sem' ? g.sum.sem : g.sum.sd
      vals.push(g.sum.mean + (Number.isFinite(e) ? e : 0))
      const lowEnd = g.sum.mean - (Number.isFinite(e) ? e : 0)
      if (!log) vals.push(lowEnd)
    }
  }
  const finite = vals.filter(Number.isFinite)
  const lo = finite.length ? Math.min(...finite) : 0
  const hi = finite.length ? Math.max(...finite) : 1
  const pctLike = s.unit === '%' || s.unit === 'events'
  const axis = log
    ? logAxis(finite.length ? Math.min(...finite.filter((v) => v > 0)) || 1 : 1, Math.max(hi, 1e-9))
    : linearAxis(
        kind === 'bar' || pctLike ? Math.min(lo, 0) : lo - (hi - lo) * 0.05,
        hi + (hi - lo || Math.abs(hi) || 1) * 0.04,
        kind === 'bar' || pctLike,
        s.unit === '%' ? 100 : undefined,
      )

  // brackets
  const all = rows.filter((r) => r.bracket && !r.omnibus)
  const brackets =
    all.length <= MAX_ALL_BRACKETS
      ? all
      : all.filter((r) => bracketP(r) < 0.05 && Number.isFinite(r.p))
  const omni = rows.find((r) => r.omnibus)
  const levels: number[][] = []
  const placed = brackets
    .map((r) => ({ r, a: Math.min(r.a, r.b), b: Math.max(r.a, r.b) }))
    .sort((p, q) => p.b - p.a - (q.b - q.a) || p.a - q.a)
    .map((it) => {
      let lv = 0
      // a bracket sits on the lowest level whose spans do not overlap it
      while (
        levels[lv]?.some((k) => {
          const [ka, kb] = [k >> 8, k & 255]
          return !(it.b < ka || it.a > kb)
        })
      )
        lv++
      levels[lv] ??= []
      levels[lv]?.push((it.a << 8) | it.b)
      return { ...it, lv }
    })
  const step = fs * 2
  const topNote = omni ? fs * 1.7 : 0
  const bracketRoom = placed.length ? levels.length * step + 4 : 0

  // margins
  const maxTick = Math.max(...axis.ticks.map((t) => textW(tickText(t, axis.log), fs)), fs)
  const left = ax * 1.5 + maxTick + 10
  const right = 8
  const top = 8 + topNote + bracketRoom
  const slot0 = (box.w - left - right) / Math.max(1, shown.length)
  const names = shown.map((g) => g.group.name)
  const rotate = names.some((n) => textW(n, fs) > slot0 - 4)
  const longest = Math.max(...names.map((n) => textW(`${n} (n=${99})`, fs)), 0)
  const bottom = rotate ? Math.min(longest * 0.72 + 10, box.h * 0.4) : fs * 2.9 + 6
  const pw = box.w - left - right
  const ph = box.h - top - bottom
  const px = box.x + left
  const py = box.y + top
  const slot = pw / Math.max(1, shown.length)
  const y = (v: number) => {
    const t = axis.log
      ? (Math.log10(Math.max(v, axis.lo)) - Math.log10(axis.lo)) /
        (Math.log10(axis.hi) - Math.log10(axis.lo))
      : (v - axis.lo) / (axis.hi - axis.lo)
    return py + ph - Math.max(0, Math.min(1, t)) * ph
  }
  const cx = (i: number) => px + slot * (i + 0.5)
  const ink = st.ink
  const out: string[] = []
  const line = (x1: number, y1: number, x2: number, y2: number, w = 1, extra = '', col = ink) =>
    `<line x1="${n2(x1)}" y1="${n2(y1)}" x2="${n2(x2)}" y2="${n2(y2)}" stroke="${col}" stroke-width="${w}"${extra}/>`

  // grid, ticks, frame
  for (const t of axis.ticks) {
    const yy = y(t)
    out.push(line(px, yy, px + pw, yy, 0.5, ' stroke-opacity="0.12"'))
    out.push(line(px - 3, yy, px, yy, 0.8))
    out.push(
      `<text x="${n2(px - 5)}" y="${n2(yy + fs * 0.35)}" font-size="${fs}" text-anchor="end" fill="${ink}">${labelTspans(tickText(t, axis.log), fs)}</text>`,
    )
  }
  out.push(line(px, py, px, py + ph, 1))
  out.push(line(px, py + ph, px + pw, py + ph, 1))

  // axis label (rotated), truncated to the plot height
  const yl = ellipsis(label, ph, ax)
  out.push(
    `<text transform="translate(${n2(box.x + ax * 0.95)} ${n2(py + ph / 2)}) rotate(-90)" font-size="${ax}" text-anchor="middle" fill="${ink}"><title>${esc(label)}</title>${labelTspans(yl, ax)}</text>`,
  )

  // groups
  const half = Math.min(slot * 0.3, 34)
  const dot = Math.max(1.8, Math.min(2.8, slot / 14))
  const maxDensity = (() => {
    if (kind !== 'violin') return 1
    let m = 0
    for (const g of shown)
      if (g.points.length > 1) {
        const v = g.points.map((p) => p.value)
        m = Math.max(m, ...kde(v, grid(g.sum.min, g.sum.max, 40)))
      }
    return m || 1
  })()
  for (const [gi, g] of shown.entries()) {
    const c = g.group.color
    const x0 = cx(gi)
    const n = g.sum.n
    const gOut: string[] = []
    if (n > 0) {
      if (kind === 'box') {
        gOut.push(
          `<rect x="${n2(x0 - half)}" y="${n2(y(g.sum.q3))}" width="${n2(half * 2)}" height="${n2(Math.max(0.5, y(g.sum.q1) - y(g.sum.q3)))}" fill="${c}" fill-opacity="0.28" stroke="${c}" stroke-width="1.2"/>`,
          line(x0 - half, y(g.sum.median), x0 + half, y(g.sum.median), 2.2, '', c),
          line(x0, y(g.sum.q3), x0, y(g.sum.whiskerHi), 1.2, '', c),
          line(x0, y(g.sum.q1), x0, y(g.sum.whiskerLo), 1.2, '', c),
          line(x0 - half / 2, y(g.sum.whiskerHi), x0 + half / 2, y(g.sum.whiskerHi), 1.2, '', c),
          line(x0 - half / 2, y(g.sum.whiskerLo), x0 + half / 2, y(g.sum.whiskerLo), 1.2, '', c),
        )
      } else if (kind === 'bar') {
        const e = err === 'sem' ? g.sum.sem : g.sum.sd
        const top = y(g.sum.mean)
        const base = y(axis.log ? axis.lo : Math.max(axis.lo, Math.min(0, axis.hi)))
        gOut.push(
          `<rect x="${n2(x0 - half)}" y="${n2(Math.min(top, base))}" width="${n2(half * 2)}" height="${n2(Math.abs(base - top))}" fill="${c}" fill-opacity="0.4" stroke="${c}" stroke-width="1.2"/>`,
        )
        if (Number.isFinite(e) && e > 0) {
          const up = y(g.sum.mean + e)
          const dn = y(axis.log ? Math.max(g.sum.mean - e, axis.lo) : g.sum.mean - e)
          gOut.push(
            line(x0, up, x0, dn, 1.2),
            line(x0 - half / 2, up, x0 + half / 2, up, 1.2),
            line(x0 - half / 2, dn, x0 + half / 2, dn, 1.2),
          )
        }
      } else if (kind === 'violin' && n > 1 && g.sum.max > g.sum.min) {
        const ys = grid(g.sum.min, g.sum.max, 40)
        const d = kde(
          g.points.map((p) => p.value),
          ys,
        )
        const w = slot * 0.42
        const right = ys.map(
          (v, i) => `${n2(x0 + ((d[i] as number) / maxDensity) * w)},${n2(y(v))}`,
        )
        const leftSide = ys
          .map((v, i) => `${n2(x0 - ((d[i] as number) / maxDensity) * w)},${n2(y(v))}`)
          .reverse()
        gOut.push(
          `<polygon points="${[...right, ...leftSide].join(' ')}" fill="${c}" fill-opacity="0.3" stroke="${c}" stroke-width="1.2"/>`,
          line(x0 - half * 0.7, y(g.sum.median), x0 + half * 0.7, y(g.sum.median), 2, '', c),
        )
      } else if (kind === 'strip') {
        gOut.push(line(x0 - half, y(g.sum.mean), x0 + half, y(g.sum.mean), 2))
      }
      if (kind === 'box') {
        for (const o of g.sum.outliers)
          gOut.push(
            `<circle data-outlier="1" cx="${n2(x0)}" cy="${n2(y(o))}" r="${n2(dot)}" fill="none" stroke="${c}" stroke-width="1.2"/>`,
          )
      }
      if (overlay) {
        const spread = kind === 'strip' ? half * 1.7 : kind === 'violin' ? half * 1.2 : half * 1.3
        const skip = kind === 'box' ? new Set(g.sum.outliers) : null
        for (const [pi, p] of g.points.entries()) {
          // an outlier is already drawn as a ring
          if (skip?.has(p.value)) continue
          gOut.push(
            `<circle data-point="1" cx="${n2(x0 + jitterAt(pi) * spread)}" cy="${n2(y(p.value))}" r="${n2(dot)}" fill="${c}" stroke="${ink}" stroke-opacity="0.55" stroke-width="0.5"><title>${esc(`${p.label}: ${tickText(p.value, false)}`)}</title></circle>`,
          )
        }
      }
    }
    if (g.floor.length) {
      const spread = kind === 'strip' ? half * 1.7 : half * 1.3
      for (const [pi, p] of g.floor.entries())
        gOut.push(
          `<circle data-floor="1" cx="${n2(x0 + jitterAt(pi) * spread)}" cy="${n2(py + ph)}" r="${n2(dot)}" fill="none" stroke="${c}" stroke-width="1.2"><title>${esc(`${p.label}: ${tickText(p.value, false)} (at or below 0, shown at the floor)`)}</title></circle>`,
        )
    }
    out.push(`<g data-group="${esc(g.group.name)}">${gOut.join('')}</g>`)
    // category label
    const nn = `n=${n}`
    if (rotate) {
      out.push(
        `<text transform="translate(${n2(x0 + fs * 0.3)} ${n2(py + ph + 8)}) rotate(-40)" font-size="${fs}" text-anchor="end" fill="${ink}">${esc(`${ellipsis(g.group.name, bottom * 1.2, fs)} (${nn})`)}</text>`,
      )
    } else {
      out.push(
        `<text x="${n2(x0)}" y="${n2(py + ph + fs + 4)}" font-size="${fs}" text-anchor="middle" fill="${ink}">${esc(g.group.name)}</text>`,
        `<text x="${n2(x0)}" y="${n2(py + ph + fs * 2.2 + 4)}" font-size="${fs * 0.9}" text-anchor="middle" fill="${ink}" fill-opacity="0.6">${nn}</text>`,
      )
    }
  }

  const nFloor = shown.reduce((a, g) => a + g.floor.length, 0)
  if (nFloor)
    out.push(
      `<text data-testid="chart-floor-note" x="${n2(px + pw - 3)}" y="${n2(py + fs)}" font-size="${fs * 0.9}" text-anchor="end" fill="${ink}" fill-opacity="0.7">${esc(`${nFloor} value${nFloor === 1 ? '' : 's'} ≤ 0 shown at the floor`)}</text>`,
    )

  // omnibus note and brackets, above the plot area
  if (omni)
    out.push(
      `<text x="${n2(px)}" y="${n2(box.y + 8 + fs)}" font-size="${fs}" fill="${ink}" fill-opacity="0.8" data-testid="chart-omnibus"><title>${esc(rowTip(omni))}</title>${esc(`${omni.test}: p = ${formatP(omni.p)}`)}</text>`,
    )
  for (const it of placed) {
    const yy = py - 4 - it.lv * step
    const x1 = cx(it.r.a)
    const x2 = cx(it.r.b)
    const p = bracketP(it.r)
    const text = stars(p)
    out.push(
      `<g data-testid="chart-bracket" data-stars="${text}"><title>${esc(rowTip(it.r))}</title>` +
        `<path d="M${n2(x1)} ${n2(yy + 4)} L${n2(x1)} ${n2(yy)} L${n2(x2)} ${n2(yy)} L${n2(x2)} ${n2(yy + 4)}" fill="none" stroke="${ink}" stroke-width="1"/>` +
        `<text x="${n2((x1 + x2) / 2)}" y="${n2(yy - 2)}" font-size="${text === 'ns' ? fs : fs * 1.25}" text-anchor="middle" fill="${ink}">${text}</text></g>`,
    )
  }
  return `<g>${out.join('')}</g>`
}

const grid = (a: number, b: number, n: number): number[] =>
  Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n)

/** Tooltip text of one comparison. */
export function rowTip(r: ComparisonRow): string {
  const stat = Number.isFinite(r.statistic)
    ? `, statistic = ${Number(r.statistic.toPrecision(4))}`
    : ''
  const adj = r.adj !== r.p && Number.isFinite(r.adj) ? `, adjusted p = ${formatP(r.adj)}` : ''
  const who = r.omnibus ? 'all groups' : `${r.nameA} vs ${r.nameB}`
  return `${who}: ${r.test}${stat}, p = ${formatP(r.p)}${adj}`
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

/** The chart as an SVG string, `size.width` x `size.height` units (points on a layout page). */
export function renderChartSvg(
  spec: ChartDoc,
  data: ChartData,
  size: ChartSize,
  style: Partial<ChartStyle> = {},
): string {
  const st: ChartStyle = { ...DEFAULT_CHART_STYLE, ...style }
  const { width, height } = size
  const { cols, rows } = chartGrid(data.series.length, width)
  const pw = width / cols
  const ph = height / rows
  const panels = data.series.map((s, i) =>
    panelSvg(
      spec,
      s,
      { x: (i % cols) * pw, y: Math.floor(i / cols) * ph, w: pw, h: ph },
      st,
      seriesComparisons(spec, s),
    ),
  )
  const desc = chartSummary(data)
  const empty =
    data.series.length === 0
      ? `<text x="${n2(width / 2)}" y="${n2(height / 2)}" font-size="${st.axisFont}" text-anchor="middle" fill="${st.ink}">No data</text>`
      : ''
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n2(width)}" height="${n2(height)}" viewBox="0 0 ${n2(width)} ${n2(height)}" font-family="${esc(st.fontFamily)}" role="img" aria-label="${esc(spec.name || 'Chart')}">` +
    `<title>${esc(spec.name || 'Chart')}</title><desc>${esc(desc)}</desc>` +
    (st.paper ? `<rect width="${n2(width)}" height="${n2(height)}" fill="${st.paper}"/>` : '') +
    panels.join('') +
    empty +
    '</svg>'
  )
}
