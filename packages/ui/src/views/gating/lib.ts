import { magneticPolygon, quadSplit } from '@flowstate/plot-engine'
import type { Dim, Gate, ParamInfo, Shape, TransformSpec } from '@flowstate/schemas'
import {
  type GateDoc,
  type GroupDoc,
  mappedParam,
  type PlotView,
  type SampleDoc,
  transformFor,
  type WorkspaceDoc,
} from '@flowstate/state'
import { defaultSpecFor } from '../compensation/transforms'

export const ROOT_KEY = 'root'
export const popKey = (pop: string | null): string => pop ?? ROOT_KEY

export const paramLabel = (p: Pick<ParamInfo, 'name' | 'stain'>): string =>
  p.stain && p.stain !== p.name ? `${p.name} · ${p.stain}` : p.name

/** A fluorochrome, dye or reporter as cytometers write it after the marker in $PnS. */
const FLUOR = new RegExp(
  `^(?:${[
    'PE(?:[- ]?(?:Cy\\d(?:\\.\\d)?|Cy\\d\\.?\\d|Dazzle\\s*594|CF\\d{3}|Fire\\s*\\d{3}|Texas\\s*Red|eFluor\\s*\\d{3}|Vio\\s*\\d{3}|Alexa\\s*Fluor\\S*\\s*\\d{3}))*',
    'APC(?:[- ]?(?:Cy\\d(?:\\.\\d)?|H7|R700|Fire\\s*\\d{3}|eFluor\\s*\\d{3}|Vio\\s*\\d{3}|Alexa\\s*Fluor\\S*\\s*\\d{3}))*',
    'PerCP(?:[- ]?(?:Cy\\d(?:\\.\\d)?|eFluor\\s*\\d{3}|Vio\\s*\\d{3}))*',
    'FITC',
    'BUV\\s*\\d{3}',
    'BV\\s*\\d{3}',
    'BB\\s*\\d{3}',
    'Brilliant\\s+(?:Violet|Ultraviolet|UltraViolet|Blue)\\S*\\s*\\d{3}',
    'Alexa\\s*Fluor\\S*\\s*\\d{3}',
    'AF\\s*\\d{3}',
    'eFluor\\s*\\d{3}',
    'Pacific\\s*(?:Blue|Orange)',
    'Super\\s*Bright\\s*\\d{3}',
    'SB\\s*\\d{3}',
    'Spark\\s*\\w*\\s*\\d{3}',
    'NovaFluor\\s*\\w+(?:\\s*\\d{3})?',
    'Qdot\\s*\\d{3}',
    'DyLight\\s*\\d{3}',
    'iFluor\\s*\\d{3}',
    'Cy\\d(?:\\.\\d)?',
    'Zombie\\s*\\w+',
    'LIVE\\s*/\\s*DEAD.*',
    'Fixable\\s.*',
    'Viability\\s.*',
    'DAPI',
    '7-?AAD',
    'Hoechst.*',
    'E?[GYCB]FP',
    'mCherry',
    'tdTomato',
    'mNeonGreen',
    'Venus',
  ].join('|')})(?:[-_ ][AHW])?$`,
  'i',
)

/**
 * The marker of a stain label ($PnS) that also names its fluorochrome and channel feature, as the
 * Attune and other cytometers write them: "Helios-PE-A" → "Helios", "CD127-Brilliant Violet 421-A"
 * → "CD127", "LD-Fixable Near IR-A" → "LD". The first cut after which the rest is a fluorochrome
 * (with an optional "-A" / "-H" / "-W") wins, so "HLA-DR-PE" keeps "HLA-DR". A label that is not
 * marker plus fluorochrome is kept as it is; a lone fluorochrome loses only its "-A".
 */
export function stainMarker(stain: string): string {
  const s = stain.trim()
  for (let i = 1; i < s.length; i++) {
    if (!/[-_ ]/.test(s[i] as string)) continue
    const head = s.slice(0, i).trim()
    if (head && FLUOR.test(s.slice(i + 1).trim())) return head
  }
  return FLUOR.test(s) ? s.replace(/[-_ ][AHW]$/i, '') : s
}

/**
 * Marker name for phenotype labels: the stain ($PnS, without its fluorochrome) when present, else a short channel name
 * (no "-A"/"-H", no "FLR" detector tail, only the first word of "CD8 PerCP-Cy55 FLR-A").
 */
export const markerName = (name: string, stain?: string | null): string => {
  const s = stain?.trim()
  if (s) return stainMarker(s)
  const short = name
    .replace(/-[AHW]$/i, '')
    .replace(/\s+FLR?\d*$/i, '')
    .trim()
  return short.split(/\s+/)[0] || name
}

/**
 * Quadrant names like FlowJo ("CD4− CD8+"), clockwise from upper-left (UL, UR, LR, LL):
 * x marker then y marker, "+" above / right of the centre, "−" below / left.
 */
export function quadNames(
  x: Pick<ParamInfo, 'name' | 'stain'> | string,
  y: Pick<ParamInfo, 'name' | 'stain'> | string,
  prefix = false,
): string[] {
  const m = (p: Pick<ParamInfo, 'name' | 'stain'> | string) =>
    typeof p === 'string' ? markerName(p) : markerName(p.name, p.stain)
  const [mx, my] = [m(x), m(y)]
  const signs: [string, string][] = [
    ['−', '+'],
    ['+', '+'],
    ['+', '−'],
    ['−', '−'],
  ]
  return signs.map(([sx, sy], i) => `${prefix ? `Q${i + 1}: ` : ''}${mx}${sx} ${my}${sy}`)
}

const isFluor = (p: ParamInfo) => p.kind === 'fluor' || p.kind === 'mass'

/** Sensible first axes: scatter for the root population, the first two markers below it. */
/**
 * A technical channel of a mass cytometry file (not a marker): time, event length, DNA
 * intercalators, beads, Gaussian parameters, cisplatin live/dead.
 */
export function isTechnical(p: { name: string; stain?: string | null | undefined }): boolean {
  const TECH =
    /^(time|event_?length|cell_?length|dna\d*|ir19[13]|ce140|beads?\d*|center|offset|width|residual|pt19[4-8]|cisplatin|live_?dead|viability|barcode)/i
  return [p.name, p.stain ?? ''].some((t) => {
    const w = t.trim()
    // "191Ir_DNA1", "140Ce_Bead", "195Pt_cisplatin": the label part after the mass and metal too
    return w !== '' && (TECH.test(w) || TECH.test(w.replace(/^\d+[A-Za-z]{1,2}_?/, '')))
  })
}

export function defaultView(doc: WorkspaceDoc, sample: SampleDoc, pop: string | null): PlotView {
  // Time is never a default axis; a file with one other parameter opens on its histogram.
  const plottable = sample.params.filter((p) => p.kind !== 'time')
  const ps = plottable.length > 0 ? plottable : sample.params
  const byName = (n: string) => ps.find((p) => p.name.toUpperCase() === n)
  let x: ParamInfo | undefined
  let y: ParamInfo | undefined
  const hasScatter = ps.some((p) => /^(FSC|SSC)/i.test(p.name))
  const masses = hasScatter ? [] : ps.filter((p) => !!p.stain?.trim() && !isTechnical(p))
  if (pop === null && masses.length >= 2) {
    // mass cytometry (no FSC / SSC): the first two marker channels, not Cell_length vs a marker
    x = masses[0]
    y = masses[1]
  } else if (pop === null) {
    x = byName('FSC-A') ?? ps.find((p) => p.kind === 'scatter') ?? ps[0]
    y =
      byName('SSC-A') ?? ps.find((p) => p.kind === 'scatter' && p !== x) ?? ps.find((p) => p !== x)
  } else {
    const markers = ps.filter(isFluor)
    x = markers[0] ?? ps[0]
    y = markers[1] ?? ps.find((p) => p !== x)
  }
  const xp = x ?? ps[0]
  const yp = y ?? xp
  const dim = (p: ParamInfo | undefined): Dim => ({
    param: p?.name ?? '',
    transform: p ? transformFor(doc, sample.id, p.name) : { type: 'linear' },
  })
  if (ps.length < 2) return { x: dim(xp), y: null, kind: 'histogram', xRange: null, yRange: null }
  return { x: dim(xp), y: dim(yp), kind: 'density', xRange: null, yRange: null }
}

/**
 * The plot shown for a population: its remembered view; else the axes its child gates were drawn
 * on; else its parent's axes (so drilling in keeps the plot you gated on); scatter at the root.
 */
export function resolveView(
  doc: WorkspaceDoc,
  sample: SampleDoc,
  group: GroupDoc,
  pop: string | null,
  seen: ReadonlySet<string> = new Set(),
): PlotView {
  const stored = group.views[popKey(pop)]
  const v =
    stored ??
    (pop === null || seen.has(pop)
      ? defaultView(doc, sample, pop)
      : inherited(doc, sample, group, pop, seen))
  return mapView(sample, v)
}

/** A view with its axes on the sample's mapped channels (see `mappedParam`). */
function mapView(sample: SampleDoc, v: PlotView): PlotView {
  if (!sample.paramMap) return v
  const m = (d: Dim | null): Dim | null => {
    const to = d && mappedParam(sample, d.param)
    return d && to && to !== d.param ? { ...d, param: to } : d
  }
  const x = m(v.x)
  const y = m(v.y)
  return x === v.x && y === v.y ? v : { ...v, x: x as Dim, y }
}

/**
 * A gating command with the sample's mapped channels put back to the group's own parameter names:
 * views and gates are shared by every sample of the group, so a plot or gate made while looking at
 * a mapped sample must not store that sample's channel.
 */
export function unmapCommand<C extends { type: string }>(sample: SampleDoc, cmd: C): C {
  const map = sample.paramMap
  if (!map || !['setView', 'addGate', 'addGates', 'updateGate'].includes(cmd.type)) return cmd
  // one source per channel (setParamMap keeps it so); should an old file hold two, the first wins
  const back = new Map<string, string>()
  for (const [from, to] of Object.entries(map)) if (!back.has(to)) back.set(to, from)
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk)
    if (!v || typeof v !== 'object') return v
    const o = v as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(o)) out[k] = walk(x)
    // a Dim: { param, transform }
    if (typeof o.param === 'string' && 'transform' in o && back.has(o.param))
      out.param = back.get(o.param)
    return out
  }
  return walk(cmd) as C
}

/**
 * An id column (cluster or metacluster numbers from an analysis): derived, whole numbers only. A
 * plot of one cluster on it is a single spike, so such axes are not inherited.
 */
export function isIdDim(sample: SampleDoc, d: Dim | null | undefined): boolean {
  const p = d ? sample.params.find((q) => q.name === d.param) : undefined
  if (p?.kind !== 'other' || d?.transform.type !== 'linear') return false
  return (
    [p.min, p.max, p.p01, p.p99].every(Number.isInteger) && p.max - p.min <= 1000 && p.max > p.min
  )
}

const onIds = (sample: SampleDoc, v: PlotView) => isIdDim(sample, v.x) || isIdDim(sample, v.y)

