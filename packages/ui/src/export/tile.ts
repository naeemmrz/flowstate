/**
 * Pure SVG builders for layout items. Everything is plain strings in the item's local coordinates
 * (points, origin top-left), so screen preview, SVG, PNG and PDF export are the same drawing.
 * No DOM, no engine: tests feed these fake data.
 */
import {
  contourLevels,
  contourLoops,
  contourSegments,
  type EdgeClamp,
  ellipsePolygon,
  freeSpan,
  histogramScale,
  keepsStart,
  labelAnchor,
  layoutTicks,
  type Mapper,
  makeMapper,
  markerSigned,
  nameSigns,
  nudgeLabels,
  type PlotBox,
  quadSplit,
  resolveRect,
  shapeBoxPx,
  shortenSigned,
  startCut,
} from '@flowstate/plot-engine'
import type { Shape, Tick } from '@flowstate/schemas'
import type { HistNorm, LayoutStyle } from '@flowstate/state'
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

/** Which axis titles and tick labels a plot draws (the style's defaults: all shown). */
export function axisText(style: LayoutStyle) {
  return {
    xLabel: style.showXLabel !== false,
    yLabel: style.showYLabel !== false,
    xTicks: style.showXTicks !== false,
    yTicks: style.showYTicks !== false,
  }
}

