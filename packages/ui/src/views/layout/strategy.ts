import { quadSplit } from '@flowstate/plot-engine'
import type { Dim } from '@flowstate/schemas'
import {
  type GateDoc,
  type GroupDoc,
  type LayoutItem,
  type LayoutPlotItem,
  newId,
  type PlotKind,
} from '@flowstate/state'
import { sameDim } from '../gating/lib'
import { type Box, MIN_SIZE, PAGE_MARGIN } from './geometry'
import { textItem } from './items'

/** Choices of the "Gating strategy" page. */
export interface StrategyOptions {
  /** Population the strategy starts from (null: all events). */
  start: string | null
  /** Gates left out, with everything below them. */
  exclude: string[]
  /** Plots per row; 0 picks the column count that makes plots largest. */
  cols: number
  /** Plot type of two-parameter plots (one-parameter gates always get a histogram). */
  kind: Exclude<PlotKind, 'histogram'>
}

export const DEFAULT_STRATEGY: StrategyOptions = {
  start: null,
  exclude: [],
  cols: 0,
  kind: 'density',
}

/** One plot of the strategy: the parent population on the axes its child gates were drawn on. */
export interface StrategyPlot {
  parent: string | null
  /** Child gates drawn on these axes, in gate order. */
  gates: string[]
  x: Dim
  y: Dim | null
}

/** The group's gates in gate order (gates missing from the order go last). */
export function orderedGates(group: GroupDoc): GateDoc[] {
  const seen = new Set<string>()
  const out: GateDoc[] = []
  for (const id of [...group.gateOrder, ...Object.keys(group.gates)]) {
    const g = group.gates[id]
    if (g && !seen.has(id)) {
      seen.add(id)
      out.push(g)
    }
  }
  return out
}

/**
 * The plots of a gating strategy, depth-first in gate order from `start`: for each gate, its
 * parent population on that gate's axes. Sibling gates drawn on the same axes (CD4 and CD8,
 * quadrants) share one plot. Boolean gates have no axes: they get no plot, but their children do.
 */
export function strategyPlots(
  group: GroupDoc,
  opts: Pick<StrategyOptions, 'start' | 'exclude'>,
): StrategyPlot[] {
  const gates = orderedGates(group)
  const exclude = new Set(opts.exclude)
  const plots: StrategyPlot[] = []
  const visit = (parent: string | null) => {
    for (const g of gates) {
      if (g.parent !== parent || exclude.has(g.id)) continue
      const [x, y] = g.dims as [Dim | undefined, Dim | undefined]
      if (g.shape.kind !== 'boolean' && x) {
        const oneD = g.shape.kind === 'range' || !y
        const yDim = oneD ? null : (y as Dim)
        const same = plots.find(
          (p) =>
            p.parent === parent &&
            sameDim(p.x, x) &&
            (p.y === null ? yDim === null : yDim !== null && sameDim(p.y, yDim)),
        )
        if (same) same.gates.push(g.id)
        else plots.push({ parent, gates: [g.id], x, y: yDim })
      }
      visit(g.id)
    }
  }
  visit(opts.start)
  return plots
}

/** Gates the strategy of one population covers: the path down to it and everything below it. */
export function excludeOutside(group: GroupDoc, pop: string | null): string[] {
  if (pop === null) return []
  const keep = new Set<string>()
  for (let id: string | null = pop; id; id = group.gates[id]?.parent ?? null) keep.add(id)
  const below = (id: string) => {
    for (const g of Object.values(group.gates))
      if (g.parent === id && !keep.has(g.id)) {
        keep.add(g.id)
        below(g.id)
      }
  }
  below(pop)
  // Only the top of each left-out branch needs listing.
  return Object.values(group.gates)
    .filter((g) => !keep.has(g.id) && (g.parent === null || keep.has(g.parent)))
    .map((g) => g.id)
}

