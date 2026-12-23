import {
  contourOutliers,
  contourPlan,
  densityScaleMax,
  type EdgeClamp,
  edgeClampOf,
  markerSigned,
} from '@flowstate/plot-engine'
import type { Gate } from '@flowstate/schemas'
import {
  DEFAULT_LAYOUT_STYLE,
  fixedPageSamples,
  gatesForSample,
  type LayoutChartItem,
  type LayoutItem,
  type LayoutLabelItem,
  type LayoutLineItem,
  type LayoutOverlayItem,
  type LayoutPlotItem,
  type LayoutSheet,
  type LayoutStat,
  type LayoutStyle,
  type LayoutTableItem,
  type LayoutTextItem,
  missingChartText,
  pageDims,
  populationPath,
  resolveContour,
  type SampleDoc,
  sheetSample,
} from '@flowstate/state'
import { chartDeps, loadChartData } from '../views/charts/layoutData'
import {
  capEdgePiles,
  chainGates,
  derivedRange,
  fittedRange,
  fmtCount,
  fmtPct,
  gatesMissingParams,
  gatesOnPlot,
  lackText,
  paramLabel,
} from '../views/gating/lib'
import { fitSamplesOf, popFittedRange } from '../views/gating/popFit'
import { formatStat } from '../views/tables/compute'
import { renderChartSvg } from './charts'
import { colorMapLut, contourColors, contourFillAlpha, dotColor } from './colormaps'
import {
  type AxisInfoLite,
  cachedFragment,
  loadAxis,
  loadClamp,
  loadCounts,
  loadHist1d,
  loadHist2d,
  loadLimits,
  loadPoints,
  loadStats,
  type RenderEnv,
  rememberFragment,
  sampleCtx,
} from './data'
import {
  itemParams,
  MISSING_ATTR,
  MISSING_POP,
  mapItemParams,
  missingIn,
  resolveItem,
  stainDim,
  stainMaps,
} from './resolve'
import {
  layoutSampleName,
  layoutShortSampleName,
  sharedNamePrefix,
  trimSampleName,
} from './sampleName'
import { esc, n2 } from './svgText'
import {
  INK,
  labelSvg,
  type OverlaySeriesSpec,
  overlayTileSvg,
  type PlotTileSpec,
  placeholderSvg,
  plotBoxOf,
  plotTileSvg,
  type TitleFit,
  tableSvg,
  textSvg,
  titleFit,
  titleSizeAt,
} from './tile'

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
/** Smallest point size drawn (points); smaller or negative stored sizes are raised to it. */
export const MIN_DOT = 0.2

export const STAT_LABELS: Record<string, string> = {
  count: 'Count',
  percent_parent: '% parent',
  percent_total: '% total',
  mean: 'Mean',
  median: 'Median',
  geomean: 'Geo mean',
  sd: 'SD',
  cv: 'CV %',
  rcv: 'rCV %',
  min: 'Min',
  max: 'Max',
  mode: 'Mode',
  p5: '5th pct',
  p10: '10th pct',
  p25: '25th pct',
  p75: '75th pct',
  p90: '90th pct',
  p95: '95th pct',
  p99: '99th pct',
}

export function popName(env: RenderEnv, sampleId: string, pop: string | null): string {
  if (pop === null) return 'All events'
  const s = env.doc.samples[sampleId]
  const g = s && env.doc.groups[s.groupId]
  return g?.gates[pop]?.name ?? 'Missing population'
}

/** Tokens a text item or plot title expands. */
export const TEXT_TOKENS = ['{sample}', '{population}', '{group}', '{layout}', '{date}'] as const

/** `{words}` in a text that are not tokens (left as typed; the Inspector flags them). */
export function unknownTokens(s: string): string[] {
  const known = new Set<string>(TEXT_TOKENS)
  return [...new Set([...s.matchAll(/\{[^{}\s]+\}/g)].map((m) => m[0]))].filter(
    (t) => !known.has(t),
  )
}

/**
 * The item whose population `{population}` in a text names: the nearest plot (centre to centre)
 * that shows a population, else the page's first one.
 */
export function populationItemFor(
  items: readonly LayoutItem[],
  at: Pick<LayoutItem, 'x' | 'y' | 'w' | 'h'>,
): LayoutPlotItem | LayoutLabelItem | LayoutOverlayItem | undefined {
  const cx = at.x + at.w / 2
  const cy = at.y + at.h / 2
  let best: LayoutPlotItem | LayoutLabelItem | LayoutOverlayItem | undefined
  let bestD = Number.POSITIVE_INFINITY
  for (const it of items) {
    if (it.kind !== 'plot' && it.kind !== 'label' && it.kind !== 'overlay') continue
    const d = Math.hypot(it.x + it.w / 2 - cx, it.y + it.h / 2 - cy)
    if (d < bestD) {
      best = it
      bestD = d
    }
  }
  return best
}

/** Name of the population `{population}` stands for in a text item, drawn for `sampleId`. */
function textPopulation(
  env: RenderEnv,
  layout: LayoutSheet,
  t: LayoutTextItem,
  sampleId: string,
): string {
  const near = populationItemFor(layout.items, t)
  if (!near) return ''
  const r = resolveItem(env.doc, layout, near, sampleId).item
  if (r.kind === 'overlay') {
    const first = r.series[0]
    return first ? popName(env, first.sample ?? sampleId, first.population) : ''
  }
  if (r.kind !== 'plot' && r.kind !== 'label') return ''
  const sid = r.sample ?? sampleId
  const pop = r.population
  return popName(env, sid, pop)
}

/**
 * `{sample}` in a page's text, on a comparison page (every plot, overlay, table and label fixed to
 * a sample): the samples the page shows, not the one it happens to be drawn for.
 */
function pageSampleText(env: RenderEnv, layout: LayoutSheet, iter: string, s: string): string {
  if (!s.includes('{sample}')) return s
  const shown = fixedPageSamples(env.doc.samples, layout)
  if (shown.length === 0 || (shown.length === 1 && shown[0] === iter)) return s
  const names = shown.map((sid) =>
    shown.length > 1
      ? layoutShortSampleName(env.doc, layout, sid)
      : layoutSampleName(env.doc, layout, sid),
  )
  return s.replaceAll('{sample}', names.join(', '))
}

