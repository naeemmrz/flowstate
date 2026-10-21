import { edgeClampOf } from '@flowstate/plot-engine'
import type { Gate } from '@flowstate/schemas'
import {
  DEFAULT_LAYOUT_STYLE,
  type LayoutItem,
  type LayoutLabelItem,
  type LayoutOverlayItem,
  type LayoutPlotItem,
  type LayoutSheet,
  type LayoutStat,
  type LayoutTableItem,
  type LayoutTextItem,
  pageDims,
  populationPath,
  sheetSample,
} from '@flowstate/state'
import { chainGates, fmtCount, fmtNum, fmtPct, gatesOnPlot, paramLabel } from '../views/gating/lib'
import { colorMapLut, dotColor } from './colormaps'
import {
  type AxisInfoLite,
  cachedFragment,
  loadAxis,
  loadClamp,
  loadCounts,
  loadHist1d,
  loadHist2d,
  loadPoints,
  loadStats,
  type RenderEnv,
  rememberFragment,
  sampleCtx,
} from './data'
import { esc, n2 } from './svgText'
import {
  labelSvg,
  type OverlaySeriesSpec,
  overlayTileSvg,
  placeholderSvg,
  plotBoxOf,
  plotTileSvg,
  tableSvg,
  textSvg,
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

export function expandTokens(
  env: RenderEnv,
  layout: LayoutSheet,
  sampleId: string,
  s: string,
): string {
  const sample = env.doc.samples[sampleId]
  const group = env.doc.groups[layout.groupId]
  return s
    .replaceAll('{sample}', sample?.name ?? '')
    .replaceAll('{group}', group?.name ?? '')
    .replaceAll('{layout}', layout.name)
    .replaceAll('{date}', new Date().toISOString().slice(0, 10))
}

async function renderPlot(
  env: RenderEnv,
  layout: LayoutSheet,
  it: LayoutPlotItem,
  iter: string,
): Promise<string> {
  const style = layout.style
  const sampleId = it.sample ?? iter
  const c = sampleCtx(env, sampleId)
  const sample = env.doc.samples[sampleId]
  if (!c || !sample) return placeholderSvg(it.w, it.h, 'Sample not loaded', style)
  if (it.population !== null && !c.gates.some((g) => g.id === it.population)) {
    return placeholderSvg(it.w, it.h, 'Population not found', style)
  }
  const isHist = it.plotKind === 'histogram' || it.y_dim === null
  const name = popName(env, sampleId, it.population)
  const { counts, total } = await loadCounts(env, c)
  const popCount = it.population ? (counts[it.population] ?? 0) : total
  const titleText =
    it.title === null
      ? `${name} · n=${fmtCount(popCount)}`
      : expandTokens(env, layout, sampleId, it.title)
  const box = plotBoxOf(it.w, it.h, style, titleText !== '')
  const rangeOf = (param: string) => sample.params.find((p) => p.name === param)?.range ?? 262144
  const labelOf = (param: string) => {
    const p = sample.params.find((q) => q.name === param)
    return p ? paramLabel(p) : param
  }
  const xInfo = await loadAxis(env, it.x_dim, rangeOf(it.x_dim.param), it.xRange)
  const chain = chainGates(c.gates, it.population)
  const xAxis = { ...xInfo, label: labelOf(it.x_dim.param) }
  const sc = env.scale
  const outW = Math.round(box.w * sc)
  const outH = Math.round(box.h * sc)
  const yDim = it.y_dim
  const dotSize = Math.max(MIN_DOT, it.dotSize ?? style.dotSize)

  if (isHist || !yDim) {
    const bins = clamp(Math.round(box.w * sc * 0.6), 64, 512)
    const h = await loadHist1d(env, c, it.x_dim, xInfo.range, bins, chain, it.population)
    const [lo, hi] = await loadClamp(env, it.x_dim)
    return plotTileSvg({
      w: it.w,
      h: it.h,
      style,
      title: titleText || null,
      kind: 'histogram',
      x: xAxis,
      y: { range: [0, 1], ticks: [], label: '' },
      imageHref: null,
      grid: null,
      hist: h.data,
      histClamp: edgeClampOf(lo, hi, xInfo.range, h.data.length),
      gates: [],
    })
  }

  const yInfo = await loadAxis(env, yDim, rangeOf(yDim.param), it.yRange)
  const yAxis = { ...yInfo, label: labelOf(yDim.param) }
  const view = { x: it.x_dim, y: yDim, kind: it.plotKind, xRange: null, yRange: null }
  const overlays = gatesOnPlot(c.gates, it.population, view).map((g) => ({
    id: g.id,
    name: g.name,
    shape: g.shape,
    text: `${g.name}  ${fmtPct(counts[g.id], popCount)}`,
  }))
  let imageHref: string | null = null
  let grid: { counts: ArrayLike<number>; nx: number; ny: number; max: number } | null = null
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
      points: pts.data,
      xr: xInfo.range,
      yr: yInfo.range,
      outW,
      outH,
      size: dotSize * sc,
      shape: it.pointShape ?? style.pointShape ?? 'circle',
      color: dotColor(style.colorMap),
    })
  } else {
    const nb = clamp(Math.round(Math.min(box.w, box.h) * sc * 0.5), 64, 256)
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
    if (it.plotKind === 'contour') {
      grid = { counts: h.data, nx: h.nx, ny: h.ny, max: h.max }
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
        points: pts.data,
        xr: xInfo.range,
        yr: yInfo.range,
        size: dotSize * sc,
        counts: h.data,
        nx: h.nx,
        ny: h.ny,
        max: h.max,
        lut: colorMapLut(style.colorMap),
        outW,
        outH,
        shape: it.pointShape ?? style.pointShape ?? 'circle',
        sizeMul: dotSize / DEFAULT_LAYOUT_STYLE.dotSize,
      })
    }
  }
  return plotTileSvg({
    w: it.w,
    h: it.h,
    style,
    title: titleText || null,
    kind: it.plotKind,
    x: xAxis,
    y: yAxis,
    imageHref,
    grid,
    hist: null,
    gates: overlays,
  })
}

