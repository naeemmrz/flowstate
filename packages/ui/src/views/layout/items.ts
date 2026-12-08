import type { Dim, ParamInfo } from '@flowstate/schemas'
import {
  type GateDoc,
  type GroupDoc,
  type LayoutChartItem,
  type LayoutDoc,
  type LayoutItem,
  type LayoutLabelItem,
  type LayoutLineItem,
  type LayoutOverlayItem,
  type LayoutPageDoc,
  type LayoutPlotItem,
  type LayoutSheet,
  type LayoutStat,
  type LayoutTableItem,
  type LayoutTextItem,
  newId,
  newLayout,
  type PlotView,
  pageDims,
  type SampleDoc,
  scopeGroups,
  scopeSamples,
  sheetSample,
  sourceOfChannel,
  transformFor,
  type WorkspaceDoc,
} from '@flowstate/state'
import { tableHeightFor, textHeight } from '../../export/tile'
import { isIdDim, resolveView } from '../gating/lib'
import { type Box, bounds, findFreeSlot, freeSlot, gridArrange, MIN_SIZE } from './geometry'
import { MAX_SERIES, OKABE, SERIES_COLORS } from './palette'

export const DEFAULT_TILE = { w: 220, h: 200 }

/**
 * Size of a plot added to a page: the first plot or overlay on a page is a figure in its own
 * right (about 40% of the page width, fitting the page below a heading); later ones are tiles.
 */
export function plotTileSize(
  page: { width: number; height: number },
  items: readonly LayoutItem[],
): { w: number; h: number } {
  if (items.some((i) => i.kind === 'plot' || i.kind === 'overlay')) return { ...DEFAULT_TILE }
  const w = Math.round(page.width * 0.4)
  return { w, h: Math.max(DEFAULT_TILE.h, Math.min(Math.round(w * 0.92), page.height - 120)) }
}

export function dimFor(doc: WorkspaceDoc, sampleId: string, p: ParamInfo | undefined): Dim {
  return {
    param: p?.name ?? '',
    transform: p ? transformFor(doc, sampleId, p.name) : { type: 'linear' },
  }
}

/**
 * A leaf population (no gates below it, no saved view) is shown on the axes it was gated on: there
 * is nothing below it to suggest other axes.
 */
function leafView(sample: SampleDoc, group: GroupDoc, population: string | null): PlotView | null {
  const gate = population ? group.gates[population] : undefined
  if (!gate || group.views[population as string] || gate.shape.kind === 'boolean') return null
  if (gate.dims.some((d) => isIdDim(sample, d))) return null
  if (Object.values(group.gates).some((g) => g.parent === population)) return null
  const [x, y] = gate.dims as [Dim | undefined, Dim | undefined]
  if (!x) return null
  return y
    ? { x, y, kind: 'density', xRange: null, yRange: null }
    : { x, y: null, kind: 'histogram', xRange: null, yRange: null }
}

/** A plot of a population, with the axes the Gating view shows for it. */
export function plotItemFor(
  doc: WorkspaceDoc,
  sample: SampleDoc,
  population: string | null,
  at: { x: number; y: number },
): LayoutPlotItem {
  const group = doc.groups[sample.groupId]
  const view =
    (group && leafView(sample, group, population)) ||
    resolveView(
      doc,
      sample,
      group ?? { id: '', name: '', gates: {}, gateOrder: [], views: {}, tailored: {} },
      population,
    )
  // items belong to the group: a mapped sample's channel goes back to the group's parameter name
  const own = (d: Dim): Dim => ({ ...d, param: sourceOfChannel(sample, d.param) ?? d.param })
  return {
    id: newId(),
    kind: 'plot',
    x: at.x,
    y: at.y,
    ...DEFAULT_TILE,
    sample: null,
    population,
    x_dim: own(view.x),
    y_dim: view.kind === 'histogram' || !view.y ? null : own(view.y),
    plotKind: view.kind,
    xRange: view.xRange,
    yRange: view.yRange,
    title: null,
  }
}

/**
 * One plot of `population` per sample, all on the axes the first sample shows it on, each bound to
 * its own sample; the default title names the sample on such a page. A sample of another panel reads the axes
 * through its channel map; one of another group finds the population by its path.
 */