export function expandTokens(
  env: RenderEnv,
  layout: LayoutSheet,
  sampleId: string,
  s: string,
  population?: string,
): string {
  const sample = env.doc.samples[sampleId]
  // The drawn sample's group (a layout may cover several groups).
  const group = env.doc.groups[sample?.groupId ?? ''] ?? env.doc.groups[layout.groupId]
  if (population !== undefined) s = s.replaceAll('{population}', population)
  return s
    .replaceAll('{sample}', sample ? layoutSampleName(env.doc, layout, sampleId) : '')
    .replaceAll('{group}', group?.name ?? '')
    .replaceAll('{layout}', layout.name)
    .replaceAll('{date}', new Date().toISOString().slice(0, 10))
}

/**
 * Whether the page shows another sample than the one it is drawn for: a plot fixed to another
 * sample, or plots of several samples. The default plot titles then name their sample, so a figure
 * never shows one sample's plot under another's name.
 */
export function pageMixesSamples(layout: LayoutSheet, iter: string): boolean {
  return layout.items.some((i) => i.kind === 'plot' && !!i.sample && i.sample !== iter)
}

const pick = <T>(v: T | null | undefined, d: T): T => (v === null || v === undefined ? d : v)

/** Marks a gate (or a population below one) that the drawn sample has its own version of. */
export const TAILORED_MARK = '†'
export const TAILORED_NOTE = '† Gate tailored for this sample'
/** Set on an item fragment that shows a tailored mark, so the page gets the footnote. */
const TAILORED_ATTR = 'data-fs-tailored="1"'

/** Ids of the gates `sampleId` has its own (tailored) version of. */
function tailoredOf(env: RenderEnv, sampleId: string): Record<string, unknown> {
  const s = env.doc.samples[sampleId]
  return (s && env.doc.groups[s.groupId]?.tailored[sampleId]) || {}
}
const flagTailored = (svg: string, marked: boolean) =>
  marked ? `<g ${TAILORED_ATTR}>${svg}</g>` : svg

/** The layout style with a plot's own overrides (axis text, colour map, gates) applied. */
export function plotStyle(style: LayoutStyle, it: LayoutPlotItem | LayoutOverlayItem): LayoutStyle {
  const out: LayoutStyle = {
    ...style,
    showTitle: pick(it.showTitle, style.showTitle ?? true),
    showXLabel: pick(it.showXLabel, style.showXLabel ?? true),
    showYLabel: pick(it.showYLabel, style.showYLabel ?? true),
    showXTicks: pick(it.showXTicks, style.showXTicks ?? true),
    showYTicks: pick(it.showYTicks, style.showYTicks ?? true),
  }
  if (it.kind !== 'plot') return out
  return {
    ...out,
    colorMap: pick(it.colorMap, style.colorMap),
    showGates: pick(it.showGates, style.showGates),
    showGateLabels: pick(it.showGateLabels, style.showGateLabels),
  }
}

/** Axis for a dimension: the item's limits (data units) when set, else its range or the default. */
async function limitedAxis(
  env: RenderEnv,
  dim: LayoutPlotItem['x_dim'],
  paramRange: number,
  range: [number, number] | null,
  lim: [number | null, number | null] | null | undefined,
): Promise<AxisInfoLite> {
  const auto = await loadAxis(env, dim, paramRange, range)
  if (!lim || (lim[0] === null && lim[1] === null)) return auto
  return loadAxis(env, dim, paramRange, await loadLimits(env, dim, lim, auto.range))
}

