import type { Dim, ParamInfo } from '@flowstate/schemas'
import {
  type GateDoc,
  type LayoutDoc,
  type LayoutItem,
  type LayoutLabelItem,
  type LayoutOverlayItem,
  type LayoutPlotItem,
  type LayoutStat,
  type LayoutTableItem,
  type LayoutTextItem,
  newId,
  newLayout,
  type SampleDoc,
  transformFor,
  type WorkspaceDoc,
} from '@flowstate/state'
import { resolveView } from '../gating/lib'
import { OKABE } from './palette'

export const DEFAULT_TILE = { w: 220, h: 200 }

export function dimFor(doc: WorkspaceDoc, sampleId: string, p: ParamInfo | undefined): Dim {
  return {
    param: p?.name ?? '',
    transform: p ? transformFor(doc, sampleId, p.name) : { type: 'linear' },
  }
}

/** A plot of a population, with the axes the Gating view shows for it. */
export function plotItemFor(
  doc: WorkspaceDoc,
  sample: SampleDoc,
  population: string | null,
  at: { x: number; y: number },
): LayoutPlotItem {
  const group = doc.groups[sample.groupId]
  const view = group
    ? resolveView(doc, sample, group, population)
    : resolveView(
        doc,
        sample,
        { id: '', name: '', gates: {}, gateOrder: [], views: {}, tailored: {} },
        population,
      )
  return {
    id: newId(),
    kind: 'plot',
    x: at.x,
    y: at.y,
    ...DEFAULT_TILE,
    sample: null,
    population,
    x_dim: view.x,
    y_dim: view.kind === 'histogram' ? null : view.y,
    plotKind: view.kind,
    xRange: view.xRange,
    yRange: view.yRange,
    title: null,
  }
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

export const textItem = (at: { x: number; y: number }, text = 'Text'): LayoutTextItem => ({
  id: newId(),
  kind: 'text',
  x: at.x,
  y: at.y,
  w: 220,
  h: 28,
  text,
  fontSize: 14,
  bold: true,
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
    h: 24 + 16 * Math.min(8, gates.length + 1),
    sample: null,
    populations: [null, ...gates.slice(0, 8)],
    stats,
    param: null,
    fontSize: 8,
  }
}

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

export function cloneItems(items: LayoutItem[], offset = 12): LayoutItem[] {
  return items.map((it) => ({
    ...structuredClone(it),
    id: newId(),
    x: it.x + offset,
    y: it.y + offset,
  }))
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
      plotItemFor(doc, sample, population, { x: 36, y: 64 }),
    ]
  return l
}

export const gateName = (gates: Record<string, GateDoc> | undefined, id: string | null): string =>
  id === null ? 'All events' : (gates?.[id]?.name ?? 'Missing')
