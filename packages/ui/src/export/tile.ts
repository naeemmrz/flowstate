/**
 * Pure SVG builders for layout items. Everything is plain strings in the item's local coordinates
 * (points, origin top-left), so screen preview, SVG, PNG and PDF export are the same drawing.
 * No DOM, no engine: tests feed these fake data.
 */
import {
  contourLevels,
  contourSegments,
  type EdgeClamp,
  ellipsePolygon,
  histogramScale,
  labelAnchor,
  layoutTicks,
  type Mapper,
  makeMapper,
  nudgeLabels,
  type PlotBox,
  quadSplit,
  resolveRect,
} from '@flowstate/plot-engine'
import type { Shape, Tick } from '@flowstate/schemas'
import type { LayoutStyle } from '@flowstate/state'
import { esc, labelTspans, n2 } from './svgText'

export const INK = '#111111'
const INK_SOFT = '#333333'

export interface AxisSpec {
  range: [number, number]
  ticks: Tick[]
  label: string
}

export interface GateOverlay {
  id: string
  name: string
  shape: Shape
  /** Label text, e.g. `Live  68.0%`. */
  text: string
}

export interface TileMargins {
  left: number
  right: number
  top: number
  bottom: number
}

export function tileMargins(style: LayoutStyle, hasTitle: boolean): TileMargins {
  return {
    left: style.axisFont * 1.5 + style.tickFont * 3.4 + 4,
    right: 10,
    top: hasTitle ? style.axisFont * 1.5 + 4 : 8,
    bottom: style.axisFont * 1.5 + style.tickFont * 1.7 + 6,
  }
}

export function plotBoxOf(w: number, h: number, style: LayoutStyle, hasTitle: boolean): PlotBox {
  const m = tileMargins(style, hasTitle)
  return {
    x: m.left,
    y: m.top,
    w: Math.max(20, w - m.left - m.right),
    h: Math.max(20, h - m.top - m.bottom),
  }
}

const text = (
  x: number,
  y: number,
  s: string,
  size: number,
  opts: {
    anchor?: 'start' | 'middle' | 'end'
    bold?: boolean
    fill?: string
    rotate?: number
  } = {},
): string => {
  const rot = opts.rotate ? ` transform="rotate(${opts.rotate} ${n2(x)} ${n2(y)})"` : ''
  return `<text x="${n2(x)}" y="${n2(y)}" font-size="${n2(size)}" text-anchor="${opts.anchor ?? 'start'}"${
    opts.bold ? ' font-weight="bold"' : ''
  } fill="${opts.fill ?? INK}"${rot}>${labelTspans(s, size)}</text>`
}

/** Axes, tick labels, axis titles and the frame around the plotting box. */
export function axesSvg(m: Mapper, x: AxisSpec, y: AxisSpec, style: LayoutStyle): string {
  const { box } = m
  const out: string[] = []
  const tf = style.tickFont
  const xt = layoutTicks(x.ticks, m.px, x.range[0], x.range[1], tf * 3.6)
  for (const t of xt) {
    const len = t.major ? 3.5 : 1.8
    out.push(
      `<line x1="${n2(t.px)}" y1="${n2(box.y + box.h)}" x2="${n2(t.px)}" y2="${n2(box.y + box.h + len)}" stroke="${INK}" stroke-width="0.5"/>`,
    )
    if (t.labelled)
      out.push(
        text(t.px, box.y + box.h + 3.5 + tf * 0.95, t.label, tf, {
          anchor: 'middle',
          fill: INK_SOFT,
        }),
      )
  }
  const yt = layoutTicks(y.ticks, m.py, y.range[0], y.range[1], tf * 1.9)
  for (const t of yt) {
    const len = t.major ? 3.5 : 1.8
    out.push(
      `<line x1="${n2(box.x - len)}" y1="${n2(t.px)}" x2="${n2(box.x)}" y2="${n2(t.px)}" stroke="${INK}" stroke-width="0.5"/>`,
    )
    if (t.labelled)
      out.push(text(box.x - 5.5, t.px + tf * 0.35, t.label, tf, { anchor: 'end', fill: INK_SOFT }))
  }
  const af = style.axisFont
  out.push(
    text(box.x + box.w / 2, box.y + box.h + tf * 1.7 + af * 1.15 + 4, x.label, af, {
      anchor: 'middle',
    }),
  )
  out.push(text(af * 1.1, box.y + box.h / 2, y.label, af, { anchor: 'middle', rotate: -90 }))
  out.push(
    `<rect x="${n2(box.x)}" y="${n2(box.y)}" width="${n2(box.w)}" height="${n2(box.h)}" fill="none" stroke="${INK}" stroke-width="0.8"/>`,
  )
  return out.join('')
}