export function plotItemsForSamples(
  doc: WorkspaceDoc,
  sampleIds: readonly string[],
  population: string | null,
): LayoutPlotItem[] {
  const first = sampleIds.map((id) => doc.samples[id]).find((s): s is SampleDoc => !!s)
  if (!first) return []
  const base = plotItemFor(doc, first, population, { x: 0, y: 0 })
  return sampleIds.flatMap((id) =>
    doc.samples[id]
      ? [
          {
            ...base,
            id: newId(),
            ...DEFAULT_TILE,
            sample: id,
            // the default title: on a page of several samples it names the sample by the part of
            // its name that sets it apart, then the population
            title: null,
          },
        ]
      : [],
  )
}

export function overlayItemFor(
  doc: WorkspaceDoc,
  sample: SampleDoc,
  population: string | null,
  at: { x: number; y: number },
): LayoutOverlayItem {
  const p = sample.params.find((q) => q.kind === 'fluor' || q.kind === 'mass') ?? sample.params[0]
  const children = Object.values(doc.groups[sample.groupId]?.gates ?? {}).filter(
    (g) => g.parent === population,
  )
  const pops: (string | null)[] = [population, ...children.slice(0, 2).map((g) => g.id)]
  return {
    id: newId(),
    kind: 'overlay',
    x: at.x,
    y: at.y,
    ...DEFAULT_TILE,
    x_dim: dimFor(doc, sample.id, p),
    xRange: null,
    title: null,
    series: pops.map((pop, i) => ({
      sample: null,
      population: pop,
      color: OKABE[i % OKABE.length] as string,
      label: null,
    })),
  }
}

/** One overlay of `population` with a series per sample (the first sample's axes), each in its own colour. */
export function overlayItemForSamples(
  doc: WorkspaceDoc,
  sampleIds: readonly string[],
  population: string | null,
): LayoutOverlayItem | null {
  const ids = sampleIds.filter((id) => doc.samples[id]).slice(0, MAX_SERIES)
  const first = doc.samples[ids[0] ?? '']
  if (!first) return null
  const base = overlayItemFor(doc, first, population, { x: 0, y: 0 })
  return {
    ...base,
    series: ids.map((sample, i) => ({
      sample,
      population,
      color: SERIES_COLORS[i % SERIES_COLORS.length] as string,
      label: null,
    })),
  }
}

/** A line or arrow `length` points long, centred at `mid` and turned `rotation` degrees. */
export function lineItem(
  mid: { x: number; y: number },
  length: number,
  rotation: number,
  head: LayoutLineItem['head'] = 'end',
): LayoutLineItem {
  const h = 16
  return {
    id: newId(),
    kind: 'line',
    x: mid.x - length / 2,
    y: mid.y - h / 2,
    w: length,
    h,
    rotation: Math.round(rotation * 10) / 10,
    color: '#000000',
    strokeWidth: 1.5,
    head,
    placed: true,
  }
}

export const textItem = (at: { x: number; y: number }, text = 'Text'): LayoutTextItem => ({
  id: newId(),
  kind: 'text',
  x: at.x,
  y: at.y,
  w: 220,
  h: 28,
  text,
  fontSize: 14,
  bold: false,
  color: '#111111',
  align: 'left',
})

export function tableItemFor(
  doc: WorkspaceDoc,
  sample: SampleDoc,
  at: { x: number; y: number },
): LayoutTableItem {
  const gates = doc.groups[sample.groupId]?.gateOrder ?? []
  const stats: LayoutStat[] = ['count', 'percent_parent']
  return {
    id: newId(),
    kind: 'table',
    x: at.x,
    y: at.y,
    w: 320,
    h: Math.min(440, tableHeightFor(Math.max(6, gates.length + 1), 8)),
    sample: null,
    populations: [null, ...gates],
    stats,
    param: null,
    fontSize: 8,
  }
}

export const chartItemFor = (chartId: string, at: { x: number; y: number }): LayoutChartItem => ({
  id: newId(),
  kind: 'chart',
  x: at.x,
  y: at.y,
  w: 360,
  h: 280,
  chartId,
  showTitle: true,
})

export const labelItemFor = (
  population: string | null,
  at: { x: number; y: number },
): LayoutLabelItem => ({
  id: newId(),
  kind: 'label',
  x: at.x,
  y: at.y,
  w: 240,
  h: 30,
  sample: null,
  population,
  fontSize: 10,
})

/**
 * Patch for a table item whose rows changed (`populations`): it grows downward to show every row
 * while the page has room, never shrinks, and says nothing when it already fits.
 */
