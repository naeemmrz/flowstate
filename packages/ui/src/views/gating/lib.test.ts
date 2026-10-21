import type { ParamInfo, Shape } from '@flowstate/schemas'
import {
  DEFAULT_GROUP_ID,
  type GateDoc,
  newWorkspace,
  reduce,
  type SampleDoc,
} from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import {
  axisValues,
  booleanParent,
  capEdgePiles,
  chainGates,
  checkName,
  clampBodyDrag,
  clampToView,
  cleanName,
  closeSides,
  copyGates,
  defaultView,
  fitToSpread,
  fittedRange,
  fmtNum,
  fmtPct,
  gatesOnPlot,
  gridPops,
  intoViewOffset,
  nextGateName,
  openAtEdges,
  outsideView,
  parseNumber,
  pasteInto,
  resolveView,
  sidesOfHit,
  sig4,
  sig4Grouped,
  treeRows,
  viewIncluding,
  withAxisValues,
} from './lib'

const P = (index: number, name: string, kind: ParamInfo['kind']): ParamInfo => ({
  index,
  name,
  stain: null,
  range: 262144,
  kind,
  min: 0,
  max: 1,
  p01: 0,
  p99: 1,
  log_decoded: false,
})
const sample: SampleDoc = {
  id: 's1',
  name: 's1',
  nEvents: 10,
  params: [
    P(1, 'FSC-A', 'scatter'),
    P(2, 'SSC-A', 'scatter'),
    P(3, 'CD3', 'fluor'),
    P(4, 'CD4', 'fluor'),
  ],
  keywords: {},
  spillover: null,
  fcsKey: 's1',
  groupId: DEFAULT_GROUP_ID,
  compensationId: null,
  transforms: {},
  tags: {},
}
const lin = { type: 'linear' } as const
const g = (
  id: string,
  parent: string | null,
  shape: GateDoc['shape'],
  dims = [
    { param: 'FSC-A', transform: lin },
    { param: 'SSC-A', transform: lin },
  ],
): GateDoc => ({
  id,
  name: id,
  parent,
  dims,
  shape,
})

describe('views', () => {
  it('root plots scatter, children plot the first two markers (logicle for fluorescence)', () => {
    const doc = newWorkspace()
    reduce(doc, { type: 'addSample', sample })
    const root = defaultView(doc, sample, null)
    expect([root.x.param, root.y?.param]).toEqual(['FSC-A', 'SSC-A'])
    expect(root.x.transform.type).toBe('linear')
    const child = defaultView(doc, sample, 'g1')
    expect([child.x.param, child.y?.param]).toEqual(['CD3', 'CD4'])
    expect(child.x.transform.type).toBe('logicle')
  })
})

describe('gate selection helpers', () => {
  const rect: Shape = { kind: 'rect', x: [0, 1], y: [0, 1] }
  const all = [
    g('a', null, rect),
    g('b', 'a', rect),
    g('c', 'b', rect),
    g('d', 'a', rect),
    g('n', null, { kind: 'boolean', op: 'not', operands: ['d'] }, []),
  ]
  it('chainGates returns ancestors and boolean operands only', () => {
    expect(chainGates(all, 'c').map((x) => x.id)).toEqual(['a', 'b', 'c'])
    expect(chainGates(all, 'n').map((x) => x.id)).toEqual(['a', 'd', 'n'])
    expect(chainGates(all, null)).toEqual([])
  })
  it('gatesOnPlot matches children drawn on the same axes', () => {
    const view = {
      x: { param: 'FSC-A', transform: lin },
      y: { param: 'SSC-A', transform: lin },
      kind: 'density',
      xRange: null,
      yRange: null,
    } as const
    expect(gatesOnPlot(all, 'a', view).map((x) => x.id)).toEqual(['b', 'd'])
    expect(gatesOnPlot(all, null, view).map((x) => x.id)).toEqual(['a'])
    expect(gatesOnPlot(all, 'a', { ...view, y: { param: 'CD3', transform: lin } })).toEqual([])
  })
  it('treeRows is depth-first and honours collapsed nodes', () => {
    expect(treeRows(all, new Set()).map((r) => `${r.depth}${r.gate.id}`)).toEqual([
      '0a',
      '1b',
      '2c',
      '1d',
      '0n',
    ])
    expect(treeRows(all, new Set(['a'])).map((r) => r.gate.id)).toEqual(['a', 'n'])
  })
  it('nextGateName skips used names', () => {
    expect(nextGateName({ x: { ...g('x', null, rect), name: 'Gate 1' } })).toBe('Gate 2')
  })
})