function inherited(
  doc: WorkspaceDoc,
  sample: SampleDoc,
  group: GroupDoc,
  pop: string,
  seen: ReadonlySet<string>,
): PlotView {
  const child = group.gateOrder
    .map((id) => group.gates[id])
    .find((g) => g && g.parent === pop && g.shape.kind !== 'boolean' && g.dims.length > 0)
  const parent = group.gates[pop]?.parent ?? null
  const next = new Set([...seen, pop])
  let pv = resolveView(doc, sample, group, parent, next)
  // A leaf cluster population: its parent shows the id column. Use the nearest plot the user set
  // above it that is not on an id column (e.g. an embedding), else the first two markers.
  if (!child && onIds(sample, pv)) {
    let up: PlotView | undefined
    for (let p = parent; ; p = group.gates[p]?.parent ?? null) {
      const v = group.views[popKey(p)]
      if (v && !onIds(sample, v)) {
        up = v
        break
      }
      if (p === null) break
    }
    pv = up ?? defaultView(doc, sample, pop)
  }
  if (child) {
    const [x, y] = child.dims as [Dim, Dim | undefined]
    if (y)
      return {
        x,
        y,
        kind: pv.kind === 'histogram' ? 'density' : pv.kind,
        xRange: null,
        yRange: null,
      }
    return { x, y: pv.y ?? x, kind: 'histogram', xRange: null, yRange: null }
  }
  return { ...pv, xRange: null, yRange: null }
}

/** Key of session-only zoom for one plot: the group, population and exact axes it was made on. */
export const zoomKey = (groupId: string, pop: string | null, x: Dim, y: Dim | null): string =>
  JSON.stringify([groupId, popKey(pop), x, y])

export const NAME_MAX = 64

/** Name of the root population: no gate may take it. */
export const ROOT_NAME = 'All events'

/**
 * Clean a typed population name: tabs and newlines become spaces, runs of spaces collapse, the
 * result is trimmed and capped at NAME_MAX characters. "/" (the path separator) becomes "∕" and
 * the root's name "All events" becomes "All events (2)". `null` when nothing is left.
 */
export function cleanName(raw: string): string | null {
  const s = raw
    .replace(/[\t\r\n\v\f]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .replaceAll('/', '∕')
    .trim()
    .slice(0, NAME_MAX)
    .trim()
  if (s.toLowerCase() === ROOT_NAME.toLowerCase()) return `${ROOT_NAME} (2)`
  return s === '' ? null : s
}

/** Number to 4 significant digits without float noise (0.4600000029 -> 0.46, 123456 -> 123500). */
export function sig4(v: number): string {
  if (!Number.isFinite(v)) return String(v)
  if (v === 0) return '0'
  const a = Math.abs(v)
  if (a >= 1e6 || a < 1e-3) return Number(v.toPrecision(4)).toExponential()
  return String(Number(v.toPrecision(4)))
}

const LOCALE_PARTS = new Intl.NumberFormat().formatToParts(12345.6)
const GROUP_SEP = LOCALE_PARTS.find((p) => p.type === 'group')?.value ?? ','
const DECIMAL_SEP = LOCALE_PARTS.find((p) => p.type === 'decimal')?.value ?? '.'

/** sig4 with thousands separators for display (50480 -> "50,480"); `parseNumber` reads it back. */
export function sig4Grouped(v: number): string {
  const s = sig4(v)
  if (/e/i.test(s) || Math.abs(v) < 1000) return s
  return Number(s).toLocaleString(undefined, { maximumFractionDigits: 20 })
}

/**
 * One end of a span (a gate's min or max, an axis limit) for display, in the same style as the
 * other end: `sig` significant digits of the larger of the two set the decimals both show, with
 * thousands separators. 959.1 beside 258,612 reads "959" and "258,600"; -110.87 beside 262,144
 * reads "-111" and "262,100" (or "262,144" with sig 6). Alone, a value keeps `sig` digits of its
 * own. `parseNumber` and `parseLimit` read the result back.
 */
export function fmtSpanValue(v: number | null | undefined, other?: number | null, sig = 4): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return ''
  const big = Math.max(Math.abs(v), Math.abs(other ?? 0))
  if (big === 0) return '0'
  const most = Math.min(8, Math.max(0, sig - (Math.floor(Math.log10(big)) + 1)))
  // only as many decimals as either end needs: 3 and 9 read "3" and "9", 0.5 and 9 "0.5" and "9.0"
  const needs = (x: number | null | undefined) => {
    if (x === null || x === undefined || !Number.isFinite(x)) return 0
    const t = Number(x.toFixed(most))
    let d = 0
    while (d < most && Number(t.toFixed(d)) !== t) d++
    return d
  }
  const decimals = Math.max(needs(v), needs(other))
  const s = Number(v.toPrecision(sig)).toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })
  return /^-0(\D|$)/.test(s) && !/[1-9]/.test(s) ? s.slice(1) : s
}

/**
 * A typed number, with or without thousands separators. `null` for empty, NaN when not a number.
 * Separators must group whole thousands ("221,500"): "221,500200000" is NaN, never 221500200000.
 */
export function parseNumber(text: string, group = GROUP_SEP, decimal = DECIMAL_SEP): number | null {
  let s = text.trim().replace(/[\s\u00a0\u202f]/g, '')
  if (s === '') return null
  s = s.replace(/^\u2212/, '-')
  // A "." group separator is ambiguous with a typed decimal point: only "," style groups are read.
  if (group !== '.' && s.includes(group)) {
    const parts = s.split(decimal)
    const int = parts[0] ?? ''
    const grouped = new RegExp(`^[-+]?\\d{1,3}(${escapeRe(group)}\\d{3})+$`)
    if (parts.length > 2 || !grouped.test(int)) return Number.NaN
    s = int.split(group).join('') + (parts.length === 2 ? `.${parts[1]}` : '')
  } else if (decimal !== '.') s = s.replace(decimal, '.')
  return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s) ? Number(s) : Number.NaN
}
/** Pasted spreadsheet cells (tab / newline separated): the first one only, and whether others were dropped. */
export function firstPasted(clip: string): { text: string; multi: boolean } {
  const t = clip.trim()
  if (!/[\t\r\n]/.test(t)) return { text: clip, multi: false }
  return { text: (t.split(/[\t\r\n]+/)[0] ?? '').trim(), multi: true }
}

/** Whether a typed number changes the stored value (not the 4-digit display); untouched fields never commit. */
export function numberChanges(
  touched: boolean,
  parsed: number | null,
  stored: number | null | undefined,
): boolean {
  if (!touched) return false
  return parsed !== (stored ?? null)
}
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Typed gate limits may lie this fraction of the parameter's width beyond either end. */
export const TYPED_MARGIN = 0.5

/**
 * Problem with a typed number, or null when it is fine. `range` is the parameter's full extent
 * in data values; empty is fine where `canBeEmpty` (an open bound).
 */
export function numberProblem(
  text: string,
  range: [number, number] | null | undefined,
  canBeEmpty: boolean,
): string | null {
  const n = parseNumber(text)
  if (n === null) return canBeEmpty ? null : 'Enter a number'
  if (!Number.isFinite(n)) return 'Not a number: type e.g. 12500, 12,500 or 1.25e4'
  if (range) {
    const [lo, hi] = range[0] <= range[1] ? range : [range[1], range[0]]
    // A little beyond the axis is a legitimate gate edge (saturated events, a tutorial's -117): values
    // within half the parameter's width past either end are taken as typed (never snapped); others are refused.
    const tol = (hi - lo) * TYPED_MARGIN
    if (n < lo - tol || n > hi + tol)
      return `Outside the accepted range (${sig4Grouped(lo - tol)} to ${sig4Grouped(hi + tol)}: the parameter's ${sig4Grouped(lo)} to ${sig4Grouped(hi)} plus half its width each side)${canBeEmpty ? '; leave it empty for no limit' : ''}`
  }
  return null
}

/** Percentiles of a population on one axis (scale units). */
export interface AxisSpread {
  min: number | null
  p5: number | null
  p99: number | null
  max: number | null
}

/** Spread over several samples: the widest of each (null when no sample has one). */
export function mergeSpreads(list: readonly (AxisSpread | null)[]): AxisSpread | null {
  const ok = list.filter(
    (s): s is { min: number; p5: number; p99: number; max: number } =>
      !!s && [s.min, s.p5, s.p99, s.max].every((v) => v !== null && Number.isFinite(v)),
  )
  if (ok.length === 0) return null
  return {
    min: Math.min(...ok.map((s) => s.min)),
    p5: Math.min(...ok.map((s) => s.p5)),
    p99: Math.max(...ok.map((s) => s.p99)),
    max: Math.max(...ok.map((s) => s.max)),
  }
}

/**
 * Axis range (scale units) fitted to a population: its 5th–99th percentiles widened by a margin
 * (more below, where the 5th percentile cuts deeper), no wider than its min..max plus the margin or
 * the axis default, rounded outwards. Null when there is too little spread or the data fill most
 * of the default range anyway.
 */
export function fitToSpread(
  s: AxisSpread,
  def: [number, number],
  derived = false,
): [number, number] | null {
  const { min, p5, p99, max } = s
  if (min === null || p5 === null || p99 === null || max === null) return null
  if (![min, p5, p99, max].every(Number.isFinite)) return null
  // Derived axes (embeddings, PCs) have no scale of their own: every event of the population shows.
  const span = derived ? max - min : p99 - p5
  if (!(span > 0)) return null
  const pad = span * (derived ? 0.05 : 0.06)
  let lo = derived ? min - pad : Math.max(min, p5 - span * 0.3) - pad
  let hi = derived ? max + pad : Math.min(max, p99 + span * 0.15) + pad
  const step = 10 ** (Math.floor(Math.log10(hi - lo)) - 1)
  // Never cut events below the axis default (negatives on a linear axis), nor clip at its end.
  lo = Math.max(Math.min(def[0], min - pad), Math.floor(lo / step) * step)
  hi = Math.min(Math.max(def[1], max + pad), Math.ceil(hi / step) * step)
  if (!(hi > lo) || hi - lo > 0.85 * (def[1] - def[0])) return null
  return [lo, hi]
}

/**
 * Pan: the axis ranges after the pointer moved `dx`, `dy` pixels (y down) over a plot `w` × `h`
 * pixels that showed `xr`, `yr` (scale units) when the drag began. The data follow the pointer.
 */
export function panRange(
  xr: readonly [number, number],
  yr: readonly [number, number],
  dx: number,
  dy: number,
  w: number,
  h: number,
): { x: [number, number]; y: [number, number] } {
  const sx = w > 0 ? (dx * (xr[1] - xr[0])) / w : 0
  const sy = h > 0 ? (dy * (yr[1] - yr[0])) / h : 0
  return { x: [xr[0] - sx, xr[1] - sx], y: [yr[0] + sy, yr[1] + sy] }
}

/** Where a population's events lie on one axis in one sample (scale units). */
export interface OuterSpread {
  min: number | null
  /** 0.1st and 99.9th percentiles. */
  lo: number | null
  hi: number | null
  max: number | null
}

/**
 * Fit (F): the range nearly every event of the population lies in, over the given samples, plus a
 * 4% margin. The 0.1% of events at each end are left off when they lie far out (a few saturated or
 * stray events would otherwise squash the plot); when they sit close to the rest they are kept.
 * Null when there is no spread.
 */
export function robustFit(list: readonly (OuterSpread | null)[]): [number, number] | null {
  const ok = list.filter(
    (s): s is { min: number; lo: number; hi: number; max: number } =>
      !!s && [s.min, s.lo, s.hi, s.max].every((v) => typeof v === 'number' && Number.isFinite(v)),
  )
  if (ok.length === 0) return null
  const min = Math.min(...ok.map((s) => s.min))
  const max = Math.max(...ok.map((s) => s.max))
  let lo = Math.min(...ok.map((s) => s.lo))
  let hi = Math.max(...ok.map((s) => s.hi))
  if (!(hi > lo)) {
    // nearly every event has one value: fall back to the extremes
    if (!(max > min)) return null
    lo = min
    hi = max
  }
  const span = hi - lo
  // stragglers within a tenth of the span are not outliers: keep them on the plot
  if (min >= lo - span * 0.1) lo = min
  if (max <= hi + span * 0.1) hi = max
  const pad = (hi - lo) * 0.04
  return [lo - pad, hi + pad]
}