export function growTable(
  page: { height: number },
  it: LayoutTableItem,
  populations: (string | null)[],
  margin = 12,
): { populations: (string | null)[]; h?: number } {
  const need = tableHeightFor(populations.length, it.fontSize)
  const room = Math.max(it.h, page.height - margin - it.y)
  return need > it.h ? { populations, h: Math.min(need, room) } : { populations }
}

/** Least height of a table added to a full page: a third of the page. */
export const tableMinHeight = (page: { height: number }) => Math.round(page.height / 3)
const isTile = (i: LayoutItem) => i.kind === 'plot' || i.kind === 'overlay'
const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
const boxOf = (i: LayoutItem): Box => ({ x: i.x, y: i.y, w: i.w, h: i.h })

/**
 * Arrange plots and overlays in a grid of `rows` x `cols` over the free area below the headings,
 * filled in reading order. `ids` are the ones to arrange (items that are not plots or overlays are
 * ignored); they keep their reading order. All come out the same size, as large as fits, keeping
 * the first one's proportions, with the grid centred (a single row stays under the headings). The
 * grid must hold them all. Returns the items with the new boxes, marked as placed so adding another
 * plot later does not tile the page again.
 */
export function gridUpItems(
  items: LayoutItem[],
  ids: readonly string[],
  page: { width: number; height: number },
  rows: number,
  cols: number,
  margin = 36,
  gap = 12,
): LayoutItem[] {
  const tiles = items
    .filter((i) => isTile(i) && ids.includes(i.id))
    .sort((a, b) => Math.round(a.y / 24) - Math.round(b.y / 24) || a.x - b.x)
  const first = tiles[0]
  if (!first || rows < 1 || cols < 1 || rows * cols < tiles.length) return items
  const others = items.filter((i) => !tiles.includes(i))
  const headers = others.filter((i) => i.y < page.height * 0.25 && !isTile(i))
  const rest = others.filter((i) => !headers.includes(i) && !isTile(i))
  const top = Math.max(margin, ...headers.map((i) => i.y + i.h + 12))
  const reserve = rest.length > 0 ? Math.max(...rest.map((i) => i.h)) + 12 : 0
  const area: Box = {
    x: margin,
    y: top,
    w: page.width - 2 * margin,
    h: Math.max(MIN_SIZE * 2, page.height - margin - top - reserve),
  }
  const ratio = first.w / first.h
  // as large as fits in a cell, in the first plot's proportions
  const cellW = (area.w - gap * (cols - 1)) / cols
  const cellH = (area.h - gap * (rows - 1)) / rows
  let w = cellW
  let h = w / ratio
  if (h > cellH) {
    h = cellH
    w = h * ratio
  }
  w = Math.max(MIN_SIZE, Math.floor(w))
  h = Math.max(MIN_SIZE, Math.floor(h))
  const gridW = cols * w + gap * (cols - 1)
  const gridH = rows * h + gap * (rows - 1)
  const x0 = Math.max(0, area.x + (area.w - gridW) / 2)
  const y0 = rows === 1 ? area.y : area.y + Math.max(0, (area.h - gridH) / 2)
  const box = new Map<string, Box>()
  tiles.forEach((t, i) => {
    box.set(t.id, {
      x: Math.round(x0 + (i % cols) * (w + gap)),
      y: Math.round(y0 + Math.floor(i / cols) * (h + gap)),
      w,
      h,
    })
  })
  return items.map((i) => {
    const b = box.get(i.id)
    return b ? ({ ...i, ...b, placed: true } as LayoutItem) : i
  })
}

/**
 * Arrange plots in blocks, each starting on a new row (a population across the compared samples):
 * every block fills `cols` columns, all plots the same size, as large as fits, in the first one's
 * proportions. The column count is the one giving the largest plots, from one row per block (as
 * many columns as the longest block) to more rows per block. Null when even that leaves plots below
 * `minSize` (the page has too many). Items stay auto-tiled, so the next block arranges them again.
 */