describe('axis re-expression', () => {
  it('reads and rewrites one axis of a polygon without touching the other', () => {
    const poly: Shape = {
      kind: 'polygon',
      points: [
        [1, 10],
        [2, 20],
        [3, 30],
      ],
    }
    expect(axisValues(poly, 0)).toEqual([1, 2, 3])
    expect(withAxisValues(poly, 1, [100, 200, 300])).toEqual({
      kind: 'polygon',
      points: [
        [1, 100],
        [2, 200],
        [3, 300],
      ],
    })
  })
  it('keeps open rect ends open and re-sorts crossed bounds', () => {
    const r: Shape = { kind: 'rect', x: [null, 5], y: [1, 2] }
    expect(axisValues(r, 0)).toEqual([5])
    expect(withAxisValues(r, 0, [7])).toEqual({ kind: 'rect', x: [null, 7], y: [1, 2] })
    expect(withAxisValues({ kind: 'rect', x: [1, 2], y: [0, 1] }, 0, [9, 3])).toEqual({
      kind: 'rect',
      x: [3, 9],
      y: [0, 1],
    })
  })
})

describe('formatting', () => {
  it('percent precision scales with magnitude', () => {
    expect(fmtPct(50, 100)).toBe('50.0%')
    expect(fmtPct(1, 1000)).toBe('0.10%')
    expect(fmtPct(100, 100)).toBe('100%')
    expect(fmtPct(0, 100)).toBe('0%')
    expect(fmtPct(1, 0)).toBe('–')
  })
})

describe('fittedRange lower bound', () => {
  it('rounds a small negative minimum on its own scale', () => {
    const sample = {
      params: [{ name: 'FSC-A', range: 1_000_000, p01: -240, p99: 150_000 }],
    } as unknown as Parameters<typeof fittedRange>[0]
    expect(fittedRange(sample, { param: 'FSC-A', transform: { type: 'linear' } } as never)).toEqual(
      [-300, 200_000],
    )
  })
})

describe('drilling in', () => {
  it('a population opens on its children’s axes, else its parent’s', () => {
    const doc = newWorkspace()
    reduce(doc, { type: 'addSample', sample })
    const G = DEFAULT_GROUP_ID
    const cd = [
      { param: 'CD3', transform: lin },
      { param: 'CD4', transform: lin },
    ]
    reduce(doc, {
      type: 'addGates',
      groupId: G,
      gates: [
        g('cells', null, { kind: 'rect', x: [0, 1], y: [0, 1] }),
        g('t', 'cells', { kind: 'rect', x: [0, 1], y: [0, 1] }, cd),
        g('leaf', 't', { kind: 'rect', x: [0, 1], y: [0, 1] }, cd),
      ],
    })
    const grp = doc.groups[G]
    if (!grp) throw new Error('no group')
    // cells has a child gated on CD3 x CD4
    const v = resolveView(doc, sample, grp, 'cells')
    expect([v.x.param, v.y?.param]).toEqual(['CD3', 'CD4'])
    // leaf has no children: it keeps the axes of its parent (which come from leaf itself)
    const l = resolveView(doc, sample, grp, 'leaf')
    expect([l.x.param, l.y?.param]).toEqual(['CD3', 'CD4'])
    // a remembered view wins
    grp.views.leaf = { ...l, x: { param: 'FSC-A', transform: lin } }
    expect(resolveView(doc, sample, grp, 'leaf').x.param).toBe('FSC-A')
  })
})

describe('names', () => {
  it('cleans, caps, rejects empty and flags duplicates', () => {
    expect(cleanName('  a\tb\nc  ')).toBe('a b c')
    expect(cleanName(' \t ')).toBeNull()
    expect(cleanName('x'.repeat(120))?.length).toBe(64)
    const gates = {
      a: g('a', null, { kind: 'rect', x: [0, 1], y: [0, 1] }),
      b: g('b', null, { kind: 'rect', x: [0, 1], y: [0, 1] }),
    }
    expect(checkName(gates, 'a', '   ')).toEqual({
      name: null,
      message: 'A population needs a name; kept “a”',
    })
    expect(checkName(gates, 'a', 'b').message).toMatch(/already called “b”/)
    expect(checkName(gates, 'a', 'T cells')).toEqual({ name: 'T cells', message: null })
    expect(sig4(0.4600000029)).toBe('0.46')
    expect(sig4(123456)).toBe('123500')
    expect(sig4(-12.3456)).toBe('-12.35')
  })
})