/** Every event of the population over the given samples, plus a 4% margin (Fit pressed again). */
export function fullFit(list: readonly (OuterSpread | null)[]): [number, number] | null {
  const ok = list.filter(
    (s): s is OuterSpread & { min: number; max: number } =>
      !!s && Number.isFinite(s.min ?? Number.NaN) && Number.isFinite(s.max ?? Number.NaN),
  )
  if (ok.length === 0) return null
  const min = Math.min(...ok.map((s) => s.min))
  const max = Math.max(...ok.map((s) => s.max))
  if (!(max > min)) return null
  const pad = (max - min) * 0.04
  return [min - pad, max + pad]
}

/** Two axis windows the same to within a millionth of their width (or both absent). */
export function sameWindow(
  a: readonly [number, number] | null | undefined,
  b: readonly [number, number] | null | undefined,
): boolean {
  if (!a || !b) return !a && !b
  const tol = Math.abs(b[1] - b[0]) * 1e-6
  return Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol
}

/** Gates needed to evaluate a population: its ancestors plus any boolean operands, transitively. */
export function chainGates<G extends Gate>(all: G[], pop: string | null): G[] {
  if (pop === null) return []
  const byId = new Map(all.map((g) => [g.id, g]))
  const need = new Set<string>()
  const visit = (id: string) => {
    if (need.has(id)) return
    const g = byId.get(id)
    if (!g) return
    need.add(id)
    if (g.parent) visit(g.parent)
    if (g.shape.kind === 'boolean') for (const o of g.shape.operands) visit(o)
  }
  visit(pop)
  return all.filter((g) => need.has(g.id))
}

/**
 * Gates this sample cannot evaluate: a gate on a parameter it does not have, or below one. Each
 * maps to the missing parameter names (the engine counts 0 events there).
 */
export function gatesMissingParams(
  gates: readonly GateDoc[],
  sample: SampleDoc,
): Map<string, string[]> {
  const have = new Set(sample.params.map((p) => p.name))
  // a gate parameter mapped to one of this sample's parameters counts as present
  for (const [from, to] of Object.entries(sample.paramMap ?? {})) if (have.has(to)) have.add(from)
  const byId = new Map(gates.map((g) => [g.id, g]))
  const out = new Map<string, string[]>()
  const visit = (g: GateDoc, seen: Set<string>): string[] => {
    const known = out.get(g.id)
    if (known) return known
    if (seen.has(g.id)) return []
    seen.add(g.id)
    const own = g.dims.map((d) => d.param).filter((n) => !have.has(n))
    const up = g.parent && byId.has(g.parent) ? visit(byId.get(g.parent) as GateDoc, seen) : []
    const all = [...new Set([...up, ...own])]
    if (all.length) out.set(g.id, all)
    return all
  }
  for (const g of gates) visit(g, new Set())
  return out
}

/**
 * Gate parameters a plot cannot be drawn without: those the gates below it need that the sample
 * lacks, and its own axes' (a view's axes are already on the sample's mapped channels).
 */
export function plotLacking(
  sample: SampleDoc,
  gateLacking: readonly string[] | undefined,
  axes: readonly (string | null | undefined)[],
): string[] {
  const own = axes.filter((n): n is string => !!n && mappedParam(sample, n) === undefined)
  return [...new Set([...(gateLacking ?? []), ...own])]
}

/** "This sample has no parameter 'A'" / "This sample has no parameters 'A', 'B'". */
export const lackText = (names: readonly string[]): string =>
  `This sample has no parameter${names.length > 1 ? 's' : ''} ${names.map((n) => `'${n}'`).join(', ')}`

export const sameTransform = (a: TransformSpec, b: TransformSpec): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

export const sameDim = (a: Dim | undefined, b: Dim | undefined): boolean =>
  !!a && !!b && a.param === b.param && sameTransform(a.transform, b.transform)

/** Children of `pop` that were drawn on exactly the plot's current axes (so they can be shown and edited there). */
export function gatesOnPlot(gates: GateDoc[], pop: string | null, view: PlotView): GateDoc[] {
  return gates.filter((g) => {
    if (g.parent !== pop) return false
    if (g.shape.kind === 'boolean') return false
    const [d0, d1] = g.dims
    if (view.y === null) return g.dims.length === 1 && sameDim(d0, view.x)
    if (g.shape.kind === 'range') return g.dims.length === 1 && sameDim(d0, view.x)
    return g.dims.length === 2 && sameDim(d0, view.x) && sameDim(d1, view.y)
  })
}

export function nextGateName(gates: Record<string, GateDoc>, base = 'Gate'): string {
  const used = new Set(Object.values(gates).map((g) => g.name))
  for (let i = 1; ; i++) {
    const n = `${base} ${i}`
    if (!used.has(n)) return n
  }
}

export function defaultTransformFor(
  kind: TransformSpec['type'],
  p: ParamInfo | undefined,
): TransformSpec {
  const range = p && p.range > 0 ? p.range : 262144
  switch (kind) {
    case 'linear':
      return { type: 'linear' }
    case 'log':
      return { type: 'log', decades: 4.5, top: range }
    case 'logicle':
      return { type: 'logicle', t: range, w: 0.5, m: 4.5, a: 0 }
    case 'biex':
      return defaultSpecFor('biex', range)
    case 'asinh':
      return { type: 'asinh', cofactor: p?.kind === 'mass' ? 5 : 150 }
  }
}

export const TRANSFORM_LABELS: Record<TransformSpec['type'], string> = {
  linear: 'Linear',
  log: 'Log',
  logicle: 'Logicle',
  biex: 'Biexponential',
  asinh: 'Arcsinh',
}

export const fmtCount = (n: number | undefined): string =>
  n === undefined ? '–' : n.toLocaleString()
export function fmtPct(n: number | undefined, d: number | undefined): string {
  if (n === undefined || d === undefined || d <= 0) return '–'
  const p = (100 * n) / d
  // rare populations keep two significant digits (0.0047%), never a misleading 0.00%
  if (p > 0 && p < 0.0001) return '<0.0001%'
  if (p > 0 && p < 0.1) return `${Number(p.toPrecision(2))}%`
  if (n === d) return '100%'
  // never rounded up to 100 unless it is all of them
  if (p >= 99.95) return `${Math.min(99.99, Math.floor(p * 100) / 100).toFixed(2)}%`
  return `${p === 0 ? p.toFixed(0) : p < 10 ? p.toFixed(2) : p.toFixed(1)}%`
}
export function fmtNum(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '–'
  const a = Math.abs(v)
  if (a >= 1e9) return v.toExponential(2)
  if (a >= 100) return Math.round(v).toLocaleString()
  if (a >= 1) return v.toFixed(2)
  return v.toPrecision(3)
}

/** Direct children in tree order. */
export function childrenOf(gates: GateDoc[], parent: string | null): GateDoc[] {
  return gates.filter((g) => g.parent === parent)
}

export interface TreeRow {
  gate: GateDoc
  depth: number
}
/** Depth-first rows for the population tree, honouring collapsed nodes. */
export function treeRows(gates: GateDoc[], collapsed: ReadonlySet<string>): TreeRow[] {
  const rows: TreeRow[] = []
  const walk = (parent: string | null, depth: number) => {
    for (const g of childrenOf(gates, parent)) {
      rows.push({ gate: g, depth })
      if (!collapsed.has(g.id)) walk(g.id, depth + 1)
    }
  }
  walk(null, 0)
  return rows
}

/** Number columns of a shape on one axis, for re-expressing under a different transform. */
export function axisValues(shape: Shape, axis: 0 | 1): number[] {
  switch (shape.kind) {
    case 'rect':
      return (axis === 0 ? shape.x : shape.y).filter((v) => v !== null) as number[]
    case 'range':
      return axis === 0 ? (shape.x.filter((v) => v !== null) as number[]) : []
    case 'polygon':
      return shape.points.map((p) => p[axis])
    default:
      return []
  }
}

/** Rebuild a shape with new values for one axis, in the order `axisValues` produced them. */
export function withAxisValues(shape: Shape, axis: 0 | 1, values: number[]): Shape {
  let i = 0
  const next = () => values[i++] as number
  switch (shape.kind) {
    case 'rect': {
      const swap = (b: [number | null, number | null]): [number | null, number | null] => {
        const a = b[0] === null ? null : next()
        const c = b[1] === null ? null : next()
        return a !== null && c !== null && a > c ? [c, a] : [a, c]
      }
      return axis === 0 ? { ...shape, x: swap(shape.x) } : { ...shape, y: swap(shape.y) }
    }
    case 'range': {
      const a = shape.x[0] === null ? null : next()
      const c = shape.x[1] === null ? null : next()
      return { kind: 'range', x: a !== null && c !== null && a > c ? [c, a] : [a, c] }
    }
    case 'polygon':
      return {
        kind: 'polygon',
        points: shape.points.map((p) => (axis === 0 ? [next(), p[1]] : [p[0], next()])),
      }
    default:
      return shape
  }
}

/**
 * A parameter the engine reports as all zero in min, max and both percentiles: its values are all
 * NaN or infinite (finite zeros would still draw), so it has nothing to plot.
 */
export function isFlatParam(sample: SampleDoc, d: Dim | null | undefined): boolean {
  const p = d ? sample.params.find((q) => q.name === d.param) : undefined
  return !!p && p.min === 0 && p.max === 0 && p.p01 === 0 && p.p99 === 0
}

/** Linear axes whose data sit in a small part of the nominal range open fitted to the data instead. */
export function fittedRange(sample: SampleDoc, d: Dim): [number, number] | null {
  const p = sample.params.find((q) => q.name === d.param)
  if (!p || d.transform.type !== 'linear') return null
  // Derived parameters (embeddings, PCs, cluster ids) have no nominal range: fit min..max + 5%.
  if (p.kind === 'other' && Number.isFinite(p.min) && Number.isFinite(p.max) && p.max >= p.min) {
    const pad = (p.max - p.min) * 0.05 || Math.abs(p.max) * 0.05 || 1
    return [p.min - pad, p.max + pad]
  }
  const range = p.range > 0 ? p.range : 262144
  if (!(p.p99 > 0) || p.p99 >= range * 0.5) return null
  const hi = p.p99 * 1.25
  const mag = 10 ** Math.floor(Math.log10(hi))
  // Round the lower bound on its own scale so a few slightly negative events don't drop it a whole decade.
  const lo = p.p01 * 1.1
  const loMag = lo < 0 ? 10 ** Math.floor(Math.log10(-lo)) : 1
  return [lo < 0 ? Math.floor(lo / loMag) * loMag : 0, Math.ceil(hi / mag) * mag]
}

/** The fit of a derived parameter (embedding, PC): its min..max applies to every population. */
export function derivedRange(sample: SampleDoc, d: Dim): [number, number] | null {
  const p = sample.params.find((q) => q.name === d.param)
  return p?.kind === 'other' ? fittedRange(sample, d) : null
}