export function gridBlocks(
  items: LayoutItem[],
  blocks: readonly (readonly string[])[],
  page: { width: number; height: number },
  margin = 36,
  gap = 12,
  minSize = 90,
): LayoutItem[] | null {
  const byId = new Map(items.map((i) => [i.id, i]))
  const first = byId.get(blocks[0]?.[0] ?? '')
  const longest = Math.max(0, ...blocks.map((b) => b.length))
  if (!first || longest === 0) return null
  const inGrid = new Set(blocks.flat())
  const others = items.filter((i) => !inGrid.has(i.id))
  const headers = others.filter((i) => i.y < page.height * 0.25 && !isTile(i))
  const rest = others.filter((i) => !headers.includes(i) && !isTile(i))
  const top = Math.max(margin, ...headers.map((i) => i.y + i.h + 12))
  const reserve = rest.length > 0 ? Math.max(...rest.map((i) => i.h)) + 12 : 0
  const area: Box = {
    x: margin,
    y: top,
    w: page.width - 2 * margin,
    h: Math.max(MIN_SIZE * 2, page.height - margin - top - reserve),
  }
  const ratio = first.w / first.h
  let best: { cols: number; rows: number; w: number; h: number } | null = null
  for (let per = 1; per <= longest; per++) {
    const cols = Math.ceil(longest / per)
    if (best && cols === best.cols) continue
    const rows = blocks.reduce((n, b) => n + Math.ceil(b.length / cols), 0)
    const cellW: number = (area.w - gap * (cols - 1)) / cols
    const cellH: number = (area.h - gap * (rows - 1)) / rows
    let w: number = cellW
    let h: number = w / ratio
    if (h > cellH) {
      h = cellH
      w = h * ratio
    }
    if (!best || w > best.w) best = { cols, rows, w: Math.floor(w), h: Math.floor(h) }
  }
  if (!best || best.w < minSize || best.h < minSize) return null
  const { cols, rows, w, h } = best
  const gridW = cols * w + gap * (cols - 1)
  const gridH = rows * h + gap * (rows - 1)
  const x0 = Math.max(0, area.x + (area.w - gridW) / 2)
  const y0 = rows === 1 ? area.y : area.y + Math.max(0, (area.h - gridH) / 2)
  const box = new Map<string, Box>()
  let row = 0
  for (const b of blocks) {
    b.forEach((id, i) => {
      box.set(id, {
        x: Math.round(x0 + (i % cols) * (w + gap)),
        y: Math.round(y0 + (row + Math.floor(i / cols)) * (h + gap)),
        w,
        h,
      })
    })
    row += Math.ceil(b.length / cols)
  }
  return items.map((i) => {
    const bx = box.get(i.id)
    return bx ? ({ ...i, ...bx } as LayoutItem) : i
  })
}

/** One row or one column: `gridUpItems` with a single row or column. */
export function lineUpItems(
  items: LayoutItem[],
  ids: readonly string[],
  page: { width: number; height: number },
  direction: 'row' | 'column',
  margin = 36,
  gap = 12,
): LayoutItem[] {
  const n = items.filter((i) => isTile(i) && ids.includes(i.id)).length
  return direction === 'row'
    ? gridUpItems(items, ids, page, 1, Math.max(1, n), margin, gap)
    : gridUpItems(items, ids, page, Math.max(1, n), 1, margin, gap)
}

/**
 * Tidy a page into a grid: plots and overlays are tiled over the page below any heading items (those
 * in the top quarter); tables, labels and the like stay unless a tile now covers them, in which case
 * they move to the first free slot. Item order is kept.
 */
export function tidyItems(
  items: LayoutItem[],
  page: { width: number; height: number },
  margin = 36,
  /** Items to treat as body content even when they sit in the top quarter (just added). */
  body: string[] = [],
): LayoutItem[] {
  const tiles = items
    .filter(isTile)
    .sort((a, b) => Math.round(a.y / 24) - Math.round(b.y / 24) || a.x - b.x)
  if (tiles.length === 0) return items
  const others = items.filter((i) => !isTile(i))
  const headers = others.filter((i) => i.y < page.height * 0.25 && !body.includes(i.id))
  let rest: LayoutItem[] = others.filter((i) => !headers.includes(i))
  // The lowest table gets at least a third of the page, anchored to the foot (6 rows stay readable).
  const tables = rest.filter((i) => i.kind === 'table')
  const anchor = tables.reduce<LayoutItem | null>((m, t) => (!m || t.y > m.y ? t : m), null)
  const grown = new Map<string, Box>()
  if (anchor) {
    const h = Math.min(Math.max(anchor.h, tableMinHeight(page)), page.height - 2 * margin)
    grown.set(anchor.id, { x: anchor.x, y: page.height - margin - h, w: anchor.w, h })
    rest = rest.map((i) => (i.id === anchor.id ? ({ ...i, ...grown.get(i.id) } as LayoutItem) : i))
  }
  const top = Math.max(margin, ...headers.map((i) => i.y + i.h + 12))
  const reserve = rest.length > 0 ? Math.max(...rest.map((i) => i.h)) + 12 : 0
  const area: Box = {
    x: margin,
    y: top,
    w: page.width - 2 * margin,
    h: Math.max(MIN_SIZE * 2, page.height - margin - top - reserve),
  }
  const pos = gridArrange(
    tiles.map((t) => t.id),
    area,
    DEFAULT_TILE,
  )
  const placed: Box[] = [...headers.map(boxOf), ...tiles.map((t) => pos[t.id] as Box)]
  const moved = new Map<string, Box>()
  for (const o of rest) {
    const b = boxOf(o)
    if (!placed.some((p) => overlaps(p, b))) {
      placed.push(b)
      continue
    }
    const at = findFreeSlot(placed, o.w, o.h, page, margin)
    moved.set(o.id, { ...b, ...at })
    placed.push({ ...b, ...at })
  }
  return items.map((i) => {
    const p = pos[i.id] ?? moved.get(i.id) ?? grown.get(i.id)
    return p ? ({ ...i, ...p } as LayoutItem) : i
  })
}