async function renderPlot(
  env: RenderEnv,
  layout: LayoutSheet,
  it: LayoutPlotItem,
  iter: string,
  byStain: Record<string, string> = {},
): Promise<string> {
  const style = plotStyle(layout.style, it)
  const sampleId = it.sample ?? iter
  const c = sampleCtx(env, sampleId)
  const sample = env.doc.samples[sampleId]
  if (!c || !sample) return placeholderSvg(it.w, it.h, 'Sample not loaded', style)
  if (it.population !== null && !c.gates.some((g) => g.id === it.population)) {
    return placeholderSvg(it.w, it.h, 'Population not found', style)
  }
  const lacking = it.population ? lackingOf(env, sampleId, sample).get(it.population) : undefined
  if (lacking) return placeholderSvg(it.w, it.h, lackText(lacking), style)
  const isHist = it.plotKind === 'histogram' || it.y_dim === null
  const name = popName(env, sampleId, it.population)
  const { counts, total } = await loadCounts(env, c)
  const popCount = it.population ? (counts[it.population] ?? 0) : total
  const titleText = plotTitle(env, layout, it, iter, `n=${fmtCount(popCount)}`)
  const fit = gridTitle(env, layout, it, iter, titleText)
  const box = plotBoxOf(it.w, it.h, style, titleText !== '', fit?.lines)
  const rangeOf = (param: string) => sample.params.find((p) => p.name === param)?.range ?? 262144
  const labelOf = (param: string) => {
    const p = sample.params.find((q) => q.name === param)
    return stainLabel(byStain, param) ?? (p ? paramLabel(p) : param)
  }
  const chain = chainGates(c.gates, it.population)
  // A gated population opens fitted to its own events, as in Gating (limits and set ranges win).
  // Fitted over every loaded sample of the sample's group, as in Gating, so pages match.
  const group = env.doc.groups[sample.groupId]
  const fitSamples = group
    ? fitSamplesOf(
        env.doc,
        group,
        it.population,
        Object.fromEntries(env.doc.sampleOrder.map((sid) => [sid, env.engineIdOf(sid)])),
        Object.fromEntries(env.doc.sampleOrder.map((sid) => [sid, env.compVersionOf(sid)])),
      )
    : []
  const fitted = async (d: LayoutPlotItem['x_dim']) =>
    it.population === null
      ? fittedRange(sample, d)
      : ((await popFittedRange({
          engine: env.engine,
          ...(fitSamples.length > 0
            ? { samples: fitSamples }
            : { engineId: c.engineId, compVersion: c.compVersion, chain }),
          pop: it.population,
          dim: d,
          paramRange: rangeOf(d.param),
        }).catch(() => null)) ?? derivedRange(sample, d))
  const xInfo = await limitedAxis(
    env,
    it.x_dim,
    rangeOf(it.x_dim.param),
    it.xRange ?? (await fitted(it.x_dim)),
    it.xLim,
  )
  const xAxis = { ...xInfo, label: labelOf(it.x_dim.param) }
  const sc = env.scale
  const outW = Math.round(box.w * sc)
  const outH = Math.round(box.h * sc)
  const yDim = it.y_dim
  const dotSize = Math.max(MIN_DOT, it.dotSize ?? style.dotSize)
  const tailored = style.markTailored === false ? {} : tailoredOf(env, sampleId)
  const labelsShown = style.showGates && style.showGateLabels && style.gateLabelFont > 0
  let marked = false
  const gateOverlays = (view: Parameters<typeof gatesOnPlot>[2]) =>
    gatesOnPlot(c.gates, it.population, view).map((g) => {
      const mine = !!tailored[g.id]
      if (mine && labelsShown) marked = true
      // stain names on a figure read as their markers ("Helios− FoxP3+", not the full $PnS)
      const shown = markerSigned(g.name)
      const label = mine ? `${shown}${TAILORED_MARK}` : shown
      return {
        id: g.id,
        name: label,
        shape: g.shape,
        text: `${label}  ${fmtPct(counts[g.id], popCount)}`,
      }
    })

  if (isHist || !yDim) {
    const bins = clamp(Math.round(box.w * sc * 0.6), 64, 512)
    const h = await loadHist1d(env, c, it.x_dim, xInfo.range, bins, chain, it.population)
    const [lo, hi] = await loadClamp(env, it.x_dim)
    const gates = gateOverlays({
      x: it.x_dim,
      y: null,
      kind: 'histogram',
      xRange: null,
      yRange: null,
    })
    const svg = plotTileSvg({
      w: it.w,
      h: it.h,
      style,
      title: titleText || null,
      titleSize: fit?.size,
      titleLines: fit?.lines,
      kind: 'histogram',
      x: xAxis,
      y: { range: [0, 1], ticks: [], label: '' },
      imageHref: null,
      grid: null,
      hist: h.data,
      histClamp: edgeClampOf(lo, hi, xInfo.range, h.data.length),
      histNorm: it.histNorm ?? 'max',
      gates,
    })
    return flagTailored(svg, marked)
  }

  const yInfo = await limitedAxis(
    env,
    yDim,
    rangeOf(yDim.param),
    it.yRange ?? (await fitted(yDim)),
    it.yLim,
  )
  const yAxis = { ...yInfo, label: labelOf(yDim.param) }
  const overlays = gateOverlays({
    x: it.x_dim,
    y: yDim,
    kind: it.plotKind,
    xRange: null,
    yRange: null,
  })
  // Events a clamping scale (log) piles on an axis edge: not drawn and kept out of the colour and
  // contour scaling, as on screen (the pile is not a population).
  const [cxl, cxh] = await loadClamp(env, it.x_dim)
  const [cyl, cyh] = await loadClamp(env, yDim)
  const nb = clamp(Math.round(Math.min(box.w, box.h) * Math.min(sc, 4) * 0.5), 64, 256)
  const h = await loadHist2d(
    env,
    c,
    it.x_dim,
    yDim,
    xInfo.range,
    yInfo.range,
    [nb, nb],
    chain,
    it.population,
  )
  const ex = edgeClampOf(cxl, cxh, xInfo.range, h.nx)
  const ey = edgeClampOf(cyl, cyh, yInfo.range, h.ny)
  // Saturated events on a scale that does not clamp (a linear axis at the instrument maximum) pile
  // the same way: an edge row or column far denser than the one next to it.
  const sat = saturatedEdges(h.data, h.nx, h.ny)
  const sx = { low: sat.x.clampedLow && !ex.clampedLow, high: sat.x.clampedHigh && !ex.clampedHigh }
  const sy = { low: sat.y.clampedLow && !ey.clampedLow, high: sat.y.clampedHigh && !ey.clampedHigh }
  if (sx.low) ex.clampedLow = true
  if (sx.high) ex.clampedHigh = true
  if (sy.low) ey.clampedLow = true
  if (sy.high) ey.clampedHigh = true
  const bw = (xInfo.range[1] - xInfo.range[0]) / h.nx
  const bh = (yInfo.range[1] - yInfo.range[0]) / h.ny
  const capped = capEdgePiles(h.data, h.nx, h.ny, ex, ey)
  const occupancy = { counts: capped, nx: h.nx, ny: h.ny }
  // Points are float32: compare with the clamp values as float32 too.
  const f32 = (v: number | null) => (v === null ? Number.NaN : Math.fround(v))
  const [fxl, fxh, fyl, fyh] = [f32(cxl), f32(cxh), f32(cyl), f32(cyh)]
  const onScale = (pts: Float32Array): Float32Array => {
    if (!ex.clampedLow && !ex.clampedHigh && !ey.clampedLow && !ey.clampedHigh) return pts
    const out = new Float32Array(pts.length)
    let k = 0
    for (let i = 0; i + 1 < pts.length; i += 2) {
      const vx = pts[i] as number
      const vy = pts[i + 1] as number
      if (
        (ex.clampedLow && vx === fxl) ||
        (ex.clampedHigh && vx === fxh) ||
        (ey.clampedLow && vy === fyl) ||
        (ey.clampedHigh && vy === fyh) ||
        (sx.low && vx < xInfo.range[0] + bw) ||
        (sx.high && vx >= xInfo.range[1] - bw) ||
        (sy.low && vy < yInfo.range[0] + bh) ||
        (sy.high && vy >= yInfo.range[1] - bh)
      )
        continue
      out[k++] = vx
      out[k++] = vy
    }
    return out.subarray(0, k)
  }
  let imageHref: string | null = null
  let grid: {
    counts: ArrayLike<number>
    nx: number
    ny: number
    max: number
    levels?: number[]
  } | null = null
  let contour: PlotTileSpec['contour']
  if (it.plotKind === 'dot') {
    const pts = await loadPoints(
      env,
      c,
      it.x_dim,
      yDim,
      chain,
      it.population,
      sc < 1 ? 15000 : 60000,
    )
    imageHref = await env.raster.dots({
      points: onScale(pts.data),
      xr: xInfo.range,
      yr: yInfo.range,
      outW,
      outH,
      size: dotSize * sc,
      shape: it.pointShape ?? style.pointShape ?? 'circle',
      color: dotColor(style.colorMap),
    })
  } else if (it.plotKind === 'contour') {
    const co = resolveContour(style, it)
    const plan = contourPlan(capped, h.data, h.nx, h.ny, ex, ey, {
      levels: co.contourLevels,
      smooth: co.contourSmooth,
    })
    grid = {
      counts: plan.field,
      nx: h.nx,
      ny: h.ny,
      max: plan.levels.at(-1) ?? 0,
      levels: plan.levels,
    }
    contour = {
      width: co.contourWidth,
      colors: contourColors(co.contourColorBy, style.colorMap, plan.levels.length, INK),
      fill: co.contourFill,
      fillAlpha: contourFillAlpha(co.contourColorBy, plan.levels.length),
    }
    const lowest = plan.levels[0]
    if (co.contourOutliers && lowest !== undefined) {
      const pts = await loadPoints(
        env,
        c,
        it.x_dim,
        yDim,
        chain,
        it.population,
        sc < 1 ? 8000 : 30000,
      )
      imageHref = await env.raster.dots({
        points: contourOutliers(
          onScale(pts.data),
          plan.field,
          h.nx,
          h.ny,
          xInfo.range,
          yInfo.range,
          lowest,
        ),
        xr: xInfo.range,
        yr: yInfo.range,
        outW,
        outH,
        size: Math.max(MIN_DOT, dotSize * 0.6) * sc,
        shape: it.pointShape ?? style.pointShape ?? 'circle',
        color: '#6b7280',
      })
    }
  } else {
    // Pseudocolour: events drawn in the chosen shape and size, coloured by their bin's density.
    const pts = await loadPoints(
      env,
      c,
      it.x_dim,
      yDim,
      chain,
      it.population,
      // Thumbnails are a few pixels per plot: fewer events look the same there.
      sc < 1 ? 20000 : 100000,
    )
    imageHref = await env.raster.density({
      points: onScale(pts.data),
      xr: xInfo.range,
      yr: yInfo.range,
      size: dotSize * sc,
      counts: capped,
      nx: h.nx,
      ny: h.ny,
      max: h.max,
      scaleMax: densityScaleMax(h.data, h.nx, h.ny, ex, ey, 1),
      lut: colorMapLut(style.colorMap),
      outW,
      outH,
      shape: it.pointShape ?? style.pointShape ?? 'circle',
      sizeMul: dotSize / DEFAULT_LAYOUT_STYLE.dotSize,
    })
  }
  const svg = plotTileSvg({
    w: it.w,
    h: it.h,
    style,
    title: titleText || null,
    titleSize: fit?.size,
    titleLines: fit?.lines,
    kind: it.plotKind,
    x: xAxis,
    y: yAxis,
    imageHref,
    grid,
    contour,
    hist: null,
    occupancy,
    gates: overlays,
  })
  return flagTailored(svg, marked)
}