describe('copy / paste and boolean parents', () => {
  it('pastes a subtree with fresh ids under the target', () => {
    const gates = {
      a: g('a', null, { kind: 'rect', x: [0, 1], y: [0, 1] }),
      b: g('b', 'a', { kind: 'rect', x: [0, 1], y: [0, 1] }),
      n: g('n', 'a', { kind: 'boolean', op: 'not', operands: ['b'] }),
      c: g('c', null, { kind: 'rect', x: [0, 1], y: [0, 1] }),
    }
    copyGates(gates, 'a')
    let k = 0
    const out = pasteInto(gates, 'c', () => `new${k++}`)
    if (!out) throw new Error('nothing pasted')
    expect(out.map((x) => x.name)).toEqual(['a', 'b', 'n'])
    expect(out[0]?.parent).toBe('c')
    expect(out[1]?.parent).toBe(out[0]?.id)
    const not = out[2]?.shape
    expect(not?.kind === 'boolean' && not.operands).toEqual([out[1]?.id])
    // Pasting next to the original renames the copy.
    expect(pasteInto(gates, null, () => `z${k++}`)?.[0]?.name).toBe('a (2)')
    // Pasted inside a population of the same name, the copy is renamed too.
    expect(pasteInto(gates, 'a', () => `y${k++}`)?.[0]?.name).toBe('a (2)')
    expect(booleanParent(gates, 'not', ['b'])).toBe('a')
    expect(booleanParent(gates, 'and', ['b', 'n'])).toBe('a')
    expect(booleanParent(gates, 'or', ['b', 'c'])).toBeNull()
  })
})

describe('gates outside the visible window', () => {
  const xr: [number, number] = [0, 100]
  const yr: [number, number] = [0, 100]
  const tri: Shape = {
    kind: 'polygon',
    points: [
      [150, 150],
      [180, 150],
      [160, 190],
    ],
  }
  it('knows when nothing of a gate is inside the window (open sides reach to infinity)', () => {
    expect(outsideView(tri, xr, yr)).toBe(true)
    expect(outsideView({ kind: 'rect', x: [-50, 10], y: [20, 30] }, xr, yr)).toBe(false)
    expect(outsideView({ kind: 'rect', x: [120, null], y: [null, 30] }, xr, yr)).toBe(true)
    expect(outsideView({ kind: 'rect', x: [null, 50], y: [null, -1] }, xr, yr)).toBe(true)
    expect(outsideView({ kind: 'range', x: [null, 20] }, xr, yr)).toBe(false)
    const ell: Shape = { kind: 'ellipse', cx: 110, cy: 50, a: 12, b: 2, angle: 0 }
    expect(outsideView(ell, xr, yr)).toBe(false)
    expect(outsideView({ ...ell, angle: Math.PI / 2 }, xr, yr)).toBe(true)
  })
  it('brings an off-view gate back along the axes where it is outside', () => {
    expect(intoViewOffset(tri, xr, yr)).toEqual([50 - 165, 50 - 170])
    expect(intoViewOffset({ kind: 'rect', x: [10, 20], y: [300, null] }, xr, yr)).toEqual([0, -250])
    expect(intoViewOffset({ kind: 'range', x: [-40, -20] }, xr, yr)).toEqual([80, 0])
  })
  it('widens the window to include a gate', () => {
    const v = viewIncluding(tri, xr, yr)
    expect(v.x[0]).toBe(0)
    expect(v.x[1]).toBeGreaterThan(180)
    expect(v.y[1]).toBeGreaterThan(190)
    expect(viewIncluding({ kind: 'rect', x: [10, null], y: [10, 20] }, xr, yr)).toEqual({
      x: [0, 100],
      y: [0, 100],
    })
  })
  it('clamps handle drags just past the edge and keeps a dragged body partly inside', () => {
    expect(clampToView([500, -500], xr, yr)).toEqual([102, -2])
    expect(clampToView([40, 60], xr, yr)).toEqual([40, 60])
    const sq: Shape = { kind: 'rect', x: [10, 30], y: [10, 30] }
    // Dragging far to the right stops with 5% of the window still covered.
    const to = clampBodyDrag(sq, [20, 20], [1000, 20], xr, yr)
    expect(to[0] - 20 + 10).toBeCloseTo(95)
    expect(to[1]).toBe(20)
    // Open sides never stop a drag on that side.
    const open: Shape = { kind: 'rect', x: [10, null], y: [null, null] }
    expect(clampBodyDrag(open, [0, 0], [-1000, 1000], xr, yr)).toEqual([-1000, 1000])
    expect(clampBodyDrag(open, [0, 0], [1000, 0], xr, yr)[0]).toBeCloseTo(85)
  })
  it('fills the default grid with the population and the ones under it, children first', () => {
    const gates = [
      g('a', null, { kind: 'rect', x: [0, 1], y: [0, 1] }),
      g('a1', 'a', { kind: 'rect', x: [0, 1], y: [0, 1] }),
      g('b', null, { kind: 'rect', x: [0, 1], y: [0, 1] }),
      g('a2', 'a', { kind: 'rect', x: [0, 1], y: [0, 1] }),
      g('a11', 'a1', { kind: 'rect', x: [0, 1], y: [0, 1] }),
      g('a12', 'a1', { kind: 'rect', x: [0, 1], y: [0, 1] }),
    ]
    expect(gridPops(gates, null)).toEqual([null, 'a', 'b', 'a1'])
    expect(gridPops(gates, 'a')).toEqual(['a', 'a1', 'a2', 'a11'])
    expect(gridPops(gates, 'b')).toEqual(['b'])
  })
})