/** Space around the plotting box; hidden axis text gives its room back to the plot. */
export function tileMargins(style: LayoutStyle, hasTitle: boolean): TileMargins {
  const a = axisText(style)
  return {
    left: (a.yLabel ? style.axisFont * 1.5 : 0) + (a.yTicks ? style.tickFont * 3.4 : 0) + 4,
    right: 10,
    top: hasTitle ? style.axisFont * 1.5 + 4 : 8,
    bottom: (a.xLabel ? style.axisFont * 1.5 : 0) + (a.xTicks ? style.tickFont * 1.7 : 0) + 6,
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

/**
 * A title that fits `maxW`: smaller first (down to two thirds of its size), then shortened with an
 * ellipsis (the full text stays as a tooltip). In "sample · population · n=…" titles (plots side
 * by side differ by their sample; the count is what a reader checks) the population shows by its
 * markers ("Helios+ FoxP3−" for "Helios-PE-A+ FoxP3-Alexa Fluor™ 647-A−"), the sample loses its
 * start down to its last 12 characters (donor and condition: "…12_LINEB025"), and only then is the
 * population shortened, never to a stub ("Li…e" for "Live"): signed names keep their start and
 * signs ("Hel+ Fox−"), other names at least 8 characters.
 */
export function fitTitle(x: number, y: number, title: string, size: number, maxW: number): string {
  if (textWidth(title, size, true) <= maxW) return text(x, y, title, size, { bold: true })
  const parts = title.split(' · ')
  const tri = parts.length >= 3
  if (tri) parts[1] = markerSigned(parts[1] as string)
  const least = Math.max(5, size * 0.65)
  let fs = Math.max(size * 0.85, 5)
  const joined = () => parts.join(' · ')
  const fitsAll = () => textWidth(joined(), fs, true) <= maxW
  while (!fitsAll() && fs > least) fs = Math.max(least, fs - 0.25)
  const done = (t: string) =>
    text(x, y, t, fs, { bold: true }).replace('>', `><title>${esc(title)}</title>`)
  if (fitsAll()) return done(joined())
  // the sample keeps its end, down to `min` characters
  const trimSample = (min: number) => {
    const sample = [...(parts[0] as string)].filter((c, i) => i > 0 || c !== '…')
    for (let k = sample.length - 1; k >= min && !fitsAll(); k--)
      parts[0] = `…${sample.slice(sample.length - k).join('')}`
  }
  if (tri) {
    trimSample(12)
    if (!fitsAll()) {
      const pop = parts[1] as string
      const others = () => textWidth(parts.filter((_, i) => i !== 1).join(' ·  · '), fs, true)
      if (nameSigns(pop).length > 0) {
        const signed = shortenSigned(pop, (t) => others() + textWidth(t, fs, true) <= maxW, 3)
        if (keepsStart(signed, pop)) parts[1] = signed
      } else if ([...pop].length > 10) {
        const chars = [...pop]
        for (let k = chars.length - 1; k >= 8 && !fitsAll(); k--) {
          const head = Math.ceil(k / 2)
          parts[1] = `${chars.slice(0, head).join('')}…${chars.slice(chars.length - (k - head)).join('')}`
        }
      }
    }
    if (!fitsAll()) trimSample(6)
  }
  let t = joined()
  if (textWidth(t, fs, true) > maxW) {
    let k = t.length
    while (k > 1 && textWidth(`${t.slice(0, k)}…`, fs, true) > maxW) k--
    t = `${t.slice(0, k)}…`
  }
  return done(t)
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
  const a = axisText(style)
  const xt = layoutTicks(x.ticks, m.px, x.range[0], x.range[1], tf * 3.6)
  for (const t of xt) {
    const len = t.major ? 3.5 : 1.8
    out.push(
      `<line x1="${n2(t.px)}" y1="${n2(box.y + box.h)}" x2="${n2(t.px)}" y2="${n2(box.y + box.h + len)}" stroke="${INK}" stroke-width="0.5"/>`,
    )
    if (t.labelled && a.xTicks)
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
    if (t.labelled && a.yTicks)
      out.push(text(box.x - 5.5, t.px + tf * 0.35, t.label, tf, { anchor: 'end', fill: INK_SOFT }))
  }
  const af = style.axisFont
  if (a.xLabel)
    out.push(
      text(
        box.x + box.w / 2,
        box.y + box.h + (a.xTicks ? tf * 1.7 : 0) + af * 1.15 + 4,
        x.label,
        af,
        {
          anchor: 'middle',
        },
      ),
    )
  if (a.yLabel)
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
  /** Font size used (always the set gate label size). */
  font: number
  /** Width of the widest line. */
  w: number
  /** Full label kept as a tooltip when only the percentage fits. */
  title?: string
}

/** Event density over the plotting box (row-major, iy = 0 at the bottom), for placing labels. */
export interface Occupancy {
  counts: ArrayLike<number>
  nx: number
  ny: number
}

/** Line pitch of two-line gate labels, in em. */
const LABEL_LEADING = 1.15

// Helvetica / Arial / Liberation Sans advance widths (1/1000 em) of ASCII 32..126.
const W_REG =
  '278,278,355,556,556,889,667,222,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,222,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584'
    .split(',')
    .map(Number)
const W_BOLD =
  '278,333,474,556,556,889,722,278,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,278,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584'
    .split(',')
    .map(Number)

/** Width of a string in points at `size` (sans-serif metrics; other characters count as a digit). */
export function textWidth(s: string, size: number, bold = false): number {
  const tab = bold ? W_BOLD : W_REG
  let u = 0
  for (const ch of s) {
    const c = ch.codePointAt(0) as number
    u += c >= 32 && c <= 126 ? (tab[c - 32] as number) : c === 0xb7 ? 278 : 556
  }
  return (u * size) / 1000
}

/** Name and percentage parts of a label like `Q1 (UL)  12.5%`. */
function splitLabel(g: GateOverlay): { name: string; pct: string } {
  const t = g.text
  if (g.name && t.startsWith(g.name) && t.length > g.name.length)
    return { name: g.name, pct: t.slice(g.name.length).trim() }
  const m = /^(.*?)\s+(\S+%)$/.exec(t)
  return m ? { name: m[1] as string, pct: m[2] as string } : { name: t, pct: '' }
}

/** `s` cut in the middle ("CD8 CD1…07a+") to fit `maxW` at `font`; at least one character each side. */
export function middleEllipsis(s: string, font: number, maxW: number): string {
  if (textWidth(s, font) <= maxW) return s
  const chars = [...s]
  for (let k = chars.length - 1; k >= 2; k--) {
    const head = Math.ceil(k / 2)
    const t = `${chars.slice(0, head).join('')}…${chars.slice(chars.length - (k - head)).join('')}`
    if (textWidth(t, font) <= maxW) return t
  }
  return `${chars[0] ?? ''}…`
}

/**
 * A gate label line fitted to `maxW`: the percentage is never cut. The name is shortened in the
 * middle first; when not even a few letters fit, the percentage stands alone.
 */
export function fitGateText(
  t: string,
  name: string,
  font: number,
  maxW: number,
  /** Keep every + / − of the name (quadrant labels: the signs tell the four apart). */
  keepSigns = false,
): string {
  if (textWidth(t, font) <= maxW) return t
  const m =
    name && t.startsWith(name) && t.length > name.length
      ? { name, rest: t.slice(name.length) }
      : (() => {
          const r = /^(.*?)(\s+\S+%)$/.exec(t)
          return r ? { name: r[1] as string, rest: r[2] as string } : null
        })()
  if (!m || !/%\s*$/.test(m.rest)) return middleEllipsis(t, font, maxW)
  const pct = m.rest.trim()
  const room = maxW - textWidth(m.rest, font)
  // a signed name ("CD25+ CD127-") keeps its markers' signs, as on screen: a middle cut ("CD…7-")
  // would read as one marker
  // a name of signed markers only ("CD25+ CD127-") keeps its signs, as on screen: a middle cut
  // ("CD…7-") would read as one marker. Longer names are cut in the middle when that is all that fits.
  const markersOnly =
    nameSigns(m.name).length > 0 && m.name.replace(/\S+?[+\-−]+(?=\s|$)/g, '').trim() === ''
  const fits = (x: string) => textWidth(x, font) <= room && [...x].length >= 3
  const signed =
    keepSigns || nameSigns(m.name).length > 0
      ? shortenSigned(m.name, (x) => textWidth(x, font) <= room, 3)
      : null
  // a plain gate label never loses its start ("25+ …" for "CD25+ CD127int"): it is cut from the
  // end instead; quadrant labels keep their signs, which tell the four apart
  const startKept =
    signed !== null && !keepSigns && !keepsStart(signed, markerSigned(m.name))
      ? startCut(markerSigned(m.name), (x) => textWidth(x, font) <= room, 3)
      : signed
  const short =
    startKept !== null && (fits(startKept) || keepSigns || markersOnly)
      ? startKept
      : middleEllipsis(m.name, font, room)
  if (fits(short)) return `${short}${m.rest}`
  // markers alone may run a little past a small gate rather than leave a bare percentage that
  // names no population (as on screen, a signed name can stay a little wider)
  if (markersOnly && !keepSigns && textWidth(short, font) <= room * 1.6) return `${short}${m.rest}`
  return pct
}

type RowFit = { lines: (g: GateOverlay) => string[]; title: boolean }

/**
 * How the labels of one quadrant row (left and right corner) fit side by side in `avail` points at
 * the set font (labels are never shrunk): one line, else two lines (name / percentage), else the
 * percentage alone (the name goes in a tooltip).
 */
function fitRow(row: GateOverlay[], font: number, avail: number): RowFit {
  const width = (lines: string[]) => Math.max(...lines.map((l) => textWidth(l, font)))
  const total = (lines: (g: GateOverlay) => string[]) =>
    row.reduce((n, g) => n + width(lines(g)), 0)
  const one = (g: GateOverlay) => [g.text]
  if (total(one) <= avail) return { lines: one, title: false }
  const two = (g: GateOverlay) => {
    const { name, pct } = splitLabel(g)
    return pct ? [name, pct] : [g.text]
  }
  if (total(two) <= avail) return { lines: two, title: false }
  // the names shortened (keeping their signs) to an equal share of the row, on one line or above
  // the percentage, before the percentage alone
  const share = avail / row.length
  const short = (g: GateOverlay) => [fitGateText(g.text, g.name, font, share, true)]
  if (total(short) <= avail && row.every((g) => short(g)[0] !== splitLabel(g).pct))
    return { lines: short, title: true }
  const shortTwo = (g: GateOverlay) => {
    const { name, pct } = splitLabel(g)
    return pct ? [shortenSigned(name, (x) => textWidth(x, font) <= share, 3), pct] : [g.text]
  }
  if (total(shortTwo) <= avail) return { lines: shortTwo, title: true }
  // the percentage alone, under the marker signs when the name has any (they tell quadrants apart)
  const pctOnly = (g: GateOverlay) => {
    const { name, pct } = splitLabel(g)
    if (!pct) return [g.text]
    return nameSigns(name).length > 0 ? [shortenSigned(name, () => false), pct] : [pct]
  }
  return { lines: pctOnly, title: true }
}

/** Scores label boxes by the events under them: share of all events, plus 1 over a dense core. */
function occupancyScorer(m: Mapper, occ: Occupancy | undefined) {
  if (!occ || occ.nx < 1 || occ.ny < 1) return () => 0
  let total = 0
  let peak = 0
  for (let i = 0; i < occ.nx * occ.ny; i++) {
    const v = occ.counts[i] ?? 0
    total += v
    if (v > peak) peak = v
  }
  if (total <= 0) return () => 0
  const { x: bx, y: by, w: bw, h: bh } = m.box
  return (x0: number, y0: number, x1: number, y1: number) => {
    const i0 = Math.max(0, Math.floor(((x0 - bx) / bw) * occ.nx))
    const i1 = Math.min(occ.nx - 1, Math.ceil(((x1 - bx) / bw) * occ.nx) - 1)
    // Rows count from the bottom of the box.
    const j0 = Math.max(0, Math.floor(((by + bh - y1) / bh) * occ.ny))
    const j1 = Math.min(occ.ny - 1, Math.ceil(((by + bh - y0) / bh) * occ.ny) - 1)
    let mass = 0
    let core = false
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const v = occ.counts[j * occ.nx + i] ?? 0
        mass += v
        if (v >= peak * 0.35) core = true
      }
    return mass / total + (core ? 1 : 0)
  }
}

/**
 * Gate label positions inside the plotting box, all at the set label size. Quadrant labels go in a
 * corner of their own quadrant: the plot's corner, as on the Gating plot, unless it covers the
 * dense core (with `occ`) and a corner by the split lines (kept clear of them) covers less; each
 * row (left and right) is fitted so the two never overprint, keeping the names' signs. Other
 * labels sit above their gate, shortened only to the stretch free of other gates around them,
 * clamped inside the frame and nudged apart
 * so none overlap.
 */
export function placeGateLabels(
  m: Mapper,
  gates: GateOverlay[],
  font: number,
  occ?: Occupancy,
): PlacedLabel[] {
  const { x: bx, y: by, w: bw, h: bh } = m.box
  const pad = Math.max(2.5, font * 0.45)
  const quad = (g: GateOverlay) => {
    if (!g.text || g.shape.kind !== 'rect') return null
    const qs = quadSplit(g.shape)
    if (!qs) return null
    return { left: g.shape.x[0] === null, top: g.shape.y[1] === null, split: qs }
  }
  const score = occupancyScorer(m, occ)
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
      const lines = fit.lines(g).map((l) => fitGateText(l, g.name, font, bw - 2 * pad, true))
      const w = Math.max(...lines.map((l) => textWidth(l, font)))
      const extra = (lines.length - 1) * font * LABEL_LEADING
      const h = font * 1.05 + extra
      // The quadrant in box coordinates.
      const sx = Math.min(bx + bw, Math.max(bx, m.px(q.split.x)))
      const sy = Math.min(by + bh, Math.max(by, m.py(q.split.y)))
      const qx0 = q.left ? bx : sx
      const qx1 = q.left ? sx : bx + bw
      const qy0 = q.top ? by : sy
      const qy1 = q.top ? sy : by + bh
      const fits = w + 2 * pad + font * 0.5 <= qx1 - qx0 && h + 2 * pad + font * 0.4 <= qy1 - qy0
      // Corners: the plot's own corner first, then the ones by the split lines.
      const corners: [boolean, boolean][] = [
        [q.left, q.top],
        [!q.left, q.top],
        [q.left, !q.top],
        [!q.left, !q.top],
      ]
      let b = { x: 0, y: 0, anchor: 'start' as 'start' | 'end', s: Number.POSITIVE_INFINITY }
      for (const [rank, [atLeft, atTop]] of corners.entries()) {
        // the plot's own corner unless the label would cover the dense core there
        if (rank > 0 && (!fits || b.s < 1)) break
        // by a split line, a wider gap so the line never cuts into the text
        const gx = atLeft !== q.left ? font * 0.5 : 0
        const gy = atTop !== q.top ? font * 0.4 : 0
        const x = atLeft ? qx0 + pad + gx : qx1 - pad - gx
        const y = atTop ? qy0 + pad + gy + font * 0.8 : qy1 - pad - gy - font * 0.22 - extra
        const lx = atLeft ? x : x - w
        const s = score(lx, y - font * 0.85, lx + w, y - font * 0.85 + h) + rank * 0.0005
        if (s < b.s) b = { x, y, anchor: atLeft ? 'start' : 'end', s }
      }
      out.push({
        id: g.id,
        x: b.x,
        y: b.y,
        anchor: b.anchor,
        text: lines.join(' '),
        lines,
        font,
        w,
        ...(fit.title ? { title: g.text } : {}),
      })
      continue
    }
    // as wide as the free stretch around it (its gate's width, or a few letters and the
    // percentage, at least), as on the plot: never over another gate, not cut where nothing is
    const at = labelAnchor(g.shape, m)
    if (!at) continue
    const y = Math.min(by + bh - pad - font * 0.22, Math.max(by + pad + font * 0.8, at[1]))
    const others = gates.flatMap((o) => {
      if (o.id === g.id || o.shape.kind === 'boolean') return []
      const b = shapeBoxPx(o.shape, m)
      // with the room its own label takes above it
      return b ? [{ ...b, y0: b.y0 - font * 1.4 }] : []
    })
    const [lo, hi] = freeSpan(
      at[0],
      { y0: y - font * 0.95, y1: y + font * 0.25 },
      bx + pad,
      bx + bw - pad,
      others,
      font * 0.5,
    )
    const rest = splitLabel(g).pct
    const least = textWidth(`Wwww  ${rest}`, font)
    const room = Math.min(
      bw - 2 * pad,
      Math.max(least, gateWidthPx(g.shape, m), (hi - lo) / LABEL_SLACK),
    )
    let text = fitGateText(g.text, g.name, font, room)
    let lines = [text]
    // a name that would be cut on one line goes whole above its percentage when that fits
    // ("CD25+ CD127int" / "1.97%", or "CD25+" / "CD127int" / "1.97%" by a narrow gate)
    const { name: whole, pct: share } = splitLabel(g)
    const named = markerSigned(whole)
    if (text !== g.text && share) {
      // whole on one line above the percentage, else its words on up to three lines
      const words = named.split(' ')
      const wrapped: string[] = []
      for (const word of words) {
        const last = wrapped[wrapped.length - 1]
        if (last !== undefined && textWidth(`${last} ${word}`, font) <= room)
          wrapped[wrapped.length - 1] = `${last} ${word}`
        else wrapped.push(word)
      }
      if (wrapped.length <= 3 && wrapped.every((l) => textWidth(l, font) <= room)) {
        lines = [...wrapped, share]
        text = `${named} ${share}`
      }
    }
    const w = Math.max(...lines.map((l) => textWidth(l, font)))
    // room for a screen font wider than the width table (an on-screen fallback for Helvetica)
    const half = Math.min((w * LABEL_SLACK) / 2, bw / 2 - pad)
    const inSpan = 2 * half <= hi - lo ? Math.min(hi - half, Math.max(lo + half, at[0])) : at[0]
    const cx = Math.min(bx + bw - pad - half, Math.max(bx + pad + half, inSpan))
    out.push({
      id: g.id,
      x: cx,
      y,
      anchor: 'middle',
      text,
      lines,
      font,
      w,
      ...(lines.length > 1 || text === g.text ? {} : { title: g.text }),
    })
  }
  // Quadrant labels come first, so they keep their corners and the others move.
  const boxes = out.map((l) => {
    const h = l.font * (1.2 + (l.lines.length - 1) * LABEL_LEADING)
    return {
      id: l.id,
      x: labelLeft(l) + l.w / 2,
      y: l.y - l.font * 0.95 + h / 2,
      w: l.w * LABEL_SLACK + 2,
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

/** Width of a gate on the plot, in the mapper's units (what its label is fitted to). */
function gateWidthPx(s: Shape, m: Mapper): number {
  const span = (xs: number[]) => (xs.length > 0 ? Math.max(...xs) - Math.min(...xs) : 0)
  const clip = (v: number) => Math.min(m.box.x + m.box.w, Math.max(m.box.x, v))
  switch (s.kind) {
    case 'rect': {
      const r = resolveRect(s, m)
      return Math.abs(clip(m.px(r.x1)) - clip(m.px(r.x0)))
    }
    case 'range':
      return Math.abs(clip(m.px(s.x[1] ?? m.xr[1])) - clip(m.px(s.x[0] ?? m.xr[0])))
    case 'polygon':
      return span(s.points.map((p) => clip(m.px(p[0]))))
    case 'ellipse':
      return span(ellipsePolygon(s, 24).map((p) => clip(m.px(p[0]))))
    default:
      return Number.POSITIVE_INFINITY
  }
}

/** Width allowance for screen fonts that run wider than the Helvetica metrics used here. */
const LABEL_SLACK = 1.12

/** Left edge of a placed label. */
const labelLeft = (l: PlacedLabel) =>
  l.anchor === 'start' ? l.x : l.anchor === 'end' ? l.x - l.w : l.x - l.w / 2

/**
 * SVG of a placed gate label: a semi-opaque white halo behind the text, so it reads over events,
 * then one `<text>` per line; a shortened label keeps a tooltip.
 */
export function gateLabelSvg(l: PlacedLabel): string {
  const lead = l.font * LABEL_LEADING
  const hp = Math.max(1, l.font * 0.15)
  const halo = `<rect x="${n2(labelLeft(l) - hp)}" y="${n2(l.y - l.font * 0.8 - hp)}" width="${n2(l.w + 2 * hp)}" height="${n2(l.font * 1.02 + (l.lines.length - 1) * lead + 2 * hp)}" rx="${n2(hp)}" fill="#ffffff" fill-opacity="0.72"/>`
  return (
    halo +
    l.lines
      .map((line, i) => {
        const t = text(l.x, l.y + i * lead, line, l.font, { anchor: l.anchor })
        return l.title && i === 0 ? t.replace('>', `><title>${esc(l.title)}</title>`) : t
      })
      .join('')
  )
}

/** Gate outlines are clipped this far (points) outside the plotting box. */
export const CLIP_MARGIN = 2000

/** A closed polygon clipped to an axis-aligned rectangle (Sutherland-Hodgman). */
export function clipPolygon(
  pts: [number, number][],
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): [number, number][] {
  const edges: [
    (p: [number, number]) => boolean,
    (a: [number, number], b: [number, number]) => [number, number],
  ][] = [
    [(p) => p[0] >= x0, (a, b) => [x0, a[1] + ((b[1] - a[1]) * (x0 - a[0])) / (b[0] - a[0])]],
    [(p) => p[0] <= x1, (a, b) => [x1, a[1] + ((b[1] - a[1]) * (x1 - a[0])) / (b[0] - a[0])]],
    [(p) => p[1] >= y0, (a, b) => [a[0] + ((b[0] - a[0]) * (y0 - a[1])) / (b[1] - a[1]), y0]],
    [(p) => p[1] <= y1, (a, b) => [a[0] + ((b[0] - a[0]) * (y1 - a[1])) / (b[1] - a[1]), y1]],
  ]
  let out = pts.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))
  for (const [inside, cut] of edges) {
    const src = out
    out = []
    for (let i = 0; i < src.length; i++) {
      const a = src[i] as [number, number]
      const b = src[(i + 1) % src.length] as [number, number]
      if (inside(a)) {
        out.push(a)
        if (!inside(b)) out.push(cut(a, b))
      } else if (inside(b)) out.push(cut(a, b))
    }
  }
  return out
}

/** Gate outlines and labels for gates drawn on exactly this plot's axes. */
export function gatesSvg(
  m: Mapper,
  gates: GateOverlay[],
  style: LayoutStyle,
  occ?: Occupancy,
): string {
  const out: string[] = []
  // Outlines are clipped at the frame (axis limits can cut through a gate). The id depends only on
  // the box, which is in the tile's own coordinates, so tiles sharing it clip identically.
  const { x: cx, y: cy, w: cw, h: ch } = m.box
  const clip = `fs-clip-${[cx, cy, cw, ch].map((v) => Math.round(v * 100)).join('-')}`
  out.push(
    `<clipPath id="${clip}"><rect x="${n2(cx)}" y="${n2(cy)}" width="${n2(cw)}" height="${n2(ch)}"/></clipPath><g clip-path="url(#${clip})">`,
  )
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
      const { x, y, w, h } = m.box
      const cx = (v: number) => Math.min(x + w + CLIP_MARGIN, Math.max(x - CLIP_MARGIN, v))
      const cy = (v: number) => Math.min(y + h + CLIP_MARGIN, Math.max(y - CLIP_MARGIN, v))
      const x0 = cx(m.px(r.x0))
      const x1 = cx(m.px(r.x1))
      const y0 = cy(m.py(r.y1))
      const y1 = cy(m.py(r.y0))
      out.push(
        `<rect x="${n2(Math.min(x0, x1))}" y="${n2(Math.min(y0, y1))}" width="${n2(Math.abs(x1 - x0))}" height="${n2(Math.abs(y1 - y0))}" ${stroke}/>`,
      )
    } else if (s.kind === 'range') {
      const { x, w, y, h } = m.box
      const cx = (v: number) => Math.min(x + w + CLIP_MARGIN, Math.max(x - CLIP_MARGIN, v))
      const a = cx(m.px(s.x[0] ?? m.xr[0]))
      const b = cx(m.px(s.x[1] ?? m.xr[1]))
      out.push(`<path d="M${n2(a)} ${n2(y + h)}V${n2(y + 4)}H${n2(b)}V${n2(y + h)}" ${stroke}/>`)
    } else if (s.kind === 'polygon' || s.kind === 'ellipse') {
      const raw = (s.kind === 'polygon' ? s.points : ellipsePolygon(s, 64)).map((p) => m.toPx(p))
      // Open gates reach far outside the plot: clipped to the box plus a margin, so files hold
      // small coordinates while the part inside the frame is drawn exactly.
      const { x, y, w, h } = m.box
      const pts = clipPolygon(
        raw,
        x - CLIP_MARGIN,
        y - CLIP_MARGIN,
        x + w + CLIP_MARGIN,
        y + h + CLIP_MARGIN,
      )
      if (pts.length >= 2)
        out.push(`<path d="M${pts.map((p) => `${n2(p[0])} ${n2(p[1])}`).join('L')}Z" ${stroke}/>`)
    }
  }
  out.push('</g>')
  // A gate label size of 0 hides the labels (the outlines stay).
  if (style.showGateLabels && gl > 0)
    for (const l of placeGateLabels(m, gates, gl, occ)) out.push(gateLabelSvg(l))
  return out.join('')
}