/**
 * Populations this sample cannot have: a gate, or one above it, needs a parameter the sample lacks
 * (after channel and stain mapping). They print "—" and the reason, never 0, as in the Tables view.
 */
function lackingOf(env: RenderEnv, sampleId: string, sample: SampleDoc): Map<string, string[]> {
  return sample.params ? gatesMissingParams(gatesForSample(env.doc, sampleId), sample) : new Map()
}

/**
 * Edges of a 2-D histogram holding a pile: an edge row or column with more than 4 times the
 * events of its neighbour and at least 0.2% of all events.
 */
export function saturatedEdges(
  data: ArrayLike<number>,
  nx: number,
  ny: number,
): { x: EdgeClamp; y: EdgeClamp } {
  const col = (ix: number) => {
    let s = 0
    for (let iy = 0; iy < ny; iy++) s += data[iy * nx + ix] ?? 0
    return s
  }
  const row = (iy: number) => {
    let s = 0
    for (let ix = 0; ix < nx; ix++) s += data[iy * nx + ix] ?? 0
    return s
  }
  let total = 0
  for (let i = 0; i < nx * ny; i++) total += data[i] ?? 0
  const pile = (edge: number, next: number) => edge > 4 * next && edge >= total * 0.002
  if (nx < 3 || ny < 3 || total <= 0) return { x: {}, y: {} }
  return {
    x: { clampedLow: pile(col(0), col(1)), clampedHigh: pile(col(nx - 1), col(nx - 2)) },
    y: { clampedLow: pile(row(0), row(1)), clampedHigh: pile(row(ny - 1), row(ny - 2)) },
  }
}

/** "CD4 · " when every series of an overlay shows the same population (the legend names samples). */
function overlayPopulation(env: RenderEnv, it: LayoutOverlayItem, iter: string): string {
  const first = it.series[0]
  if (!first || it.series.some((s) => s.population !== first.population)) return ''
  if (new Set(it.series.map((s) => s.sample ?? iter)).size < 2) return ''
  return `${popName(env, first.sample ?? iter, first.population)} · `
}

/** An overlay's title as drawn ('' when titles are off). */
function overlayTitle(
  env: RenderEnv,
  layout: LayoutSheet,
  it: LayoutOverlayItem,
  iter: string,
): string {
  if (plotStyle(layout.style, it).showTitle === false) return ''
  if (it.title !== null) return expandTokens(env, layout, iter, it.title)
  const firstSample = env.doc.samples[it.series[0]?.sample ?? iter]
  const xDim = (firstSample && stainDim(env.doc, firstSample, it.x_dim)) ?? it.x_dim
  const p0 = firstSample?.params.find((p) => p.name === xDim.param)
  const sampleIds = new Set(it.series.map((s) => s.sample ?? iter))
  // what the compared samples share goes in the default title ("PBMC14 · CD25+ CD127- · …"), so
  // overlays of different donors never read alike
  const shared =
    sampleIds.size > 1
      ? sharedNamePrefix(
          [...sampleIds]
            .filter((sid) => env.doc.samples[sid])
            .map((sid) => layoutShortSampleName(env.doc, layout, sid)),
        ).replace(/[_\-. ]+$/, '')
      : ''
  return `${shared ? `${shared} · ` : ''}${overlayPopulation(env, it, iter)}${p0 ? paramLabel(p0) : it.x_dim.param}`
}

/** A plot's title as drawn ('' when titles are off), its count given (or a stand-in for its width). */
function plotTitle(
  env: RenderEnv,
  layout: LayoutSheet,
  it: LayoutPlotItem,
  iter: string,
  count = 'n=000,000',
): string {
  if (plotStyle(layout.style, it).showTitle === false) return ''
  const sampleId = it.sample ?? iter
  const name = popName(env, sampleId, it.population)
  if (it.title !== null)
    return expandTokens(env, layout, sampleId, it.title.replaceAll('{population}', name))
  return `${pageMixesSamples(layout, iter) ? `${layoutShortSampleName(env.doc, layout, sampleId)} · ` : ''}${name} · ${count}`
}

/**
 * How the titles of `it`'s grid are set (the plots and overlays of the page drawn at its size, with
 * its font): on two lines when any of them needs that, at the smallest size any of them needs, so
 * titles side by side read alike and the plots line up. A plot alone takes its own title's fit
 * (`own`, the title as drawn, when known).
 */