async function renderOverlay(
  env: RenderEnv,
  layout: LayoutSheet,
  it: LayoutOverlayItem,
  iter: string,
): Promise<string> {
  const style = layout.style
  const first = sampleCtx(env, it.series[0]?.sample ?? iter)
  const firstSample = env.doc.samples[it.series[0]?.sample ?? iter]
  if (!first || !firstSample) return placeholderSvg(it.w, it.h, 'Sample not loaded', style)
  const range = firstSample.params.find((p) => p.name === it.x_dim.param)?.range ?? 262144
  const xInfo: AxisInfoLite = await loadAxis(env, it.x_dim, range, it.xRange)
  const p0 = firstSample.params.find((p) => p.name === it.x_dim.param)
  const titleText =
    it.title === null
      ? p0
        ? paramLabel(p0)
        : it.x_dim.param
      : expandTokens(env, layout, iter, it.title)
  const box = plotBoxOf(it.w, it.h, style, titleText !== '')
  const bins = clamp(Math.round(box.w * env.scale * 0.6), 64, 512)
  const sampleIds = new Set(it.series.map((s) => s.sample ?? iter))
  const [lo, hi] = await loadClamp(env, it.x_dim)
  const edge = edgeClampOf(lo, hi, xInfo.range, bins)
  const series: OverlaySeriesSpec[] = []
  for (const s of it.series) {
    const sid = s.sample ?? iter
    const c = sampleCtx(env, sid)
    if (!c) continue
    const h = await loadHist1d(
      env,
      c,
      it.x_dim,
      xInfo.range,
      bins,
      chainGates(c.gates, s.population),
      s.population,
    )
    const label =
      s.label ??
      (sampleIds.size > 1 ? (env.doc.samples[sid]?.name ?? sid) : popName(env, sid, s.population))
    series.push({ color: s.color, label, bins: h.data, clamp: edge })
  }
  return overlayTileSvg({
    w: it.w,
    h: it.h,
    style,
    title: titleText || null,
    x: { ...xInfo, label: p0 ? paramLabel(p0) : it.x_dim.param },
    series,
    legend: it.legend ?? 'inside',
  })
}