export interface PlotTileSpec {
  w: number
  h: number
  style: LayoutStyle
  title: string | null
  kind: 'density' | 'contour' | 'dot' | 'histogram'
  x: AxisSpec
  /** Ignored for histograms (the axis follows `histNorm`). */
  y: AxisSpec
  /** Raster of the plotting box (density or dot plots), as a data URL. */
  imageHref: string | null
  /**
   * Smoothed density field for contour lines (row-major, iy = 0 at the bottom); `max` is the top
   * of the on-scale density (edge piles left out), which sets the contour levels.
   */
  grid: {
    counts: ArrayLike<number>
    nx: number
    ny: number
    max: number
    /** Absolute levels; unset: 9 log-spaced levels up to `max`. */
    levels?: number[]
  } | null
  /** Contour drawing: line width (pt), a colour per level, fill between levels (stacked layers). */
  contour?: { width: number; colors: string[]; fill: boolean; fillAlpha: number } | undefined
  /** Histogram bins (counts). */
  hist: ArrayLike<number> | null
  /** Edge bins of `hist` that hold clamped (off-scale) events. */
  histClamp?: EdgeClamp
  /** Histogram y scale (default: % of max). */
  histNorm?: HistNorm
  /** Where the events are, so gate labels avoid the populations. */
  occupancy?: Occupancy
  gates: GateOverlay[]
}