export function gridTitle(
  env: RenderEnv,
  layout: LayoutSheet,
  it: LayoutItem,
  iter: string,
  own?: string,
): TitleFit | undefined {
  if (it.kind !== 'plot' && it.kind !== 'overlay') return undefined
  const font = plotStyle(layout.style, it).axisFont
  const grid = layout.items.filter(
    (o): o is LayoutPlotItem | LayoutOverlayItem =>
      (o.kind === 'plot' || o.kind === 'overlay') &&
      Math.abs(o.w - it.w) < 1 &&
      Math.abs(o.h - it.h) < 1 &&
      (o.rotation ?? 0) === (it.rotation ?? 0) &&
      plotStyle(layout.style, o).axisFont === font,
  )
  const titles = grid.flatMap((o) => {
    const t =
      grid.length === 1 && own !== undefined
        ? own
        : o.kind === 'plot'
          ? plotTitle(env, layout, o, iter)
          : overlayTitle(env, layout, o, iter)
    if (!t) return []
    const box = plotBoxOf(o.w, o.h, plotStyle(layout.style, o), true)
    return [{ t, maxW: o.w - box.x - 2, y: o.y }]
  })
  if (titles.length === 0) return undefined
  // two lines for a row whose titles need them (the plots in a row stay level); one size for the
  // whole grid
  const rowLines = (y: number): 1 | 2 =>
    titles.some((o) => Math.abs(o.y - y) < 1 && titleFit(o.t, font, o.maxW).lines === 2) ? 2 : 1
  const size = Math.min(...titles.map((o) => titleSizeAt(o.t, font, o.maxW, rowLines(o.y))))
  return { size, lines: rowLines(it.y) }
}

async function renderOverlay(
  env: RenderEnv,
  layout: LayoutSheet,
  it: LayoutOverlayItem,
  iter: string,
  note?: string,
): Promise<string> {
  const style = plotStyle(layout.style, it)
  const first = sampleCtx(env, it.series[0]?.sample ?? iter)
  const firstSample = env.doc.samples[it.series[0]?.sample ?? iter]
  if (!first || !firstSample) return placeholderSvg(it.w, it.h, 'Sample not loaded', style)
  const xDim = stainDim(env.doc, firstSample, it.x_dim) ?? it.x_dim
  const range = firstSample.params.find((p) => p.name === xDim.param)?.range ?? 262144
  const xInfo: AxisInfoLite = await limitedAxis(
    env,
    xDim,
    range,
    it.xRange ?? fittedRange(firstSample, xDim),
    it.xLim,
  )
  const p0 = firstSample.params.find((p) => p.name === xDim.param)
  const sampleIds = new Set(it.series.map((s) => s.sample ?? iter))
  // legend names: the part that sets the compared samples apart, not the prefix they all share
  const shownNames = new Map(
    [...sampleIds]
      .filter((sid) => env.doc.samples[sid])
      .map((sid) => [sid, layoutSampleName(env.doc, layout, sid)]),
  )
  const legendPrefix = sharedNamePrefix([...shownNames.values()])
  // what the compared samples share goes in the default title ("PBMC14 · CD25+ CD127- · …"), so
  // overlays of different donors never read alike
  const titleText = overlayTitle(env, layout, it, iter)
  const fit = gridTitle(env, layout, it, iter, titleText)
  const box = plotBoxOf(it.w, it.h, style, titleText !== '', fit?.lines)
  const bins = clamp(Math.round(box.w * env.scale * 0.6), 64, 512)
  const [lo, hi] = await loadClamp(env, xDim)
  const edge = edgeClampOf(lo, hi, xInfo.range, bins)
  const series: OverlaySeriesSpec[] = []
  for (const s of it.series) {
    const sid = s.sample ?? iter
    const c = sampleCtx(env, sid)
    if (!c) continue
    const h = await loadHist1d(
      env,
      c,
      stainDim(env.doc, env.doc.samples[sid], it.x_dim) ?? it.x_dim,
      xInfo.range,
      bins,
      chainGates(c.gates, s.population),
      s.population,
    )
    const { counts, total } = await loadCounts(env, c)
    const n = s.population ? (counts[s.population] ?? 0) : total
    // each series says how many events it is: curves are drawn to their own maximum
    const label = `${
      s.label ??
      (sampleIds.size > 1
        ? shownNames.has(sid)
          ? trimSampleName(shownNames.get(sid) as string, { remove: '', prefix: legendPrefix })
          : sid
        : popName(env, sid, s.population))
    } (n=${fmtCount(n)})`
    series.push({ color: s.color, label, bins: h.data, clamp: edge })
  }
  return overlayTileSvg({
    w: it.w,
    h: it.h,
    style,
    title: titleText || null,
    titleSize: fit?.size,
    titleLines: fit?.lines,
    x: { ...xInfo, label: p0 ? paramLabel(p0) : it.x_dim.param },
    series,
    legend: it.legend ?? 'inside',
    histNorm: it.histNorm ?? 'max',
    ...(note ? { note } : {}),
  })
}