export interface PlacedLabel {
  id: string
  /** Text anchor x and baseline y of the first line. */
  x: number
  y: number
  anchor: 'start' | 'middle' | 'end'
  /** The label as drawn (lines joined by a space). */
  text: string
  /** One or two lines (name / percentage). */
  lines: string[]
  /** Font size actually used (quadrant rows may shrink to fit). */
  font: number
  /** Width of the widest line. */
  w: number
  /** Full label kept as a tooltip when only the percentage fits. */
  title?: string
}

/** Line pitch of two-line gate labels, in em. */
const LABEL_LEADING = 1.15
/** Quadrant rows shrink their labels to no less than this share of the set font. */
export const LABEL_FLOOR = 0.7

/** Name and percentage parts of a label like `Q1 (UL)  12.5%`. */
function splitLabel(g: GateOverlay): { name: string; pct: string } {
  const t = g.text
  if (g.name && t.startsWith(g.name) && t.length > g.name.length)
    return { name: g.name, pct: t.slice(g.name.length).trim() }
  const m = /^(.*?)\s+(\S+%)$/.exec(t)
  return m ? { name: m[1] as string, pct: m[2] as string } : { name: t, pct: '' }
}

type RowFit = { font: number; lines: (g: GateOverlay) => string[]; title: boolean }

/**
 * How the labels of one quadrant row (left and right corner) fit side by side in `avail` points:
 * one line at the set font, else one line shrunk down to the floor, else two lines (name /
 * percentage) at the floor, else the percentage alone (the name goes in a tooltip).
 */
function fitRow(row: GateOverlay[], font: number, avail: number): RowFit {
  const em = glyphEm()
  const width = (lines: string[], f: number) => Math.max(...lines.map((l) => l.length)) * f * em
  const total = (f: number, lines: (g: GateOverlay) => string[]) =>
    row.reduce((n, g) => n + width(lines(g), f), 0)
  const one = (g: GateOverlay) => [g.text]
  const full = total(font, one)
  if (full <= avail) return { font, lines: one, title: false }
  const floor = font * LABEL_FLOOR
  const shrunk = (font * avail) / full
  if (shrunk >= floor) return { font: shrunk, lines: one, title: false }
  const two = (g: GateOverlay) => {
    const { name, pct } = splitLabel(g)
    return pct ? [name, pct] : [g.text]
  }
  if (total(floor, two) <= avail) return { font: floor, lines: two, title: false }
  const pctOnly = (g: GateOverlay) => [splitLabel(g).pct || g.text]
  return { font: floor, lines: pctOnly, title: true }
}

/**
 * Gate label positions inside the plotting box: quadrant labels in their own corner, padded in
 * proportion to the font, with each row (left and right corner) fitted so the two never overprint;
 * other labels above their gate, clamped inside the frame and nudged apart so none overlap. Labels
 * wider than the box are shortened with an ellipsis.
 */