export const HIST_NORM_LABELS: Record<HistNorm, string> = {
  max: '% of max',
  count: 'Count',
  total: '% of total',
}

/** Share of the plot height the tallest bin reaches (the rest is headroom). */
export const HIST_HEADROOM = 0.9

/** A histogram line in y-axis units, smoothed, with clamped edge bins left out. */
interface HistLine {
  vals: Float32Array
  /** Tallest value (y-axis units). */
  peak: number
  clamp?: EdgeClamp | undefined
}

function histLine(bins: ArrayLike<number>, norm: HistNorm, clamp?: EdgeClamp): HistLine {
  const { counts, max } = histogramScale(bins, clamp, 2)
  let total = 0
  for (let i = 0; i < bins.length; i++) total += bins[i] ?? 0
  const k =
    norm === 'max'
      ? max > 0
        ? 100 / max
        : 0
      : norm === 'total'
        ? total > 0
          ? 100 / total
          : 0
        : 1
  const vals = counts.map((v) => v * k)
  return { vals, peak: max * k, clamp }
}

/** Round number at or above `v`: 1, 2, 2.5 or 5 times a power of ten. */
function niceStep(v: number): number {
  const p = 10 ** Math.floor(Math.log10(v))
  const f = v / p
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p
}

const tickText = (v: number, norm: HistNorm) => {
  if (norm === 'count' && v >= 10000) return `${Number((v / 1000).toPrecision(4))}K`
  return String(Number(v.toPrecision(6)))
}