describe('off-scale piles in densities', () => {
  it('caps clamped edge bins at their inward neighbour and leaves the rest', () => {
    // 3×3, row-major from the bottom row; a pile in the left column.
    const raw = [900, 2, 1, 800, 5, 1, 700, 3, 1]
    const out = capEdgePiles(raw, 3, 3, { clampedLow: true }, {})
    expect([...out]).toEqual([2, 2, 1, 5, 5, 1, 3, 3, 1])
    expect([...capEdgePiles(raw, 3, 3, {}, {})]).toEqual(raw)
    expect([...capEdgePiles([9, 9, 1, 1], 2, 2, {}, { clampedLow: true })]).toEqual([1, 1, 1, 1])
  })
})

describe('boolean gate placement', () => {
  const r: GateDoc['shape'] = { kind: 'rect', x: [0, 1], y: [0, 1] }
  const gates = {
    cd3: g('cd3', null, r),
    cd4: g('cd4', 'cd3', r),
    treg: g('treg', 'cd4', r),
    cd8: g('cd8', 'cd3', r),
  }
  it('puts an AND inside the outermost operand that contains the others', () => {
    expect(booleanParent(gates, 'and', ['cd4', 'treg'])).toBe('cd4')
    expect(booleanParent(gates, 'and', ['cd4', 'cd8'])).toBe('cd3')
    // AND NOT: the negated operand only bounds the scope through its parent.
    expect(booleanParent(gates, 'and', ['cd4', 'treg'], [false, true])).toBe('cd4')
    expect(booleanParent(gates, 'or', ['cd4', 'treg'])).toBe('cd3')
  })
})

describe('cluster populations', () => {
  it('a cluster leaf opens on the axes above the id column, else on markers', () => {
    const doc = newWorkspace()
    const som = { ...P(5, 'SOM', 'other'), min: 1, max: 7, p01: 1, p99: 7 }
    const s2 = { ...sample, params: [...sample.params, som] }
    reduce(doc, { type: 'addSample', sample: s2 })
    const G = DEFAULT_GROUP_ID
    const id = [{ param: 'SOM', transform: lin }]
    reduce(doc, {
      type: 'addGates',
      groupId: G,
      gates: [
        g('p', null, { kind: 'rect', x: [0, 1], y: [0, 1] }),
        g('c1', 'p', { kind: 'range', x: [0.5, 1.5] }, id),
        g('c2', 'p', { kind: 'range', x: [1.5, 2.5] }, id),
      ],
    })
    const grp = doc.groups[G]
    if (!grp) throw new Error('no group')
    // the analysed population still shows the id column with its cluster gates
    expect(resolveView(doc, s2, grp, 'p').x.param).toBe('SOM')
    // a cluster opens on the first two markers
    const leaf = resolveView(doc, s2, grp, 'c1')
    expect([leaf.x.param, leaf.y?.param]).toEqual(['CD3', 'CD4'])
    // or on a plot the user set above it (an embedding, say)
    grp.views.root = {
      x: { param: 'SSC-A', transform: lin },
      y: { param: 'CD3', transform: lin },
      kind: 'dot',
      xRange: null,
      yRange: null,
    }
    const l2 = resolveView(doc, s2, grp, 'c2')
    expect([l2.x.param, l2.y?.param]).toEqual(['SSC-A', 'CD3'])
  })
})