/** Name to apply for a typed rename, plus a message for the user (empty name, duplicate). */
export function checkName(
  gates: Record<string, GateDoc>,
  id: string,
  raw: string,
): { name: string | null; message: string | null } {
  const old = gates[id]?.name ?? ''
  const name = cleanName(raw)
  if (name === null) return { name: null, message: `A population needs a name; kept “${old}”` }
  const parent = gates[id]?.parent ?? null
  const others = Object.values(gates).filter((g) => g.id !== id && g.name === name)
  const capped = raw.trim().length > NAME_MAX ? ` (shortened to ${NAME_MAX} characters)` : ''
  const fixed =
    name === `${ROOT_NAME} (2)` && raw.trim().toLowerCase() === ROOT_NAME.toLowerCase()
      ? `“${ROOT_NAME}” is the name of the whole sample; used “${name}”`
      : raw.includes('/')
        ? `“/” separates populations in paths; used “${name}”`
        : null
  // Two siblings with one name would share a path: refused. Elsewhere in the tree it is allowed.
  if (others.some((g) => g.parent === parent))
    return {
      name: null,
      message: `Another population here is already called “${name}”; kept “${old}”`,
    }
  if (others.length > 0)
    return {
      name,
      message: `${fixed ? `${fixed}. ` : ''}Another population is also called “${name}”${capped}`,
    }
  if (fixed) return { name, message: `${fixed}${capped}` }
  return { name, message: capped ? `Name${capped}` : null }
}

/** The gates copied with Ctrl+C: a gate and its subtree, root first. Session only. */
let clipboard: GateDoc[] = []

export function copyGates(gates: Record<string, GateDoc>, id: string | readonly string[]): void {
  const want = (typeof id === 'string' ? [id] : id).filter((x) => gates[x])
  // a gate whose ancestor is also picked comes along with that ancestor's subtree
  const above = (g: GateDoc) => {
    for (let p = g.parent, k = 0; p && k < 64; p = gates[p]?.parent ?? null, k++)
      if (want.includes(p)) return true
    return false
  }
  const roots = want.flatMap((x) =>
    gates[x] && !above(gates[x] as GateDoc) ? [gates[x] as GateDoc] : [],
  )
  const ids = new Set<string>()
  const all: GateDoc[] = []
  for (const root of roots) {
    if (ids.has(root.id)) continue
    ids.add(root.id)
    const out: GateDoc[] = [root]
    // Breadth-first so parents precede children.
    for (let i = 0; i < out.length; i++) {
      const cur = out[i] as GateDoc
      for (const g of Object.values(gates))
        if (g.parent === cur.id && !ids.has(g.id)) {
          ids.add(g.id)
          out.push(g)
        }
    }
    all.push(...out)
  }
  if (all.length > 0) clipboard = structuredClone(all)
}

/**
 * Fresh copies of the clipboard gates under `parent`: new ids (quadrants get a new quad id, boolean
 * operands inside the copy are remapped), a unique name for the top gate. `null` when empty.
 */
/** Id of the gate at the top of what was copied (null when nothing was). */
export const copiedRoot = (): string | null => clipboard[0]?.id ?? null
/** Ids of the top gates of what was copied (several after copying a selection). */
export const copiedRoots = (): string[] => {
  const ids = new Set(clipboard.map((g) => g.id))
  return clipboard.filter((g) => !g.parent || !ids.has(g.parent)).map((g) => g.id)
}
/** Number of gates on the clipboard, children included. */
export const copiedGateCount = (): number => clipboard.length

export function pasteInto(
  gates: Record<string, GateDoc>,
  parent: string | null,
  makeId: () => string = () => crypto.randomUUID(),
): GateDoc[] | null {
  if (clipboard.length === 0) return null
  const ids = new Map(clipboard.map((g) => [g.id, makeId()]))
  const quads = new Map<string, string>()
  // The pasted top gate gets a name no other gate in the tree has ("Treg (2)").
  const siblings = new Set(Object.values(gates).map((g) => g.name))
  const inClip = new Set(clipboard.map((g) => g.id))
  return clipboard.map((g) => {
    // a top gate of the copied set (the first, or any picked on its own)
    const top = !g.parent || !inClip.has(g.parent)
    const shape: Shape =
      g.shape.kind === 'boolean'
        ? { ...g.shape, operands: g.shape.operands.map((o) => ids.get(o) ?? o) }
        : g.shape
    let name = g.name
    if (top && siblings.has(name)) {
      let k = 2
      while (siblings.has(`${g.name} (${k})`)) k++
      name = `${g.name} (${k})`
    }
    if (top) siblings.add(name)
    const out: GateDoc = {
      ...g,
      id: ids.get(g.id) as string,
      name,
      parent: top ? parent : (ids.get(g.parent ?? '') ?? parent),
      shape,
    }
    if (g.quadId) {
      if (!quads.has(g.quadId)) quads.set(g.quadId, makeId())
      out.quadId = quads.get(g.quadId) as string
    }
    return out
  })
}

/**
 * Parent of a new boolean gate: the operand's parent for NOT, else the deepest common ancestor.
 * An AND lies inside each of its plain (non-negated) operands, so those count as their own
 * ancestors: AND(CD4, nonTreg under CD4) goes under CD4.
 */
export function booleanParent(
  gates: Record<string, GateDoc>,
  op: 'and' | 'or' | 'not',
  operands: string[],
  negate: boolean[] = [],
): string | null {
  const chain = (id: string, self: boolean): string[] => {
    const out: string[] = self && gates[id] ? [id] : []
    let cur = gates[id]?.parent ?? null
    const seen = new Set<string>()
    while (cur && !seen.has(cur)) {
      seen.add(cur)
      out.unshift(cur)
      cur = gates[cur]?.parent ?? null
    }
    return out
  }
  const first = operands[0]
  if (!first) return null
  if (op === 'not') return gates[first]?.parent ?? null
  const chains = operands.map((o, i) => chain(o, op === 'and' && !negate[i]))
  let parent: string | null = null
  for (let i = 0; ; i++) {
    const v = chains[0]?.[i]
    if (v === undefined || !chains.every((c) => c[i] === v)) break
    parent = v
  }
  return parent
}

// ---------- gates outside the visible window ----------

type Span = [number, number]
export interface Bounds {
  x: Span
  y: Span
}
export const ordered = (r: Span): Span => (r[0] <= r[1] ? r : [r[1], r[0]])

/** Scale-space bounding box of a gate; open sides are infinite. `null` for booleans. */
export function shapeBounds(s: Shape): Bounds | null {
  const inf = Number.POSITIVE_INFINITY
  switch (s.kind) {
    case 'rect':
      return { x: [s.x[0] ?? -inf, s.x[1] ?? inf], y: [s.y[0] ?? -inf, s.y[1] ?? inf] }
    case 'range':
      return { x: [s.x[0] ?? -inf, s.x[1] ?? inf], y: [-inf, inf] }
    case 'polygon': {
      // Vertices pushed beyond the axis count as open (infinite) in that direction.
      const v = (c: number) => (Math.abs(c) >= FAR / 2 ? Math.sign(c) * inf : c)
      const xs = s.points.map((p) => v(p[0]))
      const ys = s.points.map((p) => v(p[1]))
      return { x: [Math.min(...xs), Math.max(...xs)], y: [Math.min(...ys), Math.max(...ys)] }
    }
    case 'ellipse': {
      const c = Math.cos(s.angle)
      const n = Math.sin(s.angle)
      const hx = Math.hypot(s.a * c, s.b * n)
      const hy = Math.hypot(s.a * n, s.b * c)
      return { x: [s.cx - hx, s.cx + hx], y: [s.cy - hy, s.cy + hy] }
    }
    case 'boolean':
      return null
  }
}

const overlaps = (a: Span, view: Span) => {
  const [lo, hi] = ordered(view)
  return a[1] >= lo && a[0] <= hi
}

/** True when no part of the gate's body lies inside the visible window. */
export function outsideView(s: Shape, xr: Span, yr: Span): boolean {
  const b = shapeBounds(s)
  return !!b && !(overlaps(b.x, xr) && overlaps(b.y, yr))
}

/** How far (fraction of the visible span) a dragged handle may go past the plot edge. */
export const DRAG_OUTSIDE = 0.02
/** Part of the visible span (or the whole gate if smaller) a dragged gate body keeps inside. */
const KEEP_INSIDE = 0.05

/** Clamp a scale-space point to the visible window grown by DRAG_OUTSIDE on every side. */
export function clampToView(p: [number, number], xr: Span, yr: Span): [number, number] {
  const c = (v: number, r: Span) => {
    const [lo, hi] = ordered(r)
    const pad = (hi - lo) * DRAG_OUTSIDE
    return Math.min(hi + pad, Math.max(lo - pad, v))
  }
  return [c(p[0], xr), c(p[1], yr)]
}

/**
 * Pointer position for a body drag so that the gate keeps a strip inside the window (a drag that
 * starts with less inside is never pushed further out, but never jumps either).
 */
export function clampBodyDrag(
  start: Shape,
  from: [number, number],
  to: [number, number],
  xr: Span,
  yr: Span,
): [number, number] {
  const b = shapeBounds(start)
  if (!b) return to
  const axis = (d: number, s: Span, r: Span) => {
    const [lo, hi] = ordered(r)
    const keep = Math.min(s[1] - s[0], (hi - lo) * KEEP_INSIDE)
    const min = Math.min(0, lo + keep - s[1])
    const max = Math.max(0, hi - keep - s[0])
    return Math.min(max, Math.max(min, d))
  }
  return [from[0] + axis(to[0] - from[0], b.x, xr), from[1] + axis(to[1] - from[1], b.y, yr)]
}

/**
 * Translation that brings an off-view gate back: along each axis where it lies outside the window,
 * its centre (or its one finite bound, for open sides) moves to the middle of the window.
 */
export function intoViewOffset(s: Shape, xr: Span, yr: Span): [number, number] {
  const b = shapeBounds(s)
  if (!b) return [0, 0]
  const axis = (sp: Span, r: Span) => {
    if (overlaps(sp, r)) return 0
    const mid = (r[0] + r[1]) / 2
    const lo = Number.isFinite(sp[0])
    const hi = Number.isFinite(sp[1])
    if (lo && hi) return mid - (sp[0] + sp[1]) / 2
    if (lo) return mid - sp[0]
    if (hi) return mid - sp[1]
    return 0
  }
  return [axis(b.x, xr), axis(b.y, yr)]
}

/** Window that shows both the current view and the gate (with a margin), per axis. */
export function viewIncluding(s: Shape, xr: Span, yr: Span): { x: Span; y: Span } {
  const b = shapeBounds(s)
  const axis = (sp: Span | undefined, r: Span): Span => {
    const [lo, hi] = ordered(r)
    if (!sp) return [lo, hi]
    const a = Number.isFinite(sp[0]) ? Math.min(lo, sp[0]) : lo
    const z = Number.isFinite(sp[1]) ? Math.max(hi, sp[1]) : hi
    if (a === lo && z === hi) return [lo, hi]
    const pad = (z - a) * 0.06
    return [a === lo ? lo : a - pad, z === hi ? hi : z + pad]
  }
  return { x: axis(b?.x, xr), y: axis(b?.y, yr) }
}

/**
 * Populations shown in the default 2×2 grid: the anchor population first, then the populations
 * under it breadth-first (children in tree order, then grandchildren), at most `n`.
 */