/** Y axis of a histogram: the tallest line at HIST_HEADROOM of the height, ticks in round steps. */
export function histAxis(norm: HistNorm, peak: number): AxisSpec {
  const label = HIST_NORM_LABELS[norm]
  if (norm === 'max' || !(peak > 0))
    return {
      range: [0, 100 / HIST_HEADROOM],
      ticks: [0, 25, 50, 75, 100].map((v) => ({ value: v, label: String(v), major: true })),
      label,
    }
  const top = peak / HIST_HEADROOM
  const step = niceStep(peak / 4)
  const ticks = []
  for (let v = 0; v <= top + 1e-9; v += step)
    ticks.push({ value: v, label: tickText(v, norm), major: true })
  return { range: [0, top], ticks, label }
}

/**
 * Histogram outline. Edge bins holding events the scale clamped (below a log axis minimum, say) are
 * left out of the line and of the scaling, so the pile cannot flatten it. The line runs from frame
 * edge to frame edge (or to the pile bin), so it does not start part-way into the plot.
 */
function histPath(m: Mapper, line: HistLine, close: boolean): string {
  const sm = line.vals
  const n = sm.length
  if (n === 0 || !(line.peak > 0)) return ''
  const clamp = line.clamp
  const [x0, x1] = m.xr
  const at = (f: number) => m.px(x0 + f * (x1 - x0))
  const xs = (i: number) => at((i + 0.5) / n)
  const ys = (v: number) => m.py(Math.min(m.yr[1], Math.max(0, v)))
  const i0 = clamp?.clampedLow ? 1 : 0
  const i1 = clamp?.clampedHigh ? n - 2 : n - 1
  if (i1 < i0) return ''
  const left = at(i0 / n)
  const right = at((i1 + 1) / n)
  let d = `M${n2(left)} ${n2(m.py(0))}L${n2(left)} ${n2(ys(sm[i0] ?? 0))}`
  for (let i = i0; i <= i1; i++) d += `L${n2(xs(i))} ${n2(ys(sm[i] ?? 0))}`
  d += `L${n2(right)} ${n2(ys(sm[i1] ?? 0))}L${n2(right)} ${n2(m.py(0))}`
  return close ? `${d}Z` : d
}