async function renderTable(
  env: RenderEnv,
  layout: LayoutSheet,
  it: LayoutTableItem,
  iter: string,
  byStain: Record<string, string> = {},
): Promise<string> {
  const style = layout.style
  const sampleId = it.sample ?? iter
  const c = sampleCtx(env, sampleId)
  const sample = env.doc.samples[sampleId]
  if (!c || !sample) return placeholderSvg(it.w, it.h, 'Sample not loaded', style)
  const { counts, total } = await loadCounts(env, c)
  const gateById = new Map(c.gates.map((g) => [g.id, g]))
  const tailored = style.markTailored === false ? {} : tailoredOf(env, sampleId)
  let marked = false
  const needStats = it.stats.filter(
    (s) => !['count', 'percent_parent', 'percent_total'].includes(s),
  )
  const fluor =
    sample.params.find((p) => p.kind === 'fluor' || p.kind === 'mass') ?? sample.params[0]
  const paramName = it.param ?? fluor?.name ?? ''
  let stats: Awaited<ReturnType<typeof loadStats>> = {}
  const absent = (p: string | null) => !!p?.startsWith(MISSING_POP)
  const lack = lackingOf(env, sampleId, sample)
  if (needStats.length > 0 && paramName) {
    stats = await loadStats(
      env,
      c,
      it.populations.filter((p) => !absent(p) && !(p && lack.has(p))),
      { param: paramName, transform: { type: 'linear' } },
      needStats,
    )
  }
  const rows = it.populations.map((pop) => {
    // A population the sample's group lacks: the reason, no numbers.
    if (absent(pop))
      return { name: (pop as string).slice(MISSING_POP.length), cells: it.stats.map(() => '—') }
    const id = pop
    // a population needing a parameter this sample lacks has no numbers ("—"), never 0
    if (id && lack.has(id))
      return { name: popName(env, sampleId, pop), cells: it.stats.map(() => '—') }
    const n = id ? (counts[id] ?? 0) : total
    const parent = id ? (gateById.get(id)?.parent ?? null) : null
    const parentN = parent ? (counts[parent] ?? 0) : total
    // Same number formatting as the Tables grid and its exports.
    const pct = (a: number, b: number, s: LayoutStat) => {
      const t = formatStat(b > 0 ? (a / b) * 100 : null, s, it.decimals)
      return t === '' ? '—' : `${t}%`
    }
    const cells = it.stats.map((s: LayoutStat) => {
      if (s === 'count') return fmtCount(n)
      if (s === 'percent_parent') return pct(n, id ? parentN : n, s)
      if (s === 'percent_total') return pct(n, total, s)
      const t = formatStat(stats[id ?? '__all__']?.params[paramName]?.[s] ?? null, s, it.decimals)
      return t === '' ? '—' : t
    })
    let mine = false
    for (let g = id, k = 0; g && k < 64; g = gateById.get(g)?.parent ?? null, k++)
      if (tailored[g]) mine = true
    if (mine) marked = true
    return { name: `${popName(env, sampleId, pop)}${mine ? TAILORED_MARK : ''}`, cells }
  })
  // a channel read by stain is named "CD3 = PE-Cy7-A" when that fits the column, else by its stain
  const colW = it.stats.length > 0 ? (it.w * 0.62) / it.stats.length : 0
  const columns = it.stats.map((s) => {
    const base = STAT_LABELS[s] ?? s
    if (['count', 'percent_parent', 'percent_total'].includes(s)) return base
    const full = `${base} ${stainLabel(byStain, paramName) ?? paramName}`
    const from = Object.keys(byStain).find((k) => byStain[k] === paramName)
    return from && full.length * it.fontSize * 0.5 > colW - 6 ? `${base} ${from}` : full
  })
  return flagTailored(
    tableSvg({ w: it.w, h: it.h, style, fontSize: it.fontSize, columns, rows }),
    marked,
  )
}

async function renderLabel(
  env: RenderEnv,
  layout: LayoutSheet,
  it: LayoutLabelItem,
  iter: string,
): Promise<string> {
  const sampleId = it.sample ?? iter
  const c = sampleCtx(env, sampleId)
  if (!c) return placeholderSvg(it.w, it.h, 'Sample not loaded', layout.style)
  const { counts, total } = await loadCounts(env, c)
  const n = it.population ? (counts[it.population] ?? 0) : total
  const parent = it.population ? c.gates.find((g) => g.id === it.population)?.parent : null
  const parentN = parent ? (counts[parent] ?? 0) : total
  const s = env.doc.samples[sampleId]
  const g = s && env.doc.groups[s.groupId]
  const path = it.population && g ? populationPath(g.gates, it.population) : 'All events'
  return labelSvg({
    w: it.w,
    h: it.h,
    style: layout.style,
    fontSize: it.fontSize,
    name: popName(env, sampleId, it.population),
    detail: `${path}  ·  ${fmtCount(n)} events  ·  ${it.population ? fmtPct(n, parentN) : '100%'} of parent`,
  })
}

const CHART_TITLE_PT = 16

/**
 * A saved chart, drawn once per page (it spans samples). A deleted chart leaves a note on screen
 * and is skipped in files, with the reason recorded for the export summary.
 */
async function renderChart(
  env: RenderEnv,
  layout: LayoutSheet,
  it: LayoutChartItem,
): Promise<string> {
  const style = layout.style
  const chart = env.doc.charts?.[it.chartId]
  if (!chart) {
    const msg = missingChartText(env.doc, it.chartId)
    return env.scale > 2
      ? `<g ${MISSING_ATTR}="${msg}" ${EMPTY_ATTR}></g>`
      : missingSvg(it.w, it.h, [msg], style)
  }
  const data = await loadChartData(env, chart)
  if (!data) return missingSvg(it.w, it.h, [missingChartText(env.doc, it.chartId)], style)
  const showTitle = it.showTitle !== false
  const titleH = showTitle ? CHART_TITLE_PT : 0
  const svg = renderChartSvg(
    chart,
    data,
    { width: it.w, height: Math.max(20, it.h - titleH) },
    // the item sets the box; the chart keeps its own font sizes (base size in pt)
    { fontFamily: style.fontFamily, ink: INK, paper: null },
  )
  // nested as a group (not an inner <svg>) so PDF and PNG conversion treat it like any item
  const inner = svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '')
  const head = showTitle
    ? `<text x="${n2(it.w / 2)}" y="${n2(CHART_TITLE_PT - 4)}" font-size="${n2(Number(style.axisFont) + 1)}" font-weight="bold" text-anchor="middle" fill="${INK}">${esc(chart.name)}</text>`
    : ''
  return `<g font-family="${esc(style.fontFamily)}">${head}<g transform="translate(0 ${titleH})">${inner}</g></g>`
}

/** Set on an item drawn as a note only (nothing of its data could be drawn). */
const EMPTY_ATTR = 'data-fs-empty="1"'

/** A placeholder naming what the drawn sample's group lacks, marked for the export summary. */
function missingSvg(w: number, h: number, msgs: string[], style: LayoutStyle): string {
  const msg = msgs[0] ?? ''
  const cut = msg.indexOf(' in group ')
  const lines = cut > 0 ? [msg.slice(0, cut), msg.slice(cut + 1)] : [msg]
  const fs = 8
  const body = lines
    .map(
      (l, i) =>
        `<text x="${n2(w / 2)}" y="${n2(h / 2 + (i - (lines.length - 1) / 2) * fs * 1.3)}" font-size="${fs}" text-anchor="middle" fill="#666">${esc(l)}</text>`,
    )
    .join('')
  return `<g ${MISSING_ATTR}="${esc(msgs.join('; '))}" ${EMPTY_ATTR} font-family="${esc(style.fontFamily)}"><rect x="0.5" y="0.5" width="${n2(w - 1)}" height="${n2(h - 1)}" fill="none" stroke="#999" stroke-dasharray="3 2"/>${body}</g>`
}

/**
 * The note under an overlay that draws fewer series than it has: "Left out: <samples> (no <param>)"
 * (a sample without the parameter or without the population).
 */
