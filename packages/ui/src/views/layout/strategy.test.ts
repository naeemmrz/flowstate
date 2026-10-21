import type { Dim, Shape } from '@flowstate/schemas'
import type { GateDoc, GroupDoc, LayoutPlotItem } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_STRATEGY,
  excludeOutside,
  strategyGrid,
  strategyItems,
  strategyPlots,
} from './strategy'

const d = (param: string): Dim => ({ param, transform: { type: 'linear' } })
const rect: Shape = { kind: 'rect', x: [0, 1], y: [0, 1] }
const gate = (id: string, parent: string | null, dims: Dim[], shape: Shape = rect): GateDoc =>
  ({ id, name: id, parent, dims, shape }) as GateDoc

/** cells → singlets → CD3+ → CD4 / CD8 (same axes) → Treg under CD4; plus a range gate. */
function group(): GroupDoc {
  const gates = [
    gate('cells', null, [d('FSC-A'), d('SSC-A')]),
    gate('singlets', 'cells', [d('FSC-A'), d('FSC-H')]),
    gate('CD3+', 'singlets', [d('CD3'), d('SSC-A')]),
    gate('CD4', 'CD3+', [d('CD4'), d('CD8')]),
    gate('Treg', 'CD4', [d('CD25'), d('CD127')]),
    gate('CD8', 'CD3+', [d('CD4'), d('CD8')]),
    gate('Ki67', 'CD8', [d('Ki67')], { kind: 'range', x: [1, 2] } as Shape),
  ]
  return {
    id: 'g',
    name: 'G',
    gates: Object.fromEntries(gates.map((g) => [g.id, g])),
    gateOrder: gates.map((g) => g.id),
    views: {},
    tailored: {},
  }
}

describe('gating strategy', () => {
  it('one plot per parent and axes, depth-first in gate order, siblings share a plot', () => {
    const plots = strategyPlots(group(), DEFAULT_STRATEGY)
    expect(plots.map((p) => [p.parent, p.gates.join('+'), p.x.param, p.y?.param ?? null])).toEqual([
      [null, 'cells', 'FSC-A', 'SSC-A'],
      ['cells', 'singlets', 'FSC-A', 'FSC-H'],
      ['singlets', 'CD3+', 'CD3', 'SSC-A'],
      ['CD3+', 'CD4+CD8', 'CD4', 'CD8'],
      ['CD4', 'Treg', 'CD25', 'CD127'],
      ['CD8', 'Ki67', 'Ki67', null],
    ])
  })
  it('starts from a population and leaves out excluded branches', () => {
    const g = group()
    const plots = strategyPlots(g, { start: 'singlets', exclude: ['CD8'] })
    expect(plots.map((p) => p.gates.join('+'))).toEqual(['CD3+', 'CD4', 'Treg'])
  })
  it('the strategy of one population keeps its path and its subtree', () => {
    const g = group()
    expect(excludeOutside(g, 'CD4')).toEqual(['CD8'])
    expect(excludeOutside(g, null)).toEqual([])
  })
  it('lays the plots out in a grid inside the page with a title', () => {
    const page = { width: 842, height: 595 }
    const items = strategyItems(group(), page, { ...DEFAULT_STRATEGY, cols: 3 })
    expect(items[0]?.kind).toBe('text')
    const plots = items.filter((i): i is LayoutPlotItem => i.kind === 'plot')
    expect(plots).toHaveLength(6)
    expect(plots[0]?.title).toBe('All events → cells')
    expect(plots[3]?.title).toBe('CD3+ → CD4/CD8')
    expect(plots[5]?.plotKind).toBe('histogram')
    expect(plots[0]?.plotKind).toBe('density')
    // Rows of three, left to right then top to bottom, all inside the page.
    expect(plots[1]?.y).toBe(plots[0]?.y)
    expect(plots[1]?.x ?? 0).toBeGreaterThan(plots[0]?.x ?? 0)
    expect(plots[3]?.y ?? 0).toBeGreaterThan(plots[0]?.y ?? 0)
    for (const p of plots) {
      expect(p.x + p.w).toBeLessThanOrEqual(page.width)
      expect(p.y + p.h).toBeLessThanOrEqual(page.height)
    }
  })
  it('auto columns make plots as large as possible', () => {
    const area = { x: 0, y: 0, w: 800, h: 500 }
    const boxes = strategyGrid(6, area, 0)
    const cols = new Set(boxes.map((b) => b.x)).size
    expect(cols).toBe(3)
  })
  it('plots take the room they have within the 0.8 to 1.25 aspect range, centred', () => {
    const area = { x: 36, y: 60, w: 770, h: 500 }
    const boxes = strategyGrid(5, area, 0)
    const b = boxes[0] as { x: number; y: number; w: number; h: number }
    expect(b.w / b.h).toBeGreaterThanOrEqual(0.8)
    expect(b.w / b.h).toBeLessThanOrEqual(1.25)
    // Taller than the old fixed 1.1 aspect allowed: the rows fill the height.
    const bottom = Math.max(...boxes.map((x) => x.y + x.h))
    expect(bottom).toBeGreaterThan(area.y + area.h - 4)
    const left = Math.min(...boxes.map((x) => x.x))
    const right = Math.max(...boxes.map((x) => x.x + x.w))
    expect(Math.abs(left - area.x - (area.x + area.w - right))).toBeLessThanOrEqual(1)
    // A wide, short area: plots stop at 1.25 wide and do not overflow.
    for (const x of strategyGrid(2, { x: 0, y: 0, w: 900, h: 200 }, 0)) {
      expect(x.w / x.h).toBeLessThanOrEqual(1.25 + 0.01)
      expect(x.h).toBeLessThanOrEqual(200)
    }
  })
  it('a quadrant set is titled by its axes, not by a list of quadrant names', () => {
    const g = group()
    const q = (id: string, x: [number | null, number | null], y: [number | null, number | null]) =>
      gate(id, 'CD3+', [d('CD4'), d('CD8')], { kind: 'rect', x, y } as Shape)
    const quads = [
      q('Q1 (UL)', [null, 5], [5, null]),
      q('Q2 (UR)', [5, null], [5, null]),
      q('Q3 (LR)', [5, null], [null, 5]),
      q('Q4 (LL)', [null, 5], [null, 5]),
    ]
    for (const x of quads) g.gates[x.id] = x
    g.gates.CD4 = { ...(g.gates.CD4 as GateDoc), parent: 'none' }
    g.gates.CD8 = { ...(g.gates.CD8 as GateDoc), parent: 'none' }
    g.gateOrder = [...g.gateOrder, ...quads.map((x) => x.id)]
    const items = strategyItems(g, { width: 842, height: 595 }, DEFAULT_STRATEGY, (p) =>
      p === 'CD4' ? 'CD4 marker' : p,
    )
    const titles = items.flatMap((i) => (i.kind === 'plot' ? [i.title] : []))
    expect(titles).toContain('CD3+ → CD4 marker/CD8 quadrants')
    expect(titles.join(' ')).not.toContain('+2')
  })
})