export function gridPops(gates: GateDoc[], anchor: string | null, n = 4): (string | null)[] {
  const out: (string | null)[] = [anchor]
  const queue: (string | null)[] = [anchor]
  while (queue.length > 0 && out.length < n) {
    const p = queue.shift() as string | null
    for (const g of gates) {
      if (g.parent !== p) continue
      if (out.length >= n) break
      out.push(g.id)
      queue.push(g.id)
    }
  }
  return out
}

// ---------- off-scale piles in 2-D densities ----------

/**
 * Counts with each clamped edge bin capped at its inward neighbour, so events a log scale piles
 * at the axis do not paint a hot stripe along it (the pile is not a population).
 */
export function capEdgePiles(
  raw: ArrayLike<number>,
  nx: number,
  ny: number,
  x: { clampedLow?: boolean; clampedHigh?: boolean },
  y: { clampedLow?: boolean; clampedHigh?: boolean },
): Float32Array {
  const out = Float32Array.from(raw)
  if (nx < 2 || ny < 2) return out
  const cap = (i: number, j: number) => {
    out[i] = Math.min(out[i] as number, raw[j] as number)
  }
  for (let iy = 0; iy < ny; iy++) {
    if (x.clampedLow) cap(iy * nx, iy * nx + 1)
    if (x.clampedHigh) cap(iy * nx + nx - 1, iy * nx + nx - 2)
  }
  for (let ix = 0; ix < nx; ix++) {
    if (y.clampedLow) cap(ix, nx + ix)
    if (y.clampedHigh) cap((ny - 1) * nx + ix, (ny - 2) * nx + ix)
  }
  return out
}

/**
 * Events of a 2-D plot that lie beyond the scale's full extent, side by side (left, right, bottom,
 * top), counted in `points` (x, y pairs in scale units). Such events are never drawn: a biex or
 * logicle axis does not pile them on the edge, so without a count a population there (a single
 * stain's spread past the axis) would simply vanish. An edge of the view past the axis moves the
 * line out with it (what the view shows is not beyond it).
 */
export function beyondAxis(
  points: ArrayLike<number>,
  full: { x: Span | null; y: Span | null },
  view: { x: Span; y: Span },
): { left: number; right: number; bottom: number; top: number; finite: number } {
  const out = { left: 0, right: 0, bottom: 0, top: 0, finite: 0 }
  const lim = (f: Span | null, v: Span): [number, number] => {
    const [vl, vh] = ordered(v)
    if (!f) return [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY]
    const [fl, fh] = ordered(f)
    return [Math.min(fl, vl), Math.max(fh, vh)]
  }
  const [xl, xh] = lim(full.x, view.x)
  const [yl, yh] = lim(full.y, view.y)
  for (let i = 0; i + 1 < points.length; i += 2) {
    const x = points[i] as number
    const y = points[i + 1] as number
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    out.finite++
    if (x < xl) out.left++
    else if (x > xh) out.right++
    if (y < yl) out.bottom++
    else if (y > yh) out.top++
  }
  return out
}

// ---------- open-ended gates ----------

/** A side of a rectangle or range gate: low / high x (w / e), low / high y (s / n). */
export type GateSide = 'w' | 'e' | 's' | 'n'
/**
 * Snap zone (px) inside the plot frame: a side dropped in it, or beyond the frame, becomes
 * open-ended, but only where the frame reaches the scale's full extent.
 */
export const OPEN_SNAP_PX = 1.5
/** Polygon vertices past the full extent move this far out (scale units): events beyond the axis stay in. */
export const FAR = 1e9
/** Scale values at least this far out are "beyond the axis" (polygon vertices placed at ±FAR). */
export const isFar = (v: number): boolean => Math.abs(v) >= FAR / 2

interface EdgeMapper {
  px: (v: number) => number
  py: (v: number) => number
  xr: Span
  yr: Span
  box: { x: number; y: number; w: number; h: number }
}

/** The scale's full extent per axis (the axis default range), in scale units; y null on histograms. */
export interface FullExtent {
  x: Span
  y: Span | null
}

/** Sides a handle moves (a corner moves two). */
export function sidesOfHit(hit: { part: string; which?: string }): GateSide[] {
  if (hit.part === 'side') return [hit.which as GateSide]
  if (hit.part === 'bound') return [hit.which === 'lo' ? 'w' : 'e']
  if (hit.part === 'corner' && hit.which) {
    const w = hit.which
    return [w[1] === 'l' ? 'w' : 'e', w[0] === 'u' ? 'n' : 's']
  }
  return []
}

/**
 * The line (scale value) a side opens at: the plot frame's edge moved OPEN_SNAP_PX inwards, and
 * only where the frame reaches the scale's full extent (the edge of a zoomed or fitted view is not
 * the limit). A gate edge merely on or near the axis line stays as it is; dragging it out to the
 * frame, or past it, opens the side.
 */
export function snapLine(
  side: GateSide,
  m: EdgeMapper,
  full: FullExtent,
  snapPx = OPEN_SNAP_PX,
): number | null {
  const horiz = side === 'w' || side === 'e'
  const ext = horiz ? full.x : full.y
  if (!ext) return null
  const [lo, hi] = ordered(ext)
  const r = ordered(horiz ? m.xr : m.yr)
  const per = Math.abs(r[1] - r[0]) / Math.max(1, horiz ? m.box.w : m.box.h)
  const tol = snapPx * per
  if (side === 'w' || side === 's') return r[0] <= lo + 0.5 * per ? r[0] + tol : null
  return r[1] >= hi - 0.5 * per ? r[1] - tol : null
}

/** Whether a side at scale value `v` is open-ended: in the snap zone of the full extent or past it. */
export function opensAt(side: GateSide, v: number, m: EdgeMapper, full: FullExtent): boolean {
  const line = snapLine(side, m, full)
  if (line === null) return false
  return side === 'w' || side === 's' ? v <= line : v >= line
}

/**
 * Sides of a rectangle or range gate that reach the scale's full extent (within the snap zone, or
 * past it) become open (-Inf / +Inf), as in FlowJo: events piled at or beyond the axis limit stay
 * in the gate. A side at the edge of a zoomed or fitted view keeps the value it was dragged to.
 */
export function openAtEdges(
  shape: Shape,
  m: EdgeMapper,
  full: FullExtent,
  sides: readonly GateSide[],
): Shape {
  const open = (s: GateSide, v: number | null) =>
    v !== null && sides.includes(s) && opensAt(s, v, m, full) ? null : v
  if (shape.kind === 'range')
    return { kind: 'range', x: [open('w', shape.x[0]), open('e', shape.x[1])] }
  if (shape.kind !== 'rect') return shape
  return {
    kind: 'rect',
    x: [open('w', shape.x[0]), open('e', shape.x[1])],
    y: [open('s', shape.y[0]), open('n', shape.y[1])],
  }
}

/** Snap zone (px) inside the frame for gates staying at the axis: a side let go this close to the
 * frame, where the frame is the end of the scale, ends at the axis limit. */
export const STAY_SNAP_PX = 4

/**
 * The upper bound of a side at the top of the scale: the next 32-bit float above the limit. Rect
 * and range gates are max-exclusive (the FlowJo parity rule) and events are compared as 32-bit
 * floats, so a bound of exactly the limit would leave out the events stored at it (saturated
 * values, plotted on the top edge). Events beyond the limit stay out.
 */
export function axisTop(hi: number): number {
  const f = new Float32Array([hi])
  const v = f[0] ?? hi
  if (!Number.isFinite(v)) return hi
  const bits = new Int32Array(f.buffer)
  if (v === 0) bits[0] = 1
  else bits[0] = (bits[0] ?? 0) + (v > 0 ? 1 : -1)
  const up = f[0] ?? hi
  return up > hi ? up : hi
}

/** Whether `v` is the axis limit `hi` as a gate's upper side holds it (exactly, or `axisTop`). */
export const isAxisTop = (v: number, hi: number): boolean => v >= hi && v <= axisTop(hi)

/**
 * With gates staying at the axis: sides let go within `snapPx` of the frame, where the frame is the
 * end of the scale, end at the axis limit (a drag to "the corner" covers the whole plot). The low
 * side takes the limit itself (min-inclusive), the high side `axisTop`. Elsewhere sides are kept.
 */
export function snapToAxis(
  shape: Shape,
  m: EdgeMapper,
  full: FullExtent,
  sides: readonly GateSide[],
  snapPx = STAY_SNAP_PX,
): Shape {
  const snap = (side: GateSide, v: number | null): number | null => {
    if (v === null || !sides.includes(side)) return v
    const line = snapLine(side, m, full, snapPx)
    const ext = side === 'w' || side === 'e' ? full.x : full.y
    if (line === null || !ext) return v
    const [lo, hi] = ordered(ext)
    if (side === 'w' || side === 's') return v <= line ? Math.min(v, lo) : v
    return v >= line ? Math.max(v, axisTop(hi)) : v
  }
  if (shape.kind === 'range')
    return { kind: 'range', x: [snap('w', shape.x[0]), snap('e', shape.x[1])] }
  if (shape.kind !== 'rect') return shape
  return {
    kind: 'rect',
    x: [snap('w', shape.x[0]), snap('e', shape.x[1])],
    y: [snap('s', shape.y[0]), snap('n', shape.y[1])],
  }
}

/**
 * With gates staying at the axis: dragged sides (or the dragged polygon vertex) that went past the
 * end of the scale stop at it, so a gate pulled past the frame ends at the axis limit instead of
 * wherever the pointer was let go. Open sides and far-out vertices are left alone.
 */
export function clampAtAxis(
  shape: Shape,
  full: FullExtent,
  sides: readonly GateSide[],
  vertex?: number,
): Shape {
  const lim = (side: GateSide, v: number | null): number | null => {
    if (v === null || !sides.includes(side)) return v
    const ext = side === 'w' || side === 'e' ? full.x : full.y
    if (!ext) return v
    const [lo, hi] = ordered(ext)
    // the high side ends just above the limit, so events stored at it stay in (see axisTop)
    if (side === 'e' || side === 'n') return v >= hi ? axisTop(hi) : Math.max(lo, v)
    return Math.min(hi, Math.max(lo, v))
  }
  if (shape.kind === 'range')
    return { kind: 'range', x: [lim('w', shape.x[0]), lim('e', shape.x[1])] }
  if (shape.kind === 'rect')
    return {
      kind: 'rect',
      x: [lim('w', shape.x[0]), lim('e', shape.x[1])],
      y: [lim('s', shape.y[0]), lim('n', shape.y[1])],
    }
  if (shape.kind === 'polygon' && vertex !== undefined) {
    const p = shape.points[vertex]
    if (!p || isFar(p[0]) || isFar(p[1])) return shape
    const c = (v: number, ext: Span | null) => {
      if (!ext) return v
      const [lo, hi] = ordered(ext)
      return Math.min(hi, Math.max(lo, v))
    }
    const q: [number, number] = [c(p[0], full.x), c(p[1], full.y)]
    if (q[0] === p[0] && q[1] === p[1]) return shape
    return { kind: 'polygon', points: shape.points.map((r, i) => (i === vertex ? q : r)) }
  }
  return shape
}

/**
 * Whether a closed gate reaches the end of the scale on some side (within `tol`, a fraction of the
 * extent): the sides where "Include events beyond the axis" would open it.
 */