export function placeGateLabels(m: Mapper, gates: GateOverlay[], font: number): PlacedLabel[] {
  const { x: bx, y: by, w: bw, h: bh } = m.box
  const pad = Math.max(2.5, font * 0.45)
  const em = glyphEm()
  const shorten = (t: string, f: number) => {
    const max = Math.max(1, Math.floor((bw - 2 * pad) / (f * em)))
    return t.length <= max ? t : `${t.slice(0, Math.max(1, max - 1))}…`
  }
  const quad = (g: GateOverlay) => {
    if (!g.text || g.shape.kind !== 'rect' || !quadSplit(g.shape)) return null
    return { left: g.shape.x[0] === null, top: g.shape.y[1] === null }
  }
  // Fit each quadrant row as a whole.
  const rowFit = new Map<string, RowFit>()
  for (const top of [true, false]) {
    const row = gates.filter((g) => quad(g)?.top === top)
    if (row.length === 0) continue
    const avail = bw - 2 * pad - (row.length > 1 ? font * 0.6 : 0)
    const fit = fitRow(row, font, avail)
    for (const g of row) rowFit.set(g.id, fit)
  }
  const out: PlacedLabel[] = []
  for (const g of gates) {
    if (!g.text) continue
    const q = quad(g)
    const fit = rowFit.get(g.id)
    if (q && fit) {
      const f = fit.font
      const lines = fit.lines(g).map((l) => shorten(l, f))
      const w = Math.max(...lines.map((l) => l.length)) * f * em
      const extra = (lines.length - 1) * f * LABEL_LEADING
      out.push({
        id: g.id,
        x: q.left ? bx + pad : bx + bw - pad,
        y: q.top ? by + pad + f * 0.8 : by + bh - pad - f * 0.22 - extra,
        anchor: q.left ? 'start' : 'end',
        text: lines.join(' '),
        lines,
        font: f,
        w,
        ...(fit.title ? { title: g.text } : {}),
      })
      continue
    }
    const text = shorten(g.text, font)
    const w = text.length * font * em
    const at = labelAnchor(g.shape, m)
    if (!at) continue
    const cx = Math.min(bx + bw - pad - w / 2, Math.max(bx + pad + w / 2, at[0]))
    const y = Math.min(by + bh - pad - font * 0.22, Math.max(by + pad + font * 0.8, at[1]))
    out.push({ id: g.id, x: cx, y, anchor: 'middle', text, lines: [text], font, w })
  }
  // Quadrant labels come first, so they keep their corners and the others move.
  const left = (l: PlacedLabel) =>
    l.anchor === 'start' ? l.x : l.anchor === 'end' ? l.x - l.w : l.x - l.w / 2
  const boxes = out.map((l) => {
    const h = l.font * (1.2 + (l.lines.length - 1) * LABEL_LEADING)
    return {
      id: l.id,
      x: left(l) + l.w / 2,
      y: l.y - l.font * 0.95 + h / 2,
      w: l.w + 2,
      h,
    }
  })
  const order = [...boxes].sort(
    (a, b) =>
      Number(out.find((l) => l.id === b.id)?.anchor !== 'middle') -
      Number(out.find((l) => l.id === a.id)?.anchor !== 'middle'),
  )
  const dy = nudgeLabels(order, by + pad + font * 0.25, by + bh - pad - font * 0.6)
  return out.map((l) => ({ ...l, y: l.y + (dy[l.id] ?? 0) }))
}

/** SVG text of a placed gate label: one `<text>` per line; a shortened label keeps a tooltip. */
export function gateLabelSvg(l: PlacedLabel): string {
  return l.lines
    .map((line, i) => {
      const t = text(l.x, l.y + i * l.font * LABEL_LEADING, line, l.font, { anchor: l.anchor })
      return l.title && i === 0 ? t.replace('>', `><title>${esc(l.title)}</title>`) : t
    })
    .join('')
}