/** Contour lines (and optional fill layers) of a smoothed density field, one path per level. */
function contoursSvg(
  m: Mapper,
  g: NonNullable<PlotTileSpec['grid']>,
  c: PlotTileSpec['contour'],
): string {
  const [x0, x1] = m.xr
  const [y0, y1] = m.yr
  const px = (gx: number) => m.px(x0 + ((gx + 0.5) / g.nx) * (x1 - x0))
  const py = (gy: number) => m.py(y0 + ((gy + 0.5) / g.ny) * (y1 - y0))
  const fills: string[] = []
  const lines: string[] = []
  const levels = g.levels ?? contourLevels(g.max, 9)
  const width = c?.width ?? 1
  levels.forEach((lv, i) => {
    const color = c?.colors[i] ?? INK
    if (c?.fill) {
      let d = ''
      for (const loop of contourLoops(g.counts, g.nx, g.ny, lv)) {
        d += `M${n2(px(loop[0] as number))} ${n2(py(loop[1] as number))}`
        for (let k = 2; k + 1 < loop.length; k += 2)
          d += `L${n2(px(loop[k] as number))} ${n2(py(loop[k + 1] as number))}`
        d += 'Z'
      }
      if (d)
        fills.push(
          `<path d="${d}" fill="${color}" fill-opacity="${n2(c.fillAlpha)}" fill-rule="evenodd" stroke="none"/>`,
        )
    }
    const seg = contourSegments(g.counts, g.nx, g.ny, lv)
    if (seg.length === 0) return
    let d = ''
    for (let k = 0; k + 3 < seg.length; k += 4)
      d += `M${n2(px(seg[k] as number))} ${n2(py(seg[k + 1] as number))}L${n2(px(seg[k + 2] as number))} ${n2(py(seg[k + 3] as number))}`
    lines.push(
      `<path d="${d}" fill="none" stroke="${color}" stroke-width="${n2(width)}" stroke-linecap="round"/>`,
    )
  })
  return fills.join('') + lines.join('')
}