async function renderTable(
  env: RenderEnv,
  layout: LayoutSheet,
  it: LayoutTableItem,
  iter: string,
): Promise<string> {
  const style = layout.style
  const sampleId = it.sample ?? iter
  const c = sampleCtx(env, sampleId)
  const sample = env.doc.samples[sampleId]
  if (!c || !sample) return placeholderSvg(it.w, it.h, 'Sample not loaded', style)
  const { counts, total } = await loadCounts(env, c)
  const gateById = new Map(c.gates.map((g) => [g.id, g]))
  const needStats = it.stats.filter(
    (s) => !['count', 'percent_parent', 'percent_total'].includes(s),
  )
  const fluor =
    sample.params.find((p) => p.kind === 'fluor' || p.kind === 'mass') ?? sample.params[0]
  const paramName = it.param ?? fluor?.name ?? ''
  let stats: Awaited<ReturnType<typeof loadStats>> = {}
  if (needStats.length > 0 && paramName) {
    stats = await loadStats(
      env,
      c,
      it.populations,
      { param: paramName, transform: { type: 'linear' } },
      needStats,
    )
  }
  const rows = it.populations.map((pop) => {
    const id = pop
    const n = id ? (counts[id] ?? 0) : total
    const parent = id ? (gateById.get(id)?.parent ?? null) : null
    const parentN = parent ? (counts[parent] ?? 0) : total
    const cells = it.stats.map((s: LayoutStat) => {
      if (s === 'count') return fmtCount(n)
      if (s === 'percent_parent') return id ? fmtPct(n, parentN) : '100%'
      if (s === 'percent_total') return fmtPct(n, total)
      return fmtNum(stats[id ?? '__all__']?.params[paramName]?.[s] ?? null)
    })
    return { name: popName(env, sampleId, pop), cells }
  })
  const columns = it.stats.map((s) => {
    const base = STAT_LABELS[s] ?? s
    return ['count', 'percent_parent', 'percent_total'].includes(s) ? base : `${base} ${paramName}`
  })
  return tableSvg({ w: it.w, h: it.h, style, fontSize: it.fontSize, columns, rows })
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

async function renderItemRaw(
  env: RenderEnv,
  layout: LayoutSheet,
  it: LayoutItem,
  iter: string,
): Promise<string> {
  switch (it.kind) {
    case 'plot':
      return await renderPlot(env, layout, it, iter)
    case 'overlay':
      return await renderOverlay(env, layout, it, iter)
    case 'table':
      return await renderTable(env, layout, it, iter)
    case 'label':
      return await renderLabel(env, layout, it, iter)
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
        text: expandTokens(env, layout, iter, t.text),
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
    if (key) rememberFragment(key, svg)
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
  const { x: _x, y: _y, id: _id, ...rest } = it
  const sampleIds = new Set<string>([iter])
  if ('sample' in it && it.sample) sampleIds.add(it.sample)
  if (it.kind === 'overlay') for (const s of it.series) if (s.sample) sampleIds.add(s.sample)
  const parts = [...sampleIds].map((sid) => {
    const s = env.doc.samples[sid]
    const g = s && env.doc.groups[s.groupId]
    return [
      sid,
      s?.name,
      env.engineIdOf(sid),
      env.compVersionOf(sid),
      g?.gates,
      g?.tailored[sid],
      g?.gateOrder,
      s?.transforms,
      s?.params,
    ]
  })
  return JSON.stringify([
    rest,
    layout.style,
    layout.name,
    parts,
    env.scale,
    env.doc.groups[layout.groupId]?.name,
    env.doc.transformDefaults,
  ])
}

export interface RenderedPage {
  svg: string
  width: number
  height: number
}

export function pageSvgFromFragments(layout: LayoutSheet, fragments: string[]): RenderedPage {
  const { width, height } = pageDims(layout.page)
  const body = layout.items
    .map((it, i) => `<g transform="translate(${n2(it.x)} ${n2(it.y)})">${fragments[i] ?? ''}</g>`)
    .join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${n2(width)}" height="${n2(height)}" viewBox="0 0 ${n2(width)} ${n2(height)}" font-family="${esc(layout.style.fontFamily)}"><rect width="${n2(width)}" height="${n2(height)}" fill="#ffffff"/>${body}</svg>`
  return { svg, width, height }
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