/** Gate outlines and labels for gates drawn on exactly this plot's axes. */
export function gatesSvg(m: Mapper, gates: GateOverlay[], style: LayoutStyle): string {
  const out: string[] = []
  const quadDone = new Set<string>()
  const gl = style.gateLabelFont
  for (const g of gates) {
    const s = g.shape
    const stroke = `fill="none" stroke="${INK}" stroke-width="0.9" stroke-linejoin="round"`
    const qs = quadSplit(s)
    if (qs) {
      const key = `${qs.x}|${qs.y}`
      if (!quadDone.has(key)) {
        quadDone.add(key)
        const { x, y, w, h } = m.box
        out.push(
          `<path d="M${n2(m.px(qs.x))} ${n2(y)}V${n2(y + h)}M${n2(x)} ${n2(m.py(qs.y))}H${n2(x + w)}" ${stroke}/>`,
        )
      }
    } else if (s.kind === 'rect') {
      const r = resolveRect(s, m)
      const x0 = m.px(r.x0)
      const x1 = m.px(r.x1)
      const y0 = m.py(r.y1)
      const y1 = m.py(r.y0)
      out.push(
        `<rect x="${n2(Math.min(x0, x1))}" y="${n2(Math.min(y0, y1))}" width="${n2(Math.abs(x1 - x0))}" height="${n2(Math.abs(y1 - y0))}" ${stroke}/>`,
      )
    } else if (s.kind === 'range') {
      const a = m.px(s.x[0] ?? m.xr[0])
      const b = m.px(s.x[1] ?? m.xr[1])
      const { y, h } = m.box
      out.push(`<path d="M${n2(a)} ${n2(y + h)}V${n2(y + 4)}H${n2(b)}V${n2(y + h)}" ${stroke}/>`)
    } else if (s.kind === 'polygon' || s.kind === 'ellipse') {
      const pts = (s.kind === 'polygon' ? s.points : ellipsePolygon(s, 64)).map((p) => m.toPx(p))
      out.push(`<path d="M${pts.map((p) => `${n2(p[0])} ${n2(p[1])}`).join('L')}Z" ${stroke}/>`)
    }
  }
  if (style.showGateLabels) for (const l of placeGateLabels(m, gates, gl)) out.push(gateLabelSvg(l))
  return out.join('')
}

export interface PlotTileSpec {
  w: number
  h: number
  style: LayoutStyle
  title: string | null
  kind: 'density' | 'contour' | 'dot' | 'histogram'
  x: AxisSpec
  /** Ignored for histograms (a fixed 0 to 100% axis is drawn). */
  y: AxisSpec
  /** Raster of the plotting box (density or dot plots), as a data URL. */
  imageHref: string | null
  /** Smoothed density grid for contour lines: counts row-major, iy = 0 at the bottom. */
  grid: { counts: ArrayLike<number>; nx: number; ny: number; max: number } | null
  /** Histogram bins (counts); normalised to the tallest on-scale bin when drawn. */
  hist: ArrayLike<number> | null
  /** Edge bins of `hist` that hold clamped (off-scale) events. */
  histClamp?: EdgeClamp
  gates: GateOverlay[]
}

export const HIST_AXIS_SPEC: Pick<AxisSpec, 'range' | 'ticks'> = {
  range: [0, 1],
  ticks: [0, 0.25, 0.5, 0.75, 1].map((v) => ({ value: v, label: String(v * 100), major: true })),
}

/**
 * Histogram outline normalised to its mode. Edge bins holding events the scale clamped (below a
 * log axis minimum, say) are left out of the line and of the mode, so the pile cannot flatten it.
 */
function histPath(m: Mapper, bins: ArrayLike<number>, close: boolean, clamp?: EdgeClamp): string {
  const n = bins.length
  if (n === 0) return ''
  const { counts: sm, max } = histogramScale(bins, clamp, 2)
  if (max <= 0) return ''
  const [x0, x1] = m.xr
  const xs = (i: number) => m.px(x0 + ((i + 0.5) / n) * (x1 - x0))
  const ys = (v: number) => m.py(Math.min(1, v / max) * 0.98)
  const i0 = clamp?.clampedLow ? 1 : 0
  const i1 = clamp?.clampedHigh ? n - 2 : n - 1
  if (i1 < i0) return ''
  let d = `M${n2(xs(i0))} ${n2(m.py(0))}`
  for (let i = i0; i <= i1; i++) d += `L${n2(xs(i))} ${n2(ys(sm[i] ?? 0))}`
  d += `L${n2(xs(i1))} ${n2(m.py(0))}`
  return close ? `${d}Z` : d
}