describe('numbers', () => {
  it('geometry values show thousands separators and read back with or without them', () => {
    expect(sig4Grouped(50480)).toBe((50480).toLocaleString())
    expect(sig4Grouped(123.456)).toBe('123.5')
    expect(parseNumber((110500).toLocaleString())).toBe(110500)
    expect(parseNumber('110500')).toBe(110500)
    expect(parseNumber('  ')).toBeNull()
    expect(parseNumber('abc')).toBeNaN()
  })
  it('stats use one plain format, no exponent for ordinary values', () => {
    expect(fmtNum(97952.4)).toBe((97952).toLocaleString())
    expect(fmtNum(101840)).toBe((101840).toLocaleString())
    expect(fmtNum(12.345)).toBe('12.35')
    expect(fmtNum(null)).toBe('–')
  })
})

describe('fitting to a population', () => {
  it('fits the 5th-99th percentiles with a margin, inside the default range', () => {
    const r = fitToSpread({ min: 20000, p5: 40000, p99: 90000, max: 140000 }, [0, 262144])
    expect(r).not.toBeNull()
    const [lo, hi] = r as [number, number]
    expect(lo).toBeLessThan(40000)
    expect(lo).toBeGreaterThanOrEqual(20000 - 5000)
    expect(hi).toBeGreaterThan(90000)
    expect(hi).toBeLessThan(120000)
  })
  it('is scale-aware (works in scale units) and gives up when the data fill the axis', () => {
    expect(fitToSpread({ min: 0.5, p5: 1.2, p99: 3.1, max: 3.6 }, [0, 4.5])).not.toBeNull()
    expect(fitToSpread({ min: 0, p5: 5000, p99: 250000, max: 262000 }, [0, 262144])).toBeNull()
    expect(fitToSpread({ min: 1, p5: 1, p99: 1, max: 1 }, [0, 10])).toBeNull()
    expect(fitToSpread({ min: null, p5: 1, p99: 2, max: 3 }, [0, 10])).toBeNull()
  })
})

describe('open-ended gates', () => {
  // 0..100 on both axes over a 200 px box at (50, 10)
  const m = {
    box: { x: 50, y: 10, w: 200, h: 200 },
    xr: [0, 100] as [number, number],
    yr: [0, 100] as [number, number],
    px: (v: number) => 50 + v * 2,
    py: (v: number) => 210 - v * 2,
  }
  it('a side drawn to (or past) the frame becomes infinite', () => {
    const all = ['w', 'e', 's', 'n'] as const
    expect(openAtEdges({ kind: 'rect', x: [0.5, 40], y: [-3, 99.2] }, m, all)).toEqual({
      kind: 'rect',
      x: [null, 40],
      y: [null, null],
    })
    expect(openAtEdges({ kind: 'rect', x: [5, 40], y: [5, 60] }, m, all)).toEqual({
      kind: 'rect',
      x: [5, 40],
      y: [5, 60],
    })
    expect(openAtEdges({ kind: 'range', x: [-10, 120] }, m, all)).toEqual({
      kind: 'range',
      x: [null, null],
    })
  })
  it('only the dragged sides open, and an open side dragged in gets a value again', () => {
    const r = {
      kind: 'rect' as const,
      x: [-50, 40] as [number, number],
      y: [5, 60] as [number, number],
    }
    // the east side was dragged: the west side, off-view after a zoom, stays finite
    expect(openAtEdges(r, m, sidesOfHit({ part: 'side', which: 'e' }))).toEqual(r)
    expect(sidesOfHit({ part: 'corner', which: 'll' })).toEqual(['w', 's'])
    expect(sidesOfHit({ part: 'bound', which: 'hi' })).toEqual(['e'])
    const open = {
      kind: 'rect' as const,
      x: [null, 40] as [null, number],
      y: [5, 60] as [number, number],
    }
    expect(closeSides(open, m, ['w'])).toEqual({ kind: 'rect', x: [0, 40], y: [5, 60] })
    expect(closeSides(open, m, ['e'])).toEqual(open)
  })
})