function leftOutNote(
  env: RenderEnv,
  layout: LayoutSheet,
  raw: LayoutItem,
  drawn: LayoutOverlayItem,
  iter: string,
): string {
  if (raw.kind !== 'overlay') return ''
  const kept = new Set(drawn.series.map((s) => s.sample ?? iter))
  const gone = [...new Set(raw.series.map((s) => s.sample ?? iter))].filter((sid) => !kept.has(sid))
  if (gone.length === 0)
    return drawn.series.length < raw.series.length ? 'Some series left out' : ''
  const names = gone.map((sid) =>
    env.doc.samples[sid] ? layoutSampleName(env.doc, layout, sid) : sid,
  )
  const noParam = gone.every((sid) => {
    const s = env.doc.samples[sid]
    return s && !stainDim(env.doc, s, raw.x_dim)
  })
  return `Left out: ${names.join(', ')}${noParam ? ` (no ${raw.x_dim.param})` : ''}`
}

/** Mark a drawn fragment that leaves out populations the sample's group lacks. */
const markMissing = (svg: string, msgs: string[]) =>
  msgs.length ? `<g ${MISSING_ATTR}="${esc(msgs.join('; '))}">${svg}</g>` : svg

/** "CD3 = PE-Cy7-A" for a channel read by its stain name (see `stainMaps`), else undefined. */
function stainLabel(byStain: Record<string, string>, channel: string): string | undefined {
  const from = Object.keys(byStain).find((k) => byStain[k] === channel)
  return from === undefined ? undefined : `${from} = ${channel}`
}

async function renderItemRaw(
  env0: RenderEnv,
  layout: LayoutSheet,
  raw: LayoutItem,
  iter: string,
): Promise<string> {
  // A sample without a parameter's name reads the one channel stained with it, for the item's axes
  // and for its group's gates, as an overlay does; plots and tables say which channel that is.
  const own = itemParams(raw)
  const st = ['plot', 'label', 'table', 'overlay'].includes(raw.kind)
    ? stainMaps(
        env0.doc,
        raw.kind === 'overlay'
          ? raw.series.map((s) => s.sample ?? iter)
          : [('sample' in raw && raw.sample) || iter],
        own,
      )
    : null
  const env = st && st.doc !== env0.doc ? { ...env0, doc: st.doc } : env0
  const byStain = Object.fromEntries(
    Object.entries(st?.matched ?? {}).filter(([p]) => own.includes(p)),
  )
  // Population ids are the layout's home group's; other groups' samples resolve them by path.
  const resolved = resolveItem(env.doc, layout, raw, iter)
  const onChannels = mapItemParams(env.doc, resolved.item, iter)
  const it = onChannels.item
  const missing = [...resolved.missing, ...onChannels.missing]
  const style = layout.style
  if (missing.length > 0) {
    if (it.kind === 'plot' || it.kind === 'label') return missingSvg(it.w, it.h, missing, style)
    if (it.kind === 'overlay' && it.series.length === 0)
      return missingSvg(it.w, it.h, missing, style)
    if (it.kind === 'overlay')
      return markMissing(
        await renderOverlay(env, layout, it, iter, leftOutNote(env, layout, raw, it, iter)),
        missing,
      )
    // a table whose statistic parameter the sample cannot read has nothing to show
    if (it.kind === 'table' && onChannels.missing.length > 0)
      return missingSvg(it.w, it.h, missing, style)
    if (it.kind === 'table')
      return markMissing(await renderTable(env, layout, it, iter, byStain), missing)
  }
  switch (it.kind) {
    case 'plot':
      return await renderPlot(env, layout, it, iter, byStain)
    case 'overlay':
      return await renderOverlay(env, layout, it, iter)
    case 'table':
      return await renderTable(env, layout, it, iter, byStain)
    case 'label':
      return await renderLabel(env, layout, it, iter)
    case 'chart':
      return await renderChart(env, layout, it)
    case 'line':
      return lineSvg(it)
    case 'text': {
      const t: LayoutTextItem = it
      return textSvg({
        w: t.w,
        h: t.h,
        style: layout.style,
        fontSize: t.fontSize,
        bold: t.bold,
        color: t.color,
        align: t.align,
        text: expandTokens(
          env,
          layout,
          iter,
          pageSampleText(env, layout, iter, t.text),
          t.text.includes('{population}') ? textPopulation(env, layout, t, iter) : undefined,
        ),
      })
    }
  }
}

/** SVG fragment of one item in its own coordinates (origin top-left). Never throws: errors become a note in the box. */
export async function renderItem(
  env: RenderEnv,
  layout: LayoutSheet,
  it: LayoutItem,
  iter: string,
): Promise<string> {
  const key = env.scale <= 2 ? itemRenderKey(env, layout, it, iter) : null
  const hit = key ? cachedFragment(key) : undefined
  if (hit !== undefined) return hit
  try {
    const svg = await renderItemRaw(env, layout, it, iter)
    // Raw raster layers (`fsraw:`) belong to one PDF export and are freed after it.
    if (key && !svg.includes('fsraw:')) rememberFragment(key, svg)
    return svg
  } catch (e) {
    return placeholderSvg(
      it.w,
      it.h,
      e instanceof Error ? e.message.slice(0, 60) : 'Render error',
      layout.style,
    )
  }
}

/** Identity of a rendered fragment: anything that changes the drawing (not the item's id or position). */
export function itemRenderKey(
  env: RenderEnv,
  layout: LayoutSheet,
  it: LayoutItem,
  iter: string,
): string {
  const { x: _x, y: _y, id: _id, rotation: _rot, ...rest } = it
  const sampleIds = new Set<string>([iter])
  if ('sample' in it && it.sample) sampleIds.add(it.sample)
  if (it.kind === 'overlay') for (const s of it.series) if (s.sample) sampleIds.add(s.sample)
  // {sample} in a text on a comparison page names the samples the page shows
  if (it.kind === 'text' && it.text.includes('{sample}'))
    for (const sid of fixedPageSamples(env.doc.samples, layout)) sampleIds.add(sid)
  if (it.kind === 'chart')
    return JSON.stringify([rest, chartDeps(env, env.doc, it.chartId), layout.style, env.scale])
  const parts = [...sampleIds].map((sid) => {
    const s = env.doc.samples[sid]
    const g = s && env.doc.groups[s.groupId]
    return [
      sid,
      // the name as drawn: a shortened name also depends on the layout's other samples
      s && layoutSampleName(env.doc, layout, sid),
      s && layoutShortSampleName(env.doc, layout, sid),
      env.engineIdOf(sid),
      env.compVersionOf(sid),
      g?.gates,
      g?.tailored[sid],
      g?.gateOrder,
      s?.transforms,
      s?.params,
      s?.paramMap,
    ]
  })
  // Plots fit their axes over the loaded samples of the drawn sample's group.
  const gid = env.doc.samples[iter]?.groupId
  const loaded = env.doc.sampleOrder
    .filter((sid) => env.doc.samples[sid]?.groupId === gid)
    .map((sid) => [env.engineIdOf(sid), env.compVersionOf(sid)])
  // `{population}` in a text follows the nearest plot
  const near =
    it.kind === 'text' && it.text.includes('{population}')
      ? populationItemFor(layout.items, it)
      : null
  return JSON.stringify([
    rest,
    near,
    // titles side by side share a size, which their neighbours' titles set
    gridTitle(env, layout, it, iter),
    it.kind === 'plot' &&
      pageMixesSamples(layout, iter) &&
      layoutShortSampleName(env.doc, layout, it.sample ?? iter),
    loaded,
    layout.style,
    layout.name,
    parts,
    env.scale,
    env.doc.groups[layout.groupId]?.name,
    env.doc.groups[layout.groupId]?.gates,
    env.doc.transformDefaults,
  ])
}