export function plotTileSvg(p: PlotTileSpec): string {
  const hasTitle = !!p.title
  const box = plotBoxOf(p.w, p.h, p.style, hasTitle)
  const isHist = p.kind === 'histogram'
  const norm = p.histNorm ?? 'max'
  const line = isHist && p.hist ? histLine(p.hist, norm, p.histClamp) : null
  const yAxis: AxisSpec = isHist ? histAxis(norm, line?.peak ?? 0) : p.y
  const m = makeMapper(box, p.x.range, yAxis.range)
  const out: string[] = [`<g font-family="${esc(p.style.fontFamily)}">`]
  if (p.title)
    out.push(
      fitTitle(box.x, p.style.axisFont * 1.25 + 1, p.title, p.style.axisFont, p.w - box.x - 2),
    )
  out.push(
    `<rect x="${n2(box.x)}" y="${n2(box.y)}" width="${n2(box.w)}" height="${n2(box.h)}" fill="#ffffff"/>`,
  )
  if (line) {
    out.push(`<path d="${histPath(m, line, true)}" fill="#c9ced6" stroke="none"/>`)
    out.push(
      `<path d="${histPath(m, line, false)}" fill="none" stroke="${INK}" stroke-width="0.9" stroke-linejoin="round"/>`,
    )
  } else if (p.kind === 'contour' && p.grid) {
    // Outlier dots (an image) lie under the fill and the lines.
    if (p.imageHref)
      out.push(
        `<image x="${n2(box.x)}" y="${n2(box.y)}" width="${n2(box.w)}" height="${n2(box.h)}" preserveAspectRatio="none" xlink:href="${p.imageHref}"/>`,
      )
    out.push(contoursSvg(m, p.grid, p.contour))
  } else if (p.imageHref) {
    out.push(
      `<image x="${n2(box.x)}" y="${n2(box.y)}" width="${n2(box.w)}" height="${n2(box.h)}" preserveAspectRatio="none" xlink:href="${p.imageHref}"/>`,
    )
  }
  if (p.style.showGates && p.gates.length > 0) out.push(gatesSvg(m, p.gates, p.style, p.occupancy))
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
  /** Y scale (default: each series as % of its own max). */
  histNorm?: HistNorm
  /** A short line under the plot (the samples left out), kept inside the box. */
  note?: string
}

/** Height a note under an overlay takes (one line of tick-size text). */
export const overlayNoteH = (style: LayoutStyle) => Math.max(5, style.tickFont * 0.9) * 1.5

/** Legend geometry: rows per column (it wraps into more columns when the box is short), column width. */
function legendGrid(
  p: Pick<OverlayTileSpec, 'w' | 'style' | 'series'>,
  boxH: number,
): { perCol: number; cols: number; colW: number; lead: number } {
  const fs = p.style.tickFont
  const lead = fs * 1.35
  const perCol = Math.max(1, Math.floor((boxH - 6) / lead))
  const cols = Math.max(1, Math.ceil(p.series.length / perCol))
  const longest = Math.max(0, ...p.series.map((s) => s.label.length))
  const colW = Math.min((p.w * 0.45) / cols, longest * fs * 0.52 + 26)
  return { perCol, cols, colW, lead }
}