/**
 * Items of a template put on a page: scaled when the page differs from the one it was made on, new
 * ids. `replace` keeps their layout; `append` moves the block to the first free slot after the
 * existing items (below them when there is no room, kept inside the page).
 */
export function itemsFromTemplate(
  tpl: { page: { width: number; height: number }; items: LayoutItem[] },
  existing: LayoutItem[],
  page: { width: number; height: number },
  mode: 'replace' | 'append',
  margin = 36,
): LayoutItem[] {
  const sx = tpl.page.width > 0 ? page.width / tpl.page.width : 1
  const sy = tpl.page.height > 0 ? page.height / tpl.page.height : 1
  const same = Math.abs(sx - 1) < 1e-6 && Math.abs(sy - 1) < 1e-6
  let out = tpl.items.map((it) => {
    const c = structuredClone(it)
    c.id = newId()
    if (!same) {
      c.x = Math.round(c.x * sx)
      c.w = Math.round(c.w * sx)
      c.y = Math.round(c.y * sy)
      c.h = Math.round(c.h * sy)
    }
    return c
  })
  if (mode === 'append' && out.length > 0 && existing.length > 0) {
    const b = bounds(out.map(boxOf))
    const boxes = existing.map(boxOf)
    const slot =
      freeSlot(boxes, b.w, b.h, page, margin) ??
      (() => {
        const bottom = Math.max(...boxes.map((x) => x.y + x.h))
        return {
          x: margin,
          y: Math.max(0, Math.min(bottom + 12, page.height - b.h - margin / 2)),
        }
      })()
    const dx = slot.x - b.x
    const dy = slot.y - b.y
    out = out.map((i) => ({ ...i, x: i.x + dx, y: i.y + dy }))
  }
  return out
}

export function cloneItems(items: LayoutItem[], offset = 12): LayoutItem[] {
  return items.map((it) => ({
    ...structuredClone(it),
    id: newId(),
    x: it.x + offset,
    y: it.y + offset,
  }))
}

/**
 * The samples "Apply to all samples" would add a page for: the group's samples, in order, minus the
 * one the page shows and any sample another page is already pinned to.
 */
export function samplesWithoutPage(
  layout: LayoutDoc,
  pageId: string,
  sampleIds: string[],
  iter: string,
  samples: Record<string, unknown>,
): string[] {
  const page = layout.pages.find((p) => p.id === pageId)
  if (!page) return []
  const taken = new Set<string>([sheetSample(samples, page, iter)])
  for (const p of layout.pages) if (p.sample && samples[p.sample]) taken.add(p.sample)
  return sampleIds.filter((id) => !taken.has(id))
}

/**
 * A copy of a page (new ids) pinned to sample `to`. Items bound to the sample the page showed
 * (`from`) are re-bound to `to`; items following the page's sample keep following it. Overlays that
 * compare samples keep their series as they are; only an overlay whose series all show `from` (one
 * sample's populations) moves to `to`. Population ids are the home group's; other groups resolve them by path.
 */
export function pageForSample(page: LayoutPageDoc, from: string, to: string): LayoutPageDoc {
  const rebind = (s: string | null) => (s === from ? to : s)
  return {
    id: newId(),
    sample: to,
    items: page.items.map((it): LayoutItem => {
      const copy = { ...structuredClone(it), id: newId() }
      if (copy.kind === 'overlay') {
        const single = copy.series.every((s) => s.sample === null || s.sample === from)
        return single
          ? { ...copy, series: copy.series.map((s) => ({ ...s, sample: rebind(s.sample) })) }
          : copy
      }
      if (copy.kind === 'text' || copy.kind === 'chart' || copy.kind === 'line') return copy
      return { ...copy, sample: rebind(copy.sample) }
    }),
  }
}