export function sidesAtAxis(shape: Shape, full: FullExtent, tol = 0.004): GateSide[] {
  const near = (side: GateSide, v: number) => {
    const ext = side === 'w' || side === 'e' ? full.x : full.y
    if (!ext) return false
    const [lo, hi] = ordered(ext)
    const d = tol * (hi - lo)
    return side === 'w' || side === 's' ? v <= lo + d : v >= hi - d
  }
  const out: GateSide[] = []
  if (shape.kind === 'range' || shape.kind === 'rect') {
    if (shape.x[0] !== null && near('w', shape.x[0])) out.push('w')
    if (shape.x[1] !== null && near('e', shape.x[1])) out.push('e')
  }
  if (shape.kind === 'rect') {
    if (shape.y[0] !== null && near('s', shape.y[0])) out.push('s')
    if (shape.y[1] !== null && near('n', shape.y[1])) out.push('n')
  }
  if (shape.kind === 'polygon') {
    // vertices of an open stretch (far out, or the cut points next to one) are already beyond
    const far = (p: P2 | undefined) => !!p && (isFar(p[0]) || isFar(p[1]))
    const n = shape.points.length
    const pts = shape.points.filter(
      (p, i) => !far(p) && !far(shape.points[(i + 1) % n]) && !far(shape.points[(i - 1 + n) % n]),
    )
    for (const side of ['w', 'e', 's', 'n'] as const) {
      const ax = side === 'w' || side === 'e' ? 0 : 1
      if (pts.some((p) => near(side, p[ax]))) out.push(side)
    }
  }
  return out
}

/**
 * The gate run on beyond the axis wherever it reaches the end of the scale (the deliberate form of
 * what FlowJo does on drawing): rect and range sides there become open, polygon stretches there
 * continue out to ±FAR. `tol` is the same fraction of the extent as in `sidesAtAxis`.
 */
export function openAtAxis(shape: Shape, full: FullExtent, tol = 0.004): Shape {
  const sides = sidesAtAxis(shape, full, tol)
  if (sides.length === 0) return shape
  const has = (s: GateSide) => sides.includes(s)
  if (shape.kind === 'range')
    return { kind: 'range', x: [has('w') ? null : shape.x[0], has('e') ? null : shape.x[1]] }
  if (shape.kind === 'rect')
    return {
      kind: 'rect',
      x: [has('w') ? null : shape.x[0], has('e') ? null : shape.x[1]],
      y: [has('s') ? null : shape.y[0], has('n') ? null : shape.y[1]],
    }
  if (shape.kind === 'polygon') {
    // a mapper over the full extent, 1000 px a side, whose snap zone is the same `tol`
    const xr = ordered(full.x)
    const yr = full.y ? ordered(full.y) : ([0, 1] as Span)
    const box = { x: 0, y: 0, w: 1000, h: 1000 }
    const m: EdgeMapper = {
      xr,
      yr,
      box,
      px: (v) => ((v - xr[0]) / (xr[1] - xr[0] || 1)) * box.w,
      py: (v) => box.h - ((v - yr[0]) / (yr[1] - yr[0] || 1)) * box.h,
    }
    return { kind: 'polygon', points: extendPolygon(shape.points, m, full, tol * 1000) }
  }
  return shape
}

/** Open sides among `sides` get the value of the plot edge, so a handle can drag them back in. */
export function closeSides(shape: Shape, m: EdgeMapper, sides: readonly GateSide[]): Shape {
  const [xl, xh] = ordered(m.xr)
  const [yl, yh] = ordered(m.yr)
  const on = (s: GateSide, v: number | null, edge: number) =>
    v === null && sides.includes(s) ? edge : v
  if (shape.kind === 'range')
    return { kind: 'range', x: [on('w', shape.x[0], xl), on('e', shape.x[1], xh)] }
  if (shape.kind !== 'rect') return shape
  return {
    kind: 'rect',
    x: [on('w', shape.x[0], xl), on('e', shape.x[1], xh)],
    y: [on('s', shape.y[0], yl), on('n', shape.y[1], yh)],
  }
}

/** Open sides of a rect or range gate. */
export function openSides(shape: Shape): GateSide[] {
  if (shape.kind === 'range')
    return [
      ...(shape.x[0] === null ? ['w' as const] : []),
      ...(shape.x[1] === null ? ['e' as const] : []),
    ]
  if (shape.kind !== 'rect') return []
  const out: GateSide[] = []
  if (shape.x[0] === null) out.push('w')
  if (shape.x[1] === null) out.push('e')
  if (shape.y[0] === null) out.push('s')
  if (shape.y[1] === null) out.push('n')
  return out
}

type P2 = [number, number]

/**
 * Polygon reaching the scale's full extent: each run of vertices in the snap zone or past it is
 * cut where the outline crosses the snap line and continued straight out to ±FAR, so the shape
 * on the plot is kept and every event beyond the axis on that stretch is inside (the polygon
 * counterpart of an open side). Already-extended polygons come back unchanged in shape.
 */
export function extendPolygon(
  points: readonly P2[],
  m: EdgeMapper,
  full: FullExtent,
  snapPx = OPEN_SNAP_PX,
): P2[] {
  let pts = points.map((p): P2 => [p[0], p[1]])
  for (const side of ['w', 'e', 's', 'n'] as const) {
    const line = snapLine(side, m, full, snapPx)
    if (line === null) continue
    const ax = side === 'w' || side === 'e' ? 0 : 1
    const low = side === 'w' || side === 's'
    const out = (p: P2) => (low ? p[ax] <= line : p[ax] >= line)
    const n = pts.length
    const first = pts.findIndex((p) => !out(p))
    if (first < 0 || !pts.some(out)) continue
    const far = low ? -FAR : FAR
    const cross = (a: P2, b: P2): P2 => {
      const t = (line - a[ax]) / (b[ax] - a[ax] || 1)
      const c: P2 = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]
      c[ax] = line
      return c
    }
    const farOf = (p: P2): P2 => (ax === 0 ? [far, p[1]] : [p[0], far])
    const next: P2[] = []
    for (let k = 0; k < n; k++) {
      const i = (first + k) % n
      const p = pts[i] as P2
      if (!out(p)) {
        next.push(p)
        continue
      }
      // A run of outside vertices: from the crossing on the way out to the one on the way back.
      let j = k
      while (j + 1 < n && out(pts[(first + j + 1) % n] as P2)) j++
      const prev = pts[(first + k - 1 + n) % n] as P2
      const last = pts[(first + j) % n] as P2
      const after = pts[(first + j + 1) % n] as P2
      const a = cross(prev, p)
      const b = cross(after, last)
      next.push(a, farOf(a), farOf(b), b)
      k = j
    }
    pts = next
  }
  return pts
}

/**
 * Open stretches of an extended polygon: the cut points `a` (going out) and `b` (coming back) on
 * the snap line, and the frame side the stretch runs out of.
 */
export function polygonOpenStretches(points: readonly P2[]): { a: P2; b: P2; side: GateSide }[] {
  const out: { a: P2; b: P2; side: GateSide }[] = []
  for (const r of outsideRuns(points)) {
    if (r.sideA === r.sideB) out.push({ a: r.a, b: r.b, side: r.sideA })
    else {
      // open on two sides around a corner: one stretch along each side, meeting at the corner
      const c = cornerOf(r.a, r.sideA, r.b, r.sideB)
      out.push({ a: r.a, b: c, side: r.sideA }, { a: c, b: r.b, side: r.sideB })
    }
  }
  return out
}

const sideOfFar = (q: P2): GateSide => (isFar(q[0]) ? (q[0] < 0 ? 'w' : 'e') : q[1] < 0 ? 's' : 'n')
const vertical = (s: GateSide) => s === 'w' || s === 'e'

/** The corner between a cut on one side's line and a cut on a perpendicular side's line. */
function cornerOf(a: P2, sa: GateSide, b: P2, sb: GateSide): P2 {
  if (vertical(sa) === vertical(sb)) return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  return vertical(sa) ? [a[0], b[1]] : [b[0], a[1]]
}

/**
 * Runs of FAR vertices of a polygon: the vertex before the run (`a`, going out), the one after it
 * (`b`, coming back), their indices and the sides the outline leaves and comes back through.
 */
function outsideRuns(points: readonly P2[]) {
  const n = points.length
  const isOut = (p: P2) => isFar(p[0]) || isFar(p[1])
  const runs: { i: number; j: number; a: P2; b: P2; sideA: GateSide; sideB: GateSide }[] = []
  for (let i = 0; i < n; i++) {
    const p = points[i] as P2
    const q = points[(i + 1) % n] as P2
    if (isOut(p) || !isOut(q)) continue
    // p -> q leaves the plot; walk to the vertex where the outline comes back
    let j = (i + 1) % n
    while (isOut(points[j] as P2) && j !== i) j = (j + 1) % n
    const last = points[(j - 1 + n) % n] as P2
    runs.push({ i, j, a: p, b: points[j] as P2, sideA: sideOfFar(q), sideB: sideOfFar(last) })
  }
  return runs
}

/** How far inside the axis limit (fraction of the full extent) "Close at the axis" puts a cut. */
export const CLOSE_INSET = 0.01

/**
 * An extended polygon closed again: every stretch running out beyond the axis is replaced by its
 * two cut points, moved just inside the axis limit so the next edit does not open it again.
 */
export function closePolygon(points: readonly P2[], full: FullExtent): P2[] {
  const runs = outsideRuns(points)
  if (runs.length === 0) return points.map((p): P2 => [p[0], p[1]])
  const inset = (side: GateSide, p: P2): P2 => {
    const ext = vertical(side) ? full.x : full.y
    if (!ext) return [p[0], p[1]]
    const [lo, hi] = ordered(ext)
    const d = CLOSE_INSET * (hi - lo)
    const q: P2 = [p[0], p[1]]
    const ax = vertical(side) ? 0 : 1
    q[ax] = side === 'w' || side === 's' ? Math.max(q[ax], lo + d) : Math.min(q[ax], hi - d)
    return q
  }
  // each run of FAR vertices becomes its two cuts (and the corner between them when the outline
  // went round one), moved just inside the axis limit; a cut may serve two runs
  const sidesOf = new Map<number, GateSide[]>()
  const cornerAfter = new Map<number, GateSide[]>()
  for (const r of runs) {
    sidesOf.set(r.i, [...(sidesOf.get(r.i) ?? []), r.sideA])
    sidesOf.set(r.j, [...(sidesOf.get(r.j) ?? []), r.sideB])
    if (vertical(r.sideA) !== vertical(r.sideB)) cornerAfter.set(r.i, [r.sideA, r.sideB])
  }
  const run = new Map(runs.map((r) => [r.i, r]))
  const out: P2[] = []
  points.forEach((p, k) => {
    if (isFar(p[0]) || isFar(p[1])) return
    out.push((sidesOf.get(k) ?? []).reduce((q, side) => inset(side, q), [p[0], p[1]] as P2))
    const r = run.get(k)
    const sides = cornerAfter.get(k)
    if (r && sides) {
      const [sa, sb] = sides as [GateSide, GateSide]
      out.push(inset(sb, inset(sa, cornerOf(r.a, sa, r.b, sb))))
    }
  })
  // two cuts moved onto the same spot (a vertex drawn right on the corner) count once
  return out.filter((p, k) => {
    const q = out[(k + 1) % out.length] as P2
    return out.length < 4 || p[0] !== q[0] || p[1] !== q[1]
  })
}

/**
 * A polygon vertex moved next to an open stretch: its far-out neighbour follows along the axis, so
 * the stretch keeps running straight out beyond the axis instead of slanting back across the plot.
 */