/** Width / height range of strategy plots: from a little tall to a little wide. */
export const STRATEGY_ASPECT: [number, number] = [0.8, 1.25]

/**
 * Plot boxes filling `area` row by row with `cols` columns (0: whichever makes them largest). Each
 * cell takes all the room it has within the aspect range, and the grid is centred across the area.
 */
export function strategyGrid(
  n: number,
  area: Box,
  cols: number,
  aspect: [number, number] = STRATEGY_ASPECT,
  gap = 14,
): Box[] {
  if (n === 0) return []
  const fitCols = (c: number) => {
    const rows = Math.ceil(n / c)
    const cw = (area.w - gap * (c - 1)) / c
    const ch = (area.h - gap * (rows - 1)) / rows
    const w = Math.min(cw, ch * aspect[1])
    const h = Math.min(ch, w / aspect[0])
    return { c, w, h }
  }
  let best = fitCols(Math.max(1, Math.min(n, cols || 1)))
  if (!cols)
    for (let c = 2; c <= n; c++) {
      const f = fitCols(c)
      if (f.w * f.h > best.w * best.h) best = f
    }
  const w = Math.max(MIN_SIZE, Math.floor(best.w))
  const h = Math.max(MIN_SIZE, Math.floor(best.h))
  const used = best.c * w + (best.c - 1) * gap
  const x0 = area.x + Math.max(0, (area.w - used) / 2)
  return Array.from({ length: n }, (_, i) => ({
    x: Math.round(x0 + (i % best.c) * (w + gap)),
    y: Math.round(area.y + Math.floor(i / best.c) * (h + gap)),
    w,
    h,
  }))
}

const nameOf = (group: GroupDoc, id: string | null) =>
  id === null ? 'All events' : (group.gates[id]?.name ?? 'Missing')

/**
 * What a strategy plot shows: a quadrant set reads "CD4/CD8 quadrants" (its axes), other gates
 * their names joined ("CD4+/CD8+").
 */
export function strategyTarget(
  group: GroupDoc,
  p: StrategyPlot,
  labelOf: (param: string) => string = (q) => q,
): string {
  const gates = p.gates.map((id) => group.gates[id]).filter((g): g is GateDoc => !!g)
  const quads = gates.filter((g) => quadSplit(g.shape))
  if (quads.length >= 2 && p.y) {
    const rest = gates.filter((g) => !quadSplit(g.shape)).map((g) => g.name)
    return [`${labelOf(p.x.param)}/${labelOf(p.y.param)} quadrants`, ...rest].join(', ')
  }
  return gates.map((g) => g.name).join('/')
}

/**
 * Items of a gating strategy page: a title and one plot per strategy step, left to right and top
 * to bottom, titled "Parent → Gate". Plots follow the page's sample. `labelOf` names a parameter
 * (its marker) in titles.
 */
export function strategyItems(
  group: GroupDoc,
  page: { width: number; height: number },
  opts: StrategyOptions,
  labelOf?: (param: string) => string,
): LayoutItem[] {
  const plots = strategyPlots(group, opts)
  const m = PAGE_MARGIN
  const title = {
    ...textItem({ x: m, y: 18 }, '{sample} — gating strategy'),
    bold: true,
    w: page.width - 2 * m,
  }
  const top = title.y + title.h + 10
  const boxes = strategyGrid(
    plots.length,
    { x: m, y: top, w: page.width - 2 * m, h: page.height - top - m / 2 },
    opts.cols,
  )
  const items: LayoutPlotItem[] = plots.map((p, i) => {
    const b = boxes[i] as Box
    return {
      id: newId(),
      kind: 'plot',
      ...b,
      sample: null,
      population: p.parent,
      x_dim: p.x,
      y_dim: p.y,
      plotKind: p.y ? opts.kind : 'histogram',
      xRange: null,
      yRange: null,
      title: `${nameOf(group, p.parent)} → ${strategyTarget(group, p, labelOf)}`,
    }
  })
  return [title, ...items]
}