/** Contour lines at log-spaced density levels, as one path per level. */
function contoursSvg(m: Mapper, g: NonNullable<PlotTileSpec['grid']>): string {
  const [x0, x1] = m.xr
  const [y0, y1] = m.yr
  const out: string[] = []
  const levels = contourLevels(g.max, 8)
  levels.forEach((lv, i) => {
    const seg = contourSegments(g.counts, g.nx, g.ny, lv)
    if (seg.length === 0) return
    let d = ''
    for (let k = 0; k + 3 < seg.length; k += 4) {
      const px = (gx: number) => m.px(x0 + ((gx + 0.5) / g.nx) * (x1 - x0))
      const py = (gy: number) => m.py(y0 + ((gy + 0.5) / g.ny) * (y1 - y0))
      d += `M${n2(px(seg[k] as number))} ${n2(py(seg[k + 1] as number))}L${n2(px(seg[k + 2] as number))} ${n2(py(seg[k + 3] as number))}`
    }
    const w = 0.45 + (0.55 * i) / Math.max(1, levels.length - 1)
    out.push(`<path d="${d}" fill="none" stroke="${INK}" stroke-width="${n2(w)}"/>`)
  })
  return out.join('')
}

export function plotTileSvg(p: PlotTileSpec): string {
  const hasTitle = !!p.title
  const box = plotBoxOf(p.w, p.h, p.style, hasTitle)
  const isHist = p.kind === 'histogram'
  const yAxis: AxisSpec = isHist ? { ...HIST_AXIS_SPEC, label: 'Normalised to mode (%)' } : p.y
  const m = makeMapper(box, p.x.range, yAxis.range)
  const out: string[] = [`<g font-family="${esc(p.style.fontFamily)}">`]
  if (p.title)
    out.push(text(box.x, p.style.axisFont * 1.25 + 1, p.title, p.style.axisFont, { bold: true }))
  out.push(
    `<rect x="${n2(box.x)}" y="${n2(box.y)}" width="${n2(box.w)}" height="${n2(box.h)}" fill="#ffffff"/>`,
  )
  if (isHist && p.hist) {
    out.push(`<path d="${histPath(m, p.hist, true, p.histClamp)}" fill="#c9ced6" stroke="none"/>`)
    out.push(
      `<path d="${histPath(m, p.hist, false, p.histClamp)}" fill="none" stroke="${INK}" stroke-width="0.9" stroke-linejoin="round"/>`,
    )
  } else if (p.kind === 'contour' && p.grid) {
    out.push(contoursSvg(m, p.grid))
  } else if (p.imageHref) {
    out.push(
      `<image x="${n2(box.x)}" y="${n2(box.y)}" width="${n2(box.w)}" height="${n2(box.h)}" preserveAspectRatio="none" xlink:href="${p.imageHref}"/>`,
    )
  }
  if (p.style.showGates && !isHist)
    out.push(gatesSvg(m, p.gates, { ...p.style, showGateLabels: p.style.showGateLabels }))
  out.push(axesSvg(m, p.x, yAxis, p.style))
  out.push('</g>')
  return out.join('')
}

export interface OverlaySeriesSpec {
  color: string
  label: string
  /** Histogram bins for this series. */
  bins: ArrayLike<number>
  /** Edge bins holding clamped (off-scale) events. */
  clamp?: EdgeClamp
}

export interface OverlayTileSpec {
  w: number
  h: number
  style: LayoutStyle
  title: string | null
  x: AxisSpec
  series: OverlaySeriesSpec[]
  legend?: 'inside' | 'outside'
}