export function alignOpenStretch(points: readonly P2[], i: number): P2[] {
  const n = points.length
  const p = points[i]
  const out = points.map((q): P2 => [q[0], q[1]])
  if (!p || isFar(p[0]) || isFar(p[1])) return out
  for (const j of [(i + n - 1) % n, (i + 1) % n]) {
    const q = out[j]
    if (!q) continue
    if (isFar(q[1]) && !isFar(q[0])) q[0] = p[0]
    else if (isFar(q[0]) && !isFar(q[1])) q[1] = p[1]
  }
  return out
}

/** Whether a polygon edge from `a` to `b` runs out to a FAR vertex (an open stretch). */
export const farEdge = (a: P2, b: P2): boolean =>
  isFar(a[0]) || isFar(a[1]) || isFar(b[0]) || isFar(b[1])

/** Whether an ellipse reaches past the full extent (its events beyond the axis are not included). */
export function ellipseCrossesAxis(s: Shape, full: FullExtent): boolean {
  if (s.kind !== 'ellipse') return false
  const b = shapeBounds(s)
  if (!b) return false
  const [xl, xh] = ordered(full.x)
  if (b.x[0] < xl || b.x[1] > xh) return true
  if (!full.y) return false
  const [yl, yh] = ordered(full.y)
  return b.y[0] < yl || b.y[1] > yh
}

/** Tool shortcut letters (Toolbar / GatingView): typed into a fresh gate's name box they must not rename it. */
export const TOOL_KEYS = 'vhrpeqgm'
/** A plain tool key pressed while the default "Gate N" name is still fully selected (nothing typed yet). */
export function isToolKeyOverAutoName(
  e: {
    key: string
    ctrlKey: boolean
    metaKey: boolean
    altKey: boolean
    currentTarget: { value: string; selectionStart: number | null; selectionEnd: number | null }
  },
  name: string,
): boolean {
  const t = e.currentTarget
  return (
    e.key.length === 1 &&
    TOOL_KEYS.includes(e.key) &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    /^Gate \d+$/.test(name) &&
    t.value === name &&
    t.selectionStart === 0 &&
    t.selectionEnd === name.length
  )
}

/**
 * A population name cut into plain and superscript parts, so "CD3+ CD4-" shows its signs raised
 * ("CD3⁺ CD4⁻"). A run of + - − after a letter or digit is a sign when it ends the name, a word, a
 * path part or a bracket, or (a "+" run) runs straight into the next marker ("CD3+CD4-"). A hyphen
 * inside a name ("HLA-DR", "CD45-RA") stays a hyphen.
 */
export function signParts(name: string): { text: string; sup: boolean }[] {
  const out: { text: string; sup: boolean }[] = []
  let plain = ''
  const re = /[+\-−]+/g
  let last = 0
  for (let m = re.exec(name); m; m = re.exec(name)) {
    const before = name[m.index - 1]
    const after = name[m.index + m[0].length]
    const ends = after === undefined || /[\s/),;\]]/.test(after)
    const joins = m[0].endsWith('+') && after !== undefined && /[A-Za-z(]/.test(after)
    if (!before || !/[A-Za-z0-9)]/.test(before) || !(ends || joins)) continue
    plain += name.slice(last, m.index)
    if (plain) out.push({ text: plain, sup: false })
    plain = ''
    out.push({ text: m[0].replaceAll('-', '−'), sup: true })
    last = m.index + m[0].length
  }
  plain += name.slice(last)
  if (plain) out.push({ text: plain, sup: false })
  return out
}

type QuadTiltDoc = NonNullable<GateDoc['quadTilt']>
export type QuadPartId = 'ul' | 'ur' | 'll' | 'lr'

/** Which corner of its quadrant a straight quadrant rectangle is (null for anything else). */
export function quadPartOfRect(s: Shape): QuadPartId | null {
  if (s.kind !== 'rect') return null
  const left = s.x[0] === null
  const lower = s.y[0] === null
  return `${lower ? 'l' : 'u'}${left ? 'l' : 'r'}` as QuadPartId
}

/**
 * The four gates of a quadrant set whose cross is centred at (cx, cy). The cross has four arms,
 * each turned on its own: the right arm `h` degrees and the left arm `hl` (both anticlockwise from
 * the horizontal, so equal values make one straight tilted line), the top arm `v` and the bottom
 * arm `vb` (positive leans the top of the line to the right). Angles read on the plot: an axis'
 * full width counts as one unit (`ux`, `uy` scale units). Straight arms give the usual open
 * rectangles. Tilted wedges are polygons run out to ±FAR, so they take every event beyond the axes
 * like open sides do.
 */
export function quadShapes(
  cx: number,
  cy: number,
  h: number,
  v: number,
  ux = 1,
  uy = 1,
  hl = h,
  vb = v,
): Record<QuadPartId, Shape> {
  if (h === 0 && v === 0 && hl === 0 && vb === 0)
    return {
      ul: { kind: 'rect', x: [null, cx], y: [cy, null] },
      ur: { kind: 'rect', x: [cx, null], y: [cy, null] },
      ll: { kind: 'rect', x: [null, cx], y: [null, cy] },
      lr: { kind: 'rect', x: [cx, null], y: [null, cy] },
    }
  const g = { x: cx, y: cy, h, v, hl, vb, ux, uy }
  /** Where a ray from the centre leaves the ±FAR box. */
  const hit = (d: P2): P2 => {
    const t = Math.min(
      d[0] === 0 ? Number.POSITIVE_INFINITY : ((d[0] > 0 ? FAR : -FAR) - cx) / d[0],
      d[1] === 0 ? Number.POSITIVE_INFINITY : ((d[1] > 0 ? FAR : -FAR) - cy) / d[1],
    )
    return [cx + t * d[0], cy + t * d[1]]
  }
  const TAU = 2 * Math.PI
  const ang = (d: P2) => Math.atan2(d[1], d[0])
  /** Anticlockwise turn from a to b, in [0, 2π). */
  const turn = (a: number, b: number) => (((b - a) % TAU) + TAU) % TAU
  // the region swept anticlockwise from arm r1 to arm r2 (it may be wider than half a turn)
  const wedge = (r1: P2, r2: P2): Shape => {
    const a1 = ang(r1)
    const span = turn(a1, ang(r2))
    const corners = ([-FAR, FAR] as const)
      .flatMap((x) => ([-FAR, FAR] as const).map((y): P2 => [x, y]))
      .map((p) => ({ p, t: turn(a1, ang([p[0] - cx, p[1] - cy])) }))
      .filter((c) => c.t > 0 && c.t < span)
      .sort((a, b) => a.t - b.t)
      .map((c) => c.p)
    return { kind: 'polygon', points: [[cx, cy], hit(r1), ...corners, hit(r2)] }
  }
  const d = (end: QuadEnd) => armDir(end, g)
  return {
    ur: wedge(d('hr'), d('vt')),
    ul: wedge(d('vt'), d('hl')),
    ll: wedge(d('hl'), d('vb')),
    lr: wedge(d('vb'), d('hr')),
  }
}

/** A quadrant set's cross: centre, tilt of each line (degrees) and the units the angles read in. */
export interface QuadGeom {
  x: number
  y: number
  /** Right and top arms. */
  h: number
  v: number
  /** Left and bottom arms (each turns on its own). */
  hl: number
  vb: number
  ux: number
  uy: number
}

/** Direction (scale units) of one arm of a quadrant cross, from the centre outwards. */
export function armDir(
  end: QuadEnd,
  g: { h: number; v: number; hl: number; vb: number; ux: number; uy: number },
): [number, number] {
  const r = (deg: number) => (deg * Math.PI) / 180
  switch (end) {
    case 'hr':
      return [Math.cos(r(g.h)) * g.ux, Math.sin(r(g.h)) * g.uy]
    case 'hl':
      return [-Math.cos(r(g.hl)) * g.ux, -Math.sin(r(g.hl)) * g.uy]
    case 'vt':
      return [Math.sin(r(g.v)) * g.ux, Math.cos(r(g.v)) * g.uy]
    case 'vb':
      return [-Math.sin(r(g.vb)) * g.ux, -Math.cos(r(g.vb)) * g.uy]
  }
}

/** Any arm of the cross turned. */
export const quadTilted = (g: QuadGeom): boolean =>
  g.h !== 0 || g.v !== 0 || g.hl !== 0 || g.vb !== 0

/** The angle of each arm (degrees). */
export const armAngle = (end: QuadEnd, g: QuadGeom): number =>
  end === 'hr' ? g.h : end === 'hl' ? g.hl : end === 'vt' ? g.v : g.vb

/** The cross with one arm at a new angle. */
export const withArm = (g: QuadGeom, end: QuadEnd, deg: number): QuadGeom =>
  end === 'hr'
    ? { ...g, h: deg }
    : end === 'hl'
      ? { ...g, hl: deg }
      : end === 'vt'
        ? { ...g, v: deg }
        : { ...g, vb: deg }

/** Closest two neighbouring arms may come (degrees): each quadrant keeps a wedge of its own. */
export const ARM_GAP = 5

/**
 * The angle an arm may take (within ±75°) that keeps the arms in their order round the centre, at
 * least ARM_GAP apart, so the four wedges never overlap. Angles as read on the plot.
 */
export function clampArm(end: QuadEnd, deg: number, g: QuadGeom): number {
  const lim = (d: number) => Math.max(-75, Math.min(75, d))
  // anticlockwise from the right: right, top, left, bottom
  const ORDER: QuadEnd[] = ['hr', 'vt', 'hl', 'vb']
  const toAbs = (e: QuadEnd, d: number) =>
    e === 'hr' ? d : e === 'vt' ? 90 - d : e === 'hl' ? 180 + d : 270 - d
  const fromAbs = (e: QuadEnd, a: number) =>
    e === 'hr' ? a : e === 'vt' ? 90 - a : e === 'hl' ? a - 180 : 270 - a
  const i = ORDER.indexOf(end)
  const prev = ORDER[(i + 3) % 4] as QuadEnd
  const next = ORDER[(i + 1) % 4] as QuadEnd
  const mod = (a: number) => ((a % 360) + 360) % 360
  const lo = toAbs(prev, armAngle(prev, g))
  const span = mod(toAbs(next, armAngle(next, g)) - lo)
  // the arm's place measured anticlockwise from its previous neighbour, the far side split evenly
  let t = mod(toAbs(end, lim(deg)) - lo)
  if (t > span) t = t - span > (360 - span) / 2 ? 0 : span
  t = Math.max(ARM_GAP, Math.min(span - ARM_GAP, t))
  // back to the arm's own angle, near its unclamped value (no jump by a full turn)
  let a = fromAbs(end, lo + t)
  while (a - deg > 180) a -= 360
  while (deg - a > 180) a += 360
  return Math.round(lim(a) * 10) / 10
}

/** The cross a quadrant gate belongs to: straight (an open rectangle) or tilted (`quadTilt`). */
export function quadGeom(g: {
  shape: Shape
  quadTilt?:
    | {
        cx: number
        cy: number
        h: number
        v: number
        hl?: number
        vb?: number
        ux?: number
        uy?: number
      }
    | undefined
}): QuadGeom | null {
  const t = g.quadTilt
  if (t)
    return {
      x: t.cx,
      y: t.cy,
      h: t.h,
      v: t.v,
      hl: t.hl ?? t.h,
      vb: t.vb ?? t.v,
      ux: t.ux ?? 1,
      uy: t.uy ?? 1,
    }
  const s = g.shape.kind === 'rect' ? quadSplit(g.shape) : null
  return s ? { x: s.x, y: s.y, h: 0, v: 0, hl: 0, vb: 0, ux: 1, uy: 1 } : null
}