export interface RenderedPage {
  svg: string
  width: number
  height: number
  /** Populations the drawn sample's group lacks (items drawn as a note instead). */
  missing?: string[]
  /** Every plot, table and chart of the page is a note: nothing of the sample could be drawn. */
  empty?: boolean
}

/** ` rotate(...)` for a turned item (about the centre of its box), or nothing. */
export function rotateAttr(it: Pick<LayoutItem, 'rotation' | 'w' | 'h'>): string {
  const r = it.rotation ?? 0
  return r % 360 === 0 ? '' : ` rotate(${n2(r)} ${n2(it.w / 2)} ${n2(it.h / 2)})`
}

/** A line or arrow along the middle of its box (see `LayoutLineItem`). */
function lineSvg(it: LayoutLineItem): string {
  const sw = Math.max(0.25, it.strokeWidth)
  const head = Math.max(5, sw * 4.5)
  const half = head * 0.38
  const y = it.h / 2
  const atStart = it.head === 'start' || it.head === 'both'
  const atEnd = it.head === 'end' || it.head === 'both'
  const x0 = atStart ? head * 0.8 : 0
  const x1 = it.w - (atEnd ? head * 0.8 : 0)
  const color = esc(it.color)
  const dash = it.dashed ? ` stroke-dasharray="${n2(sw * 3)} ${n2(sw * 2)}"` : ''
  const tri = (tip: number, base: number) =>
    `<polygon points="${n2(tip)},${n2(y)} ${n2(base)},${n2(y - half)} ${n2(base)},${n2(y + half)}" fill="${color}"/>`
  return `<g><line x1="${n2(x0)}" y1="${n2(y)}" x2="${n2(Math.max(x0, x1))}" y2="${n2(y)}" stroke="${color}" stroke-width="${n2(sw)}"${dash}/>${atEnd ? tri(it.w, it.w - head) : ''}${atStart ? tri(0, head) : ''}</g>`
}

export function pageSvgFromFragments(layout: LayoutSheet, fragments: string[]): RenderedPage {
  const { width, height } = pageDims(layout.page)
  const body = layout.items
    .map(
      (it, i) =>
        `<g transform="translate(${n2(it.x)} ${n2(it.y)})${rotateAttr(it)}">${fragments[i] ?? ''}</g>`,
    )
    .join('')
  // One footnote when any item shows a tailored mark.
  const note = fragments.some((f) => f.includes(TAILORED_ATTR))
    ? `<text x="12" y="${n2(height - 8)}" font-size="6.5" fill="#666666">${esc(TAILORED_NOTE)}</text>`
    : ''
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${n2(width)}" height="${n2(height)}" viewBox="0 0 ${n2(width)} ${n2(height)}" font-family="${esc(layout.style.fontFamily)}"><rect width="${n2(width)}" height="${n2(height)}" fill="#ffffff"/>${body}${note}</svg>`
  const missing = [...new Set(fragments.flatMap(missingIn))]
  const data = layout.items.flatMap((it, i) =>
    it.kind === 'text' || it.kind === 'line' ? [] : [fragments[i] ?? ''],
  )
  const empty = data.length > 0 && data.every((f) => f.includes(EMPTY_ATTR))
  if (!missing.length) return { svg, width, height }
  return empty ? { svg, width, height, missing, empty } : { svg, width, height, missing }
}

/**
 * The page SVG with rasters that appear more than once (same image, same size) stored once in
 * `<defs>` and drawn with `<use>`, so repeated plots do not repeat their PNG data.
 */
export function dedupeImages(svg: string): string {
  const re =
    /<image x="([^"]*)" y="([^"]*)" width="([^"]*)" height="([^"]*)" preserveAspectRatio="none" xlink:href="([^"]*)"\/>/g
  const seen = new Map<string, number>()
  for (const m of svg.matchAll(re)) {
    const k = `${m[3]}|${m[4]}|${m[5]}`
    seen.set(k, (seen.get(k) ?? 0) + 1)
  }
  const ids = new Map<string, string>()
  const defs: string[] = []
  for (const [k, n] of seen) {
    if (n < 2) continue
    const [w, h, href] = k.split('|') as [string, string, string]
    const id = `fs-img-${ids.size + 1}`
    ids.set(k, id)
    defs.push(
      `<image id="${id}" width="${w}" height="${h}" preserveAspectRatio="none" xlink:href="${href}"/>`,
    )
  }
  if (defs.length === 0) return svg
  const body = svg.replace(re, (all, x: string, y: string, w: string, h: string, href: string) => {
    const id = ids.get(`${w}|${h}|${href}`)
    return id ? `<use x="${x}" y="${y}" xlink:href="#${id}"/>` : all
  })
  const open = /^<svg[^>]*>/.exec(body)
  return open ? `${open[0]}<defs>${defs.join('')}</defs>${body.slice(open[0].length)}` : svg
}

/**
 * Render a whole page for one sample (a page pinned to its own sample is drawn for that sample).
 * Items are rendered one after another (the engine is single-threaded).
 */
export async function renderPage(
  env: RenderEnv,
  layout: LayoutSheet,
  sampleId: string,
): Promise<RenderedPage> {
  const sid = sheetSample(env.doc.samples, layout, sampleId)
  const fragments: string[] = []
  for (const it of layout.items) {
    fragments.push(await renderItem(env, layout, it, sid))
    // Let input and paint through between items.
    await new Promise((r) => setTimeout(r, 0))
  }
  return pageSvgFromFragments(layout, fragments)
}

export type { Gate }