/** Overlaid histograms: one thin line per series, fixed colours, legend whenever there are two or more. */
/** Width reserved right of the plot for an outside legend. */
export function legendReserve(p: Pick<OverlayTileSpec, 'w' | 'style' | 'series'>): number {
  const fs = p.style.tickFont
  const longest = Math.max(0, ...p.series.map((s) => s.label.length))
  return Math.min(p.w * 0.45, longest * fs * 0.52 + 30)
}

export function overlayTileSvg(p: OverlayTileSpec): string {
  const outside = p.legend === 'outside' && p.series.length >= 2
  const reserve = outside ? legendReserve(p) : 0
  const full = plotBoxOf(p.w, p.h, p.style, !!p.title)
  const box = { ...full, w: Math.max(20, full.w - reserve) }
  const m = makeMapper(box, p.x.range, HIST_AXIS_SPEC.range)
  const out: string[] = [`<g font-family="${esc(p.style.fontFamily)}">`]
  if (p.title)
    out.push(text(box.x, p.style.axisFont * 1.25 + 1, p.title, p.style.axisFont, { bold: true }))
  out.push(
    `<rect x="${n2(box.x)}" y="${n2(box.y)}" width="${n2(box.w)}" height="${n2(box.h)}" fill="#ffffff"/>`,
  )
  for (const s of p.series) {
    out.push(
      `<path d="${histPath(m, s.bins, false, s.clamp)}" fill="none" stroke="${esc(s.color)}" stroke-width="1.4" stroke-linejoin="round"/>`,
    )
  }
  out.push(axesSvg(m, p.x, { ...HIST_AXIS_SPEC, label: 'Normalised to mode (%)' }, p.style))
  if (p.series.length >= 2) {
    const fs = p.style.tickFont
    let y = box.y + 6 + fs
    // Inside: right-aligned in the box. Outside: left-aligned just right of the box, top aligned.
    const x = outside ? box.x + box.w + 8 : box.x + box.w - 6
    for (const s of p.series) {
      out.push(
        outside
          ? `<line x1="${n2(x)}" y1="${n2(y - fs * 0.32)}" x2="${n2(x + 12)}" y2="${n2(y - fs * 0.32)}" stroke="${esc(s.color)}" stroke-width="1.8"/>`
          : `<line x1="${n2(x - 16)}" y1="${n2(y - fs * 0.32)}" x2="${n2(x - 4)}" y2="${n2(y - fs * 0.32)}" stroke="${esc(s.color)}" stroke-width="1.8"/>`,
        outside
          ? text(x + 16, y, s.label, fs, { anchor: 'start' })
          : text(x - 20, y, s.label, fs, { anchor: 'end' }),
      )
      y += fs * 1.35
    }
  }
  out.push('</g>')
  return out.join('')
}

/** Average glyph width in em (Helvetica-like; bold runs wider). */
export const glyphEm = (bold = false) => (bold ? 0.58 : 0.53)

/** Greedy word wrap using an average glyph width; words longer than a line are split. */
export function wrapText(s: string, maxWidth: number, fontSize: number, bold = false): string[] {
  const per = fontSize * glyphEm(bold)
  const maxChars = Math.max(1, Math.floor(maxWidth / per))
  const lines: string[] = []
  for (const para of s.split('\n')) {
    let cur = ''
    for (let word of para.split(/\s+/).filter(Boolean)) {
      while (word.length > maxChars) {
        if (cur) lines.push(cur)
        lines.push(word.slice(0, maxChars))
        word = word.slice(maxChars)
        cur = ''
      }
      if (!word) continue
      if (!cur) cur = word
      else if (cur.length + 1 + word.length <= maxChars) cur += ` ${word}`
      else {
        lines.push(cur)
        cur = word
      }
    }
    lines.push(cur)
  }
  return lines
}

/** Line pitch of text items, in em. */
export const TEXT_LEADING = 1.25