export type QuadEnd = 'hl' | 'hr' | 'vt' | 'vb'

/** Update for each gate of a quadrant set with the cross `g` (centre, arm angles, units). */
export function quadSetUpdates(
  members: readonly { id: string; shape: Shape; quadTilt?: QuadTiltDoc | undefined }[],
  g: QuadGeom,
): { id: string; shape: Shape; quadTilt: QuadTiltDoc | null }[] {
  const { x: cx, y: cy, h, v, hl, vb, ux, uy } = g
  const shapes = quadShapes(cx, cy, h, v, ux, uy, hl, vb)
  const straight = !quadTilted(g)
  return members.flatMap((g) => {
    const part = g.quadTilt?.part ?? (g.shape.kind === 'rect' ? quadPartOfRect(g.shape) : null)
    if (!part) return []
    return [
      {
        id: g.id,
        shape: shapes[part],
        quadTilt: straight
          ? null
          : {
              part,
              cx,
              cy,
              h,
              v,
              ...(hl !== h ? { hl } : {}),
              ...(vb !== v ? { vb } : {}),
              ux,
              uy,
            },
      },
    ]
  })
}

/**
 * The angle (degrees, within ±75) an arm dragged to `val` gives, snapping to straight near 0 and
 * kept clear of its neighbouring arms.
 */
export function tiltAtPoint(end: QuadEnd, g: QuadGeom, val: [number, number]): number {
  const dx = (val[0] - g.x) / g.ux
  const dy = (val[1] - g.y) / g.uy
  const sign = end === 'hl' || end === 'vb' ? -1 : 1
  const a =
    end === 'hl' || end === 'hr'
      ? Math.atan2(sign * dy, sign * dx)
      : Math.atan2(sign * dx, sign * dy)
  let deg = (a * 180) / Math.PI
  // dragged round past the line's own side: hold at the limit on the side it went
  if (Math.abs(deg) > 90) deg = deg > 0 ? 75 : -75
  deg = Math.max(-75, Math.min(75, deg))
  if (Math.abs(deg) < 1.5) deg = 0
  return clampArm(end, Math.round(deg * 10) / 10, g)
}

/** Where each half of the cross meets the plot frame (null when it does not), in pixels. */
export function quadEnds(
  g: QuadGeom,
  m: {
    px: (v: number) => number
    py: (v: number) => number
    box: { x: number; y: number; w: number; h: number }
  },
): Record<QuadEnd, [number, number] | null> {
  const c: [number, number] = [m.px(g.x), m.py(g.y)]
  const kx = m.px(g.x + 1) - c[0]
  const ky = m.py(g.y + 1) - c[1]
  const px = (end: QuadEnd): [number, number] => {
    const d = armDir(end, g)
    return [d[0] * kx, d[1] * ky]
  }
  const { x, y, w, h } = m.box
  const ray = (d: [number, number]): [number, number] | null => {
    let t = Number.POSITIVE_INFINITY
    if (d[0] > 1e-9) t = Math.min(t, (x + w - c[0]) / d[0])
    else if (d[0] < -1e-9) t = Math.min(t, (x - c[0]) / d[0])
    if (d[1] > 1e-9) t = Math.min(t, (y + h - c[1]) / d[1])
    else if (d[1] < -1e-9) t = Math.min(t, (y - c[1]) / d[1])
    return Number.isFinite(t) && t >= 0 ? [c[0] + t * d[0], c[1] + t * d[1]] : null
  }
  return { hr: ray(px('hr')), hl: ray(px('hl')), vt: ray(px('vt')), vb: ray(px('vb')) }
}

/**
 * Where to put the round tilt handles: wherever each half of the cross crosses the plot frame, in
 * pixels. From a centre inside the plot that is one point per half; with the centre zoomed out of
 * view a half can cross the frame twice (in and out again) or not at all.
 */
export function quadFrameHandles(
  g: QuadGeom,
  m: {
    px: (v: number) => number
    py: (v: number) => number
    box: { x: number; y: number; w: number; h: number }
  },
): { end: QuadEnd; at: [number, number] }[] {
  const c: [number, number] = [m.px(g.x), m.py(g.y)]
  const kx = m.px(g.x + 1) - c[0]
  const ky = m.py(g.y + 1) - c[1]
  const px = (end: QuadEnd): [number, number] => {
    const d = armDir(end, g)
    return [d[0] * kx, d[1] * ky]
  }
  const { x, y, w, h } = m.box
  const out: { end: QuadEnd; at: [number, number] }[] = []
  const along = (end: QuadEnd, d: [number, number]) => {
    // the half-line c + t·d (t ≥ 0) clipped to the frame: t0 where it enters, t1 where it leaves
    let t0 = 0
    let t1 = Number.POSITIVE_INFINITY
    const clip = (p: number, dd: number, lo: number, hi: number): boolean => {
      if (Math.abs(dd) < 1e-9) return p >= lo && p <= hi
      const ta = (lo - p) / dd
      const tb = (hi - p) / dd
      t0 = Math.max(t0, Math.min(ta, tb))
      t1 = Math.min(t1, Math.max(ta, tb))
      return true
    }
    if (!clip(c[0], d[0], x, x + w) || !clip(c[1], d[1], y, y + h) || t0 > t1) return
    const ts = t0 > 1e-9 ? [t0] : []
    if (Number.isFinite(t1) && t1 > t0 + 1e-9) ts.push(t1)
    for (const t of ts) out.push({ end, at: [c[0] + t * d[0], c[1] + t * d[1]] })
  }
  for (const end of ['hr', 'hl', 'vt', 'vb'] as const) along(end, px(end))
  return out
}

/**
 * Median of the events on a density grid (row-major, bottom row = lowest y), per axis, in scale
 * units: where a quadrant made from the keyboard is centred. Null when the grid is empty.
 */
export function gridMedian(g: {
  data: ArrayLike<number>
  nx: number
  ny: number
  xr: [number, number]
  yr: [number, number]
}): [number, number] | null {
  const mx = new Float64Array(g.nx)
  const my = new Float64Array(g.ny)
  let total = 0
  for (let iy = 0; iy < g.ny; iy++)
    for (let ix = 0; ix < g.nx; ix++) {
      const v = g.data[iy * g.nx + ix] ?? 0
      if (!(v > 0)) continue
      mx[ix] = (mx[ix] ?? 0) + v
      my[iy] = (my[iy] ?? 0) + v
      total += v
    }
  if (!(total > 0)) return null
  const med = (arr: Float64Array, r: [number, number]) => {
    let acc = 0
    for (let i = 0; i < arr.length; i++) {
      acc += arr[i] ?? 0
      if (acc >= total / 2) return r[0] + ((i + 0.5) / arr.length) * (r[1] - r[0])
    }
    return (r[0] + r[1]) / 2
  }
  return [med(mx, g.xr), med(my, g.yr)]
}

type DensityGrid = Parameters<typeof gridMedian>[0]

/**
 * The deepest dip between two populations in a marginal histogram (lightly smoothed): the lowest
 * bin between the tallest peak and another peak at least 1/8 of the bins away, chosen where the
 * lower of the two peaks stands highest above the dip. Null when there is no clear dip (it must
 * fall below half the lower peak). Returns a bin index.
 */
export function histValley(h: ArrayLike<number>): number | null {
  const n = h.length
  if (n < 8) return null
  const w = Math.max(1, Math.round(n / 40))
  const f = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    let s = 0
    let c = 0
    // the outermost bins hold the events piled at the axis limits: not a population
    for (let j = Math.max(1, i - w); j <= Math.min(n - 2, i + w); j++) {
      s += h[j] ?? 0
      c++
    }
    f[i] = c > 0 ? s / c : 0
  }
  let top = 0
  for (let i = 1; i < n; i++) if ((f[i] as number) > (f[top] as number)) top = i
  let best: { at: number; depth: number } | null = null
  for (let j = 0; j < n; j++) {
    if (Math.abs(j - top) < n / 8) continue
    const fj = f[j] as number
    // only local peaks
    if (fj <= 0 || fj < (f[j - 1] ?? 0) || fj < (f[j + 1] ?? 0)) continue
    const [a, b] = j < top ? [j, top] : [top, j]
    let at = a
    for (let i = a; i <= b; i++) if ((f[i] as number) < (f[at] as number)) at = i
    const low = Math.min(fj, f[top] as number)
    const dip = f[at] as number
    if (dip > low / 2) continue
    const depth = low - dip
    if (!best || depth > best.depth) best = { at, depth }
  }
  return best ? best.at : null
}

/**
 * Where a quadrant made from the keyboard is centred: on each axis the dip between the two main
 * populations (as FlowJo users set thresholds between modes), else the median there.
 */
export function gridSplit(g: DensityGrid): [number, number] | null {
  const med = gridMedian(g)
  if (!med) return null
  const mx = new Float64Array(g.nx)
  const my = new Float64Array(g.ny)
  for (let iy = 0; iy < g.ny; iy++)
    for (let ix = 0; ix < g.nx; ix++) {
      const v = g.data[iy * g.nx + ix] ?? 0
      if (!(v > 0)) continue
      mx[ix] = (mx[ix] ?? 0) + v
      my[iy] = (my[iy] ?? 0) + v
    }
  const at = (i: number | null, n: number, r: [number, number], fallback: number) =>
    i === null ? fallback : r[0] + ((i + 0.5) / n) * (r[1] - r[0])
  return [at(histValley(mx), g.nx, g.xr, med[0]), at(histValley(my), g.ny, g.yr, med[1])]
}

/**
 * The magnetic gate Enter makes: around the densest population, as a magnetic click there, its
 * edge let out step by step until the gate is a usable size (at least 1/12 of the view each way),
 * never past half the view. Null when the grid is empty.
 */
export function keyboardMagnetic(g: DensityGrid): Extract<Shape, { kind: 'polygon' }> | null {
  let peak = -1
  let k = -1
  for (let i = 0; i < g.nx * g.ny; i++) {
    const v = g.data[i] ?? 0
    const [cx, cy] = [i % g.nx, Math.floor(i / g.nx)]
    // not the events piled at an axis limit
    if (cx === 0 || cy === 0 || cx === g.nx - 1 || cy === g.ny - 1) continue
    if (v > peak) {
      peak = v
      k = i
    }
  }
  if (!(peak > 0)) return null
  const ix = k % g.nx
  const iy = (k - ix) / g.nx
  const seed: [number, number] = [
    g.xr[0] + ((ix + 0.5) / g.nx) * (g.xr[1] - g.xr[0]),
    g.yr[0] + ((iy + 0.5) / g.ny) * (g.yr[1] - g.yr[0]),
  ]
  const span = (p: [number, number][], i: 0 | 1, r: [number, number]) =>
    (Math.max(...p.map((q) => q[i])) - Math.min(...p.map((q) => q[i]))) / Math.abs(r[1] - r[0])
  let shape: Extract<Shape, { kind: 'polygon' }> | null = null
  for (const fraction of [0.15, 0.08, 0.04, 0.02]) {
    const s = magneticPolygon(g, seed, { fraction })
    if (!s) break
    const pts = s.points as [number, number][]
    const [w, h] = [span(pts, 0, g.xr), span(pts, 1, g.yr)]
    if (shape && (w > 0.5 || h > 0.5)) break
    shape = s
    if (w >= 1 / 12 && h >= 1 / 12) break
  }
  return shape
}