/** Width reserved right of the plot for an outside legend. */
export function legendReserve(
  p: Pick<OverlayTileSpec, 'w' | 'h' | 'style' | 'series' | 'title'>,
): number {
  const g = legendGrid(p, plotBoxOf(p.w, p.h, p.style, !!p.title).h)
  return Math.min(p.w * 0.45, g.cols * g.colW + 4)
}

/** Overlaid histograms: one thin line per series, fixed colours, legend whenever there are two or more. */
export function overlayTileSvg(p: OverlayTileSpec): string {
  if (p.note) {
    const nh = overlayNoteH(p.style)
    const fs = Math.max(5, p.style.tickFont * 0.9)
    const { note: _, ...plain } = p
    const body = overlayTileSvg({ ...plain, h: Math.max(30, p.h - nh) })
    let t = p.note
    for (let k = t.length - 1; k > 4 && textWidth(t, fs) > p.w - 4; k--)
      t = `${p.note.slice(0, k)}…`
    return `${body}<text x="2" y="${n2(p.h - fs * 0.35)}" font-size="${n2(fs)}" fill="#666666" font-family="${esc(p.style.fontFamily)}" data-testid="overlay-note">${esc(t)}<title>${esc(p.note)}</title></text>`
  }
  const outside = p.legend === 'outside' && p.series.length >= 2
  const reserve = outside ? legendReserve(p) : 0
  const full = plotBoxOf(p.w, p.h, p.style, !!p.title)
  const box = { ...full, w: Math.max(20, full.w - reserve) }
  const norm = p.histNorm ?? 'max'
  const lines = p.series.map((s) => histLine(s.bins, norm, s.clamp))
  const yAxis = histAxis(norm, Math.max(0, ...lines.map((l) => l.peak)))
  const m = makeMapper(box, p.x.range, yAxis.range)
  const out: string[] = [`<g font-family="${esc(p.style.fontFamily)}">`]
  if (p.title)
    out.push(
      fitTitle(box.x, p.style.axisFont * 1.25 + 1, p.title, p.style.axisFont, p.w - box.x - 2),
    )
  out.push(
    `<rect x="${n2(box.x)}" y="${n2(box.y)}" width="${n2(box.w)}" height="${n2(box.h)}" fill="#ffffff"/>`,
  )
  for (const [i, s] of p.series.entries()) {
    out.push(
      `<path d="${histPath(m, lines[i] as HistLine, false)}" fill="none" stroke="${esc(s.color)}" stroke-width="1.4" stroke-linejoin="round"/>`,
    )
  }
  out.push(axesSvg(m, p.x, yAxis, p.style))
  if (p.series.length >= 2) {
    const fs = p.style.tickFont
    // Many series wrap into further columns instead of running off the box.
    const g = legendGrid(p, box.h)
    for (const [i, s] of p.series.entries()) {
      const col = Math.floor(i / g.perCol)
      const y = box.y + 6 + fs + (i % g.perCol) * g.lead
      // Inside: right-aligned in the box, columns leftwards. Outside: right of the box, rightwards.
      const x = outside ? box.x + box.w + 8 + col * g.colW : box.x + box.w - 6 - col * g.colW
      // a long name first drops its count ("(n=…)"), then loses its middle (sample names share
      // their start); it never runs off the item
      const fits = (t: string) => t.length * fs * 0.52 + 26 <= g.colW
      const bare = s.label.replace(/ \(n=[\d,]+\)$/, '')
      const label = fits(s.label)
        ? s.label
        : fits(bare)
          ? bare
          : middleEllipsis(bare, fs, Math.max(fs * 3, g.colW - 24))
      out.push(
        outside
          ? `<line x1="${n2(x)}" y1="${n2(y - fs * 0.32)}" x2="${n2(x + 12)}" y2="${n2(y - fs * 0.32)}" stroke="${esc(s.color)}" stroke-width="1.8"/>`
          : `<line x1="${n2(x - 16)}" y1="${n2(y - fs * 0.32)}" x2="${n2(x - 4)}" y2="${n2(y - fs * 0.32)}" stroke="${esc(s.color)}" stroke-width="1.8"/>`,
        outside
          ? text(x + 16, y, label, fs, { anchor: 'start' })
          : text(x - 20, y, label, fs, { anchor: 'end' }),
      )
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

/** Row pitch of a layout table. */
export const tableRowHeight = (fontSize: number): number => fontSize * 1.55
/** Height at which a layout table shows its header and `rows` rows. */
export const tableHeightFor = (rows: number, fontSize: number): number =>
  Math.ceil(tableRowHeight(fontSize) * (rows + 1) + 2)

export function tableSvg(p: TableSpec): string {
  const fs = p.fontSize
  const rowH = tableRowHeight(fs)
  // Rows that fit under the header; when not all do, the last line says how many are left out.
  const fit = Math.max(0, Math.floor((p.h + 1) / rowH) - 1)
  const keep = p.rows.length > fit ? Math.max(0, fit - 1) : p.rows.length
  const hidden = p.rows.length - keep
  const shown = p.rows.slice(0, keep)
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
  shown.forEach((r, ri) => {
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
  if (hidden > 0)
    out.push(
      text(
        2,
        rowH * (keep + 1) + rowH * 0.72,
        `+${hidden} row${hidden === 1 ? '' : 's'} not shown`,
        fs,
        { fill: INK_SOFT },
      ),
    )
  const bottom = rowH * (keep + (hidden > 0 ? 1 : 0) + 1)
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