/**
 * Where a new page pinned to `sample` goes: after the last page pinned to a sample that comes
 * before it in the group order, else right after page `fallback`.
 */
export function pageInsertIndex(
  layout: LayoutDoc,
  sample: string,
  sampleIds: string[],
  fallback: number,
): number {
  const rank = sampleIds.indexOf(sample)
  let at = -1
  layout.pages.forEach((p, i) => {
    const r = p.sample ? sampleIds.indexOf(p.sample) : -1
    if (r >= 0 && r < rank) at = i
  })
  return at >= 0 ? at + 1 : fallback + 1
}

/** A starter layout with one plot of the given population and a title. */
export function layoutFromPlot(
  doc: WorkspaceDoc,
  sample: SampleDoc,
  population: string | null,
  name: string,
): LayoutDoc {
  const l = newLayout(newId(), name, sample.groupId)
  const [first] = l.pages
  if (first)
    first.items = [
      { ...textItem({ x: 36, y: 24 }, '{sample}'), w: 400 },
      {
        ...plotItemFor(doc, sample, population, { x: 36, y: 64 }),
        ...plotTileSize(pageDims(l.page), []),
      },
    ]
  return l
}

export const gateName = (gates: Record<string, GateDoc> | undefined, id: string | null): string =>
  id === null ? 'All events' : (gates?.[id]?.name ?? 'Missing')

/**
 * Text items grow to fit their wrapped text (never shrink), with tokens expanded for the longest
 * sample name of the group so every sample's page fits. Returns `items` itself when nothing grew.
 */
export function fitTextItems(
  items: LayoutItem[],
  doc: WorkspaceDoc,
  layout: Pick<LayoutSheet, 'groupId' | 'name' | 'scope'>,
): LayoutItem[] {
  if (!items.some((i) => i.kind === 'text')) return items
  let longest = ''
  for (const id of scopeSamples(doc, layout.groupId, layout.scope)) {
    const s = doc.samples[id]
    if (s && s.name.length > longest.length) longest = s.name
  }
  let group = ''
  for (const g of scopeGroups(doc, layout.groupId, layout.scope)) {
    const n = doc.groups[g]?.name ?? ''
    if (n.length > group.length) group = n
  }
  const expand = (t: string) =>
    t
      .replaceAll('{sample}', longest)
      .replaceAll('{group}', group)
      .replaceAll('{layout}', layout.name)
      .replaceAll('{date}', '0000-00-00')
  let grew = false
  const out = items.map((it) => {
    if (it.kind !== 'text') return it
    const need = textHeight(expand(it.text), it.w, it.fontSize, it.bold)
    if (it.h >= need) return it
    grew = true
    return { ...it, h: need }
  })
  return grew ? out : items
}

/**
 * The item keyboard focus moves to after `ids` are deleted: the first one left after the last
 * deleted item, else the one before it; null when nothing is left.
 */
export function focusAfterRemoval(items: { id: string }[], ids: string[]): string | null {
  let last = -1
  items.forEach((it, i) => {
    if (ids.includes(it.id)) last = i
  })
  if (last < 0) return null
  const after = items.slice(last + 1).find((it) => !ids.includes(it.id))
  if (after) return after.id
  const before = items.slice(0, last).filter((it) => !ids.includes(it.id))
  return before.at(-1)?.id ?? null
}

/**
 * The one sample an item shows, for changing several items' sample at once: a plot's, table's or
 * label's own (null: the page's sample), and an overlay's when every series shows the same sample.
 * Undefined for items without one and for overlays that compare samples.
 */
export function oneSampleOf(it: LayoutItem): string | null | undefined {
  if (it.kind === 'plot' || it.kind === 'table' || it.kind === 'label') return it.sample ?? null
  if (it.kind !== 'overlay') return undefined
  const ids = new Set(it.series.map((s) => s.sample ?? null))
  return ids.size === 1 ? [...ids][0] : undefined
}

/** The patch that makes an item show `sample` (null: the page's sample); null if it has none. */
export function sampleSwitch(
  it: LayoutItem,
  sample: string | null,
): Record<string, unknown> | null {
  if (oneSampleOf(it) === undefined) return null
  if (it.kind === 'overlay') return { series: it.series.map((s) => ({ ...s, sample })) }
  return { sample }
}