/** Height a text item needs for its wrapped lines (first baseline at 1 em, room for descenders). */
export function textHeight(s: string, w: number, fontSize: number, bold = false): number {
  const n = wrapText(s, w, fontSize, bold).length
  return Math.ceil(fontSize * (1 + (n - 1) * TEXT_LEADING + 0.4))
}

export interface TextSpec {
  w: number
  h: number
  style: LayoutStyle
  text: string
  fontSize: number
  bold: boolean
  color: string
  align: 'left' | 'center' | 'right'
}

export function textSvg(p: TextSpec): string {
  const lines = wrapText(p.text, p.w, p.fontSize, p.bold)
  const x = p.align === 'left' ? 0 : p.align === 'center' ? p.w / 2 : p.w
  const anchor = p.align === 'left' ? 'start' : p.align === 'center' ? 'middle' : 'end'
  const body = lines
    .map((l, i) =>
      text(x, p.fontSize * (1 + i * TEXT_LEADING), l, p.fontSize, {
        anchor,
        bold: p.bold,
        fill: p.color,
      }),
    )
    .join('')
  return `<g font-family="${esc(p.style.fontFamily)}">${body}</g>`
}

export interface TableSpec {
  w: number
  h: number
  style: LayoutStyle
  fontSize: number
  columns: string[]
  rows: { name: string; cells: string[] }[]
}

export function tableSvg(p: TableSpec): string {
  const fs = p.fontSize
  const rowH = fs * 1.55
  const nameW = p.w * 0.38
  const colW = p.columns.length > 0 ? (p.w - nameW) / p.columns.length : 0
  const out: string[] = [`<g font-family="${esc(p.style.fontFamily)}">`]
  out.push(text(2, rowH * 0.72, 'Population', fs, { bold: true }))
  p.columns.forEach((c, i) => {
    out.push(text(nameW + colW * (i + 1) - 3, rowH * 0.72, c, fs, { anchor: 'end', bold: true }))
  })
  out.push(
    `<line x1="0" y1="${n2(rowH)}" x2="${n2(p.w)}" y2="${n2(rowH)}" stroke="${INK}" stroke-width="0.7"/>`,
  )
  p.rows.forEach((r, ri) => {
    const y = rowH * (ri + 1) + rowH * 0.72
    out.push(
      text(
        2,
        y,
        r.name.length * fs * 0.5 > nameW - 6
          ? `${r.name.slice(0, Math.max(3, Math.floor((nameW - 6) / (fs * 0.5)) - 1))}…`
          : r.name,
        fs,
      ),
    )
    for (const [i, c] of r.cells.entries()) {
      out.push(text(nameW + colW * (i + 1) - 3, y, c, fs, { anchor: 'end' }))
    }
  })
  const bottom = rowH * (p.rows.length + 1)
  out.push(
    `<line x1="0" y1="${n2(bottom)}" x2="${n2(p.w)}" y2="${n2(bottom)}" stroke="${INK}" stroke-width="0.7"/>`,
  )
  out.push('</g>')
  return out.join('')
}

export interface LabelSpec {
  w: number
  h: number
  style: LayoutStyle
  fontSize: number
  name: string
  detail: string
}

export function labelSvg(p: LabelSpec): string {
  return `<g font-family="${esc(p.style.fontFamily)}">${text(0, p.fontSize * 1.05, p.name, p.fontSize, { bold: true })}${text(0, p.fontSize * 2.3, p.detail, p.fontSize * 0.9, { fill: INK_SOFT })}</g>`
}

export const placeholderSvg = (w: number, h: number, msg: string, style: LayoutStyle): string =>
  `<g font-family="${esc(style.fontFamily)}"><rect x="0.5" y="0.5" width="${n2(w - 1)}" height="${n2(h - 1)}" fill="none" stroke="#999" stroke-dasharray="3 2"/>${text(w / 2, h / 2, msg, 9, { anchor: 'middle', fill: '#666' })}</g>`
