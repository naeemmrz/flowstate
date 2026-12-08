import { pointInPolygon } from '@flowstate/plot-engine'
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
  beyondAxis,
  booleanParent,
  capEdgePiles,
  chainGates,
  checkName,
  clampBodyDrag,
  clampToView,
  cleanName,
  closePolygon,
  closeSides,
  copyGates,
  defaultView,
  ellipseCrossesAxis,
  extendPolygon,
  FAR,
  firstPasted,
  fitToSpread,
  fittedRange,
  fmtNum,
  fmtPct,
  fmtSpanValue,
  gatesMissingParams,
  gatesOnPlot,
  gridMedian,
  gridPops,
  gridSplit,
  histValley,
  intoViewOffset,
  isFar,
  isToolKeyOverAutoName,
  keyboardMagnetic,
  mergeSpreads,
  nextGateName,
  numberChanges,
  numberProblem,
  openAtEdges,
  opensAt,
  outsideView,
  parseNumber,
  pasteInto,
  plotLacking,
  polygonOpenStretches,
  quadNames,
  resolveView,
  sidesOfHit,
  sig4,
  sig4Grouped,
  stainMarker,
  treeRows,
  unmapCommand,
  viewIncluding,
  withAxisValues,
} from './lib'
import { parseVertices } from './NewGateDialog'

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

describe('mass cytometry default plot', () => {
  it('opens on the first two marker channels, never Cell_length or DNA', () => {
    const S = (index: number, name: string, stain: string | null, kind: ParamInfo['kind']) => ({
      ...P(index, name, kind),
      stain,
    })
    const cy: SampleDoc = {
      ...sample,
      id: 'cy',
      params: [
        S(1, 'Time', null, 'time'),
        S(2, 'Event_length', 'Event_length', 'scatter'),
        S(3, 'Ce140Di', '140Ce_Beads', 'fluor'),
        S(4, 'Ir191Di', '191Ir_DNA1', 'fluor'),
        S(5, 'Pt195Di', '195Pt_cisplatin', 'fluor'),
        S(6, 'Nd142Di', null, 'fluor'),
        S(7, 'Nd143Di', '143Nd_CD3', 'fluor'),
        S(8, 'Nd144Di', '144Nd_CD4', 'fluor'),
        S(9, 'Center', 'Center', 'fluor'),
      ],
    }
    const doc = newWorkspace()
    reduce(doc, { type: 'addSample', sample: cy })
    const root = defaultView(doc, cy, null)
    expect([root.x.param, root.y?.param]).toEqual(['Nd143Di', 'Nd144Di'])
    // a file with FSC / SSC keeps scatter
    expect(defaultView(doc, sample, null).x.param).toBe('FSC-A')
  })
  it('falls back to the usual choice with fewer than two markers', () => {
    const cy: SampleDoc = {
      ...sample,
      id: 'cy2',
      params: [P(1, 'Event_length', 'scatter'), { ...P(2, 'Nd143Di', 'fluor'), stain: 'CD3' }],
    }
    const doc = newWorkspace()
    reduce(doc, { type: 'addSample', sample: cy })
    expect(defaultView(doc, cy, null).x.param).toBe('Event_length')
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
    expect(fmtPct(81_127, 81_135)).toBe('99.99%')
    expect(fmtPct(5, 5)).toBe('100%')
    expect(fmtPct(0, 100)).toBe('0%')
    expect(fmtPct(2, 42_906)).toBe('0.0047%')
    expect(fmtPct(1, 1e8)).toBe('<0.0001%')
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
  it('keeps "/" out of names and leaves "All events" to the root', () => {
    expect(cleanName('CD4/CD8')).toBe('CD4∕CD8')
    expect(cleanName(' all events ')).toBe('All events (2)')
    const gates = { a: g('a', null, { kind: 'rect', x: [0, 1], y: [0, 1] }) }
    expect(checkName(gates, 'a', 'a/b')).toEqual({
      name: 'a∕b',
      message: '“/” separates populations in paths; used “a∕b”',
    })
    expect(checkName(gates, 'a', 'All events')).toEqual({
      name: 'All events (2)',
      message: '“All events” is the name of the whole sample; used “All events (2)”',
    })
  })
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
    // A sibling's name is refused (two populations would share one path): nothing is renamed.
    expect(checkName(gates, 'a', 'b')).toEqual({
      name: null,
      message: 'Another population here is already called “b”; kept “a”',
    })
    expect(checkName(gates, 'a', 'T cells')).toEqual({ name: 'T cells', message: null })
    // The same name under another parent is allowed, with a note.
    const tree = { ...gates, c: g('c', 'b', { kind: 'rect', x: [0, 1], y: [0, 1] }) }
    expect(checkName(tree, 'c', 'a')).toEqual({
      name: 'a',
      message: 'Another population is also called “a”',
    })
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
    // The top gate's name is unique in the whole tree; its children keep theirs (new path).
    expect(out.map((x) => x.name)).toEqual(['a (2)', 'b', 'n'])
    expect(out[0]?.parent).toBe('c')
    expect(out[1]?.parent).toBe(out[0]?.id)
    const not = out[2]?.shape
    expect(not?.kind === 'boolean' && not.operands).toEqual([out[1]?.id])
    // Pasting next to the original renames the copy.
    expect(pasteInto(gates, null, () => `z${k++}`)?.[0]?.name).toBe('a (2)')
    // Pasted inside a population of the same name, the copy is renamed too.
    expect(pasteInto(gates, 'a', () => `y${k++}`)?.[0]?.name).toBe('a (2)')
    // Pasted under another parent, the copy is still renamed (b already exists under a).
    copyGates(gates, 'b')
    expect(pasteInto(gates, 'c', () => `x${k++}`)?.[0]?.name).toBe('b (2)')
    expect(
      pasteInto(
        {
          ...gates,
          b2: { ...g('b2', 'c', { kind: 'rect', x: [0, 1], y: [0, 1] }), name: 'b (2)' },
        },
        'c',
        () => `w${k++}`,
      )?.[0]?.name,
    ).toBe('b (3)')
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
  it('both ends of a span read in one style', () => {
    expect(fmtSpanValue(959.1, 258_612)).toBe('959')
    expect(fmtSpanValue(258_612, 959.1)).toBe('258,600')
    expect(fmtSpanValue(-110.8746, 262_144)).toBe('-111')
    expect(fmtSpanValue(262_144, -110.8746)).toBe('262,100')
    expect(fmtSpanValue(262_144, -110.8746, 6)).toBe('262,144')
    expect(fmtSpanValue(-110.8746, 262_144, 6)).toBe('-111')
    expect(fmtSpanValue(0.46, 1.234)).toBe('0.460')
    expect(fmtSpanValue(1.234, 0.46)).toBe('1.234')
    // no trailing zeros neither end needs: a typed 3 reads 3, not 3.000
    expect(fmtSpanValue(3, 9)).toBe('3')
    expect(fmtSpanValue(9, 3)).toBe('9')
    expect(fmtSpanValue(0.5, 9)).toBe('0.5')
    expect(fmtSpanValue(9, 0.5)).toBe('9.0')
    expect(fmtSpanValue(-0.0001, 5000)).toBe('0')
    expect(fmtSpanValue(0, 0)).toBe('0')
    expect(fmtSpanValue(null, 5)).toBe('')
    // alone: four significant digits, as sig4Grouped
    expect(fmtSpanValue(50480)).toBe(sig4Grouped(50480))
    expect(fmtSpanValue(123.456)).toBe('123.5')
    expect(parseNumber(fmtSpanValue(258_612, 959.1))).toBe(258_600)
  })
  it('geometry values show thousands separators and read back with or without them', () => {
    expect(sig4Grouped(50480)).toBe((50480).toLocaleString())
    expect(sig4Grouped(123.456)).toBe('123.5')
    expect(parseNumber((110500).toLocaleString())).toBe(110500)
    expect(parseNumber('110500')).toBe(110500)
    expect(parseNumber('  ')).toBeNull()
    expect(parseNumber('abc')).toBeNaN()
  })
  it('never joins a typed number onto a grouped one (b4-regress-F1)', () => {
    const en = (t: string) => parseNumber(t, ',', '.')
    expect(en('221,500')).toBe(221500)
    expect(en('221,500200000')).toBeNaN()
    expect(en('221500200000')).toBe(221500200000)
    expect(en('1,234.5')).toBe(1234.5)
    expect(en('-2,000')).toBe(-2000)
    expect(en('12,34')).toBeNaN()
    expect(en('1e5')).toBe(100000)
    expect(en('2.215e+11')).toBe(2.215e11)
    expect(en('1.2.3')).toBeNaN()
    expect(en('0x10')).toBeNaN()
    expect(en('Infinity')).toBeNaN()
    // German style: "." groups, "," is the decimal point.
    expect(parseNumber('1234,5', '.', ',')).toBe(1234.5)
  })
  it('range-checks typed geometry against the parameter range', () => {
    const r: [number, number] = [0, 262144]
    expect(numberProblem('200000', r, true)).toBeNull()
    expect(numberProblem('', r, true)).toBeNull()
    expect(numberProblem('', r, false)).toBe('Enter a number')
    expect(numberProblem('221500200000', r, true)).toMatch(
      /^Outside the accepted range \(-131,100 to 393,200: /,
    )
    expect(numberProblem('-5', r, true)).toBeNull()
    expect(numberProblem('262145', r, true)).toBeNull()
    expect(numberProblem('-500000', r, true)).toMatch(/^Outside/)
    expect(numberProblem('221,500200000', r, true)).toMatch(/^Not a number/)
    expect(numberProblem('1e9', null, true)).toBeNull()
    // the band is the range plus half its width each side, the same above and below
    expect(numberProblem('393000', r, true)).toBeNull()
    expect(numberProblem('-131000', r, true)).toBeNull()
    expect(numberProblem('393300', r, true)).toMatch(/^Outside/)
    expect(numberProblem('-131200', r, true)).toMatch(/^Outside/)
  })
  it('a tool key over a fresh default name is not typing', () => {
    const ev = (key: string, from = 0, to = 6, value = 'Gate 1') => ({
      key,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      currentTarget: { value, selectionStart: from, selectionEnd: to },
    })
    expect(isToolKeyOverAutoName(ev('p'), 'Gate 1')).toBe(true)
    expect(isToolKeyOverAutoName(ev('P'), 'Gate 1')).toBe(false)
    expect(isToolKeyOverAutoName(ev('x'), 'Gate 1')).toBe(false)
    expect(isToolKeyOverAutoName(ev('p', 6, 6), 'Gate 1')).toBe(false)
    expect(isToolKeyOverAutoName(ev('p', 0, 7, 'Gate 1x'), 'Gate 1x')).toBe(false)
    expect(isToolKeyOverAutoName(ev('p', 0, 8, 'Plasma'), 'Plasma')).toBe(false)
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
  it('keeps negatives on a linear axis (never clamps at 0)', () => {
    const r = fitToSpread({ min: -3000, p5: -500, p99: 9000, max: 20000 }, [0, 262144])
    expect(r).not.toBeNull()
    expect((r as [number, number])[0]).toBeLessThan(-500)
    expect((r as [number, number])[0]).toBeGreaterThanOrEqual(-3000 - 1000)
  })
  it('fits over every sample of the group: the widest spread (b4-power-13)', () => {
    expect(
      mergeSpreads([
        { min: 10, p5: 20, p99: 80, max: 90 },
        null,
        { min: 5, p5: 30, p99: 95, max: 99 },
      ]),
    ).toEqual({ min: 5, p5: 20, p99: 95, max: 99 })
    expect(mergeSpreads([null, { min: null, p5: 1, p99: 2, max: 3 }])).toBeNull()
  })
  it('fits a derived axis to all its events, negatives included (b4-regress-A2)', () => {
    // A gate on U_1 spanning -9.53..4.71, on an embedding whose values run -10..16.
    const r = fitToSpread({ min: -9.53, p5: -9.1, p99: 4.5, max: 4.71 }, [-11.3, 17.3], true)
    expect(r).not.toBeNull()
    const [lo, hi] = r as [number, number]
    expect(lo).toBeLessThan(-9.53)
    expect(hi).toBeGreaterThan(4.71)
    expect(lo).toBeGreaterThanOrEqual(-11)
    expect(hi).toBeLessThanOrEqual(6)
  })
})

describe('open-ended gates', () => {
  // 0..100 visible on both axes over a 200 px box at (50, 10): 0.5 units per px, snap zone 1.5 px (0.75 units) inside the frame
  const m = {
    box: { x: 50, y: 10, w: 200, h: 200 },
    xr: [0, 100] as [number, number],
    yr: [0, 100] as [number, number],
    px: (v: number) => 50 + v * 2,
    py: (v: number) => 210 - v * 2,
  }
  const full = { x: [0, 100] as [number, number], y: [0, 100] as [number, number] }
  const all = ['w', 'e', 's', 'n'] as const
  it('a side on the plot frame at the full extent, or past it, becomes infinite', () => {
    expect(openAtEdges({ kind: 'rect', x: [0.5, 40], y: [-3, 99.5] }, m, full, all)).toEqual({
      kind: 'rect',
      x: [null, 40],
      y: [null, null],
    })
    expect(openAtEdges({ kind: 'rect', x: [5, 40], y: [5, 60] }, m, full, all)).toEqual({
      kind: 'rect',
      x: [5, 40],
      y: [5, 60],
    })
    // touching the axis line a few pixels from the frame edge does not open it
    expect(openAtEdges({ kind: 'rect', x: [2, 40], y: [1.5, 60] }, m, full, all)).toEqual({
      kind: 'rect',
      x: [2, 40],
      y: [1.5, 60],
    })
    expect(openAtEdges({ kind: 'range', x: [-10, 120] }, m, full, all)).toEqual({
      kind: 'range',
      x: [null, null],
    })
  })
  it('within 1.5 px of the frame edge at the full extent opens, 2.5 px does not (b3-flow-1)', () => {
    expect(opensAt('w', 0.7, m, full)).toBe(true)
    expect(opensAt('w', 1.3, m, full)).toBe(false)
    expect(opensAt('s', 0.7, m, full)).toBe(true)
    expect(opensAt('n', 99.3, m, full)).toBe(true)
    expect(opensAt('n', 98.7, m, full)).toBe(false)
    // released in the axis margin (20 px outside the frame)
    expect(opensAt('w', -10, m, full)).toBe(true)
  })
  it('the edge of a zoomed view is not the scale limit (b4-regress-N2 ZoomEdge)', () => {
    // FSC-A / SSC-A zoomed in: 50K..150K shown of a 0..262,144 scale.
    const zm = {
      box: m.box,
      xr: [50000, 150000] as [number, number],
      yr: [50000, 150000] as [number, number],
      px: (v: number) => 50 + ((v - 50000) / 100000) * 200,
      py: (v: number) => 210 - ((v - 50000) / 100000) * 200,
    }
    const scale = { x: [0, 262144] as [number, number], y: [0, 262144] as [number, number] }
    // Dragged from the centre to 2 px inside the top-right corner: the gate ends there.
    const corner = 150000 - 2 * 500
    const drawn = {
      kind: 'rect' as const,
      x: [100000, corner] as [number, number],
      y: [100000, corner] as [number, number],
    }
    expect(openAtEdges(drawn, zm, scale, all)).toEqual(drawn)
    // Dragged past the zoomed frame: the side follows the pointer, still finite.
    const past = {
      kind: 'rect' as const,
      x: [100000, 165000] as [number, number],
      y: [100000, 160000] as [number, number],
    }
    expect(openAtEdges(past, zm, scale, all)).toEqual(past)
    // Even past the scale's own limit: the zoomed frame does not reach it, so nothing opens.
    const far = {
      kind: 'rect' as const,
      x: [100000, 300000] as [number, number],
      y: [100000, 120000] as [number, number],
    }
    expect(openAtEdges(far, zm, scale, all)).toEqual(far)
    // A fitted root view (0..190K of 262K): its right edge is not the limit either.
    const fit = {
      ...zm,
      xr: [0, 190000] as [number, number],
      px: (v: number) => 50 + (v / 190000) * 200,
    }
    expect(opensAt('e', 189000, fit, scale)).toBe(false)
    expect(opensAt('w', 500, fit, scale)).toBe(true)
  })
  it('only the dragged sides open, and an open side dragged in gets a value again', () => {
    const r = {
      kind: 'rect' as const,
      x: [-50, 40] as [number, number],
      y: [5, 60] as [number, number],
    }
    // the east side was dragged: the west side, past the limit, is left as it is
    expect(openAtEdges(r, m, full, sidesOfHit({ part: 'side', which: 'e' }))).toEqual(r)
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
  it('a polygon reaching the limit runs on beyond it, keeping its shape on the plot', () => {
    const tri: [number, number][] = [
      [20, 20],
      [99.5, 50],
      [20, 80],
    ]
    const ext = extendPolygon(tri, m, full)
    expect(ext.some((p) => p[0] === FAR)).toBe(true)
    // events piled beyond the right edge, between the two edges, are now inside
    expect(pointInPolygon([1e6, 50], ext)).toBe(true)
    expect(pointInPolygon([1e6, 90], ext)).toBe(false)
    // the part on the plot is unchanged
    for (const p of [
      [50, 50],
      [30, 25],
      [60, 30],
      [80, 70],
    ] as [number, number][])
      expect(pointInPolygon(p, ext)).toBe(pointInPolygon(p, tri))
    // one open stretch, out of the east side, between the two cut points
    const st = polygonOpenStretches(ext)
    expect(st.map((x) => x.side)).toEqual(['e'])
    expect(isFar(st[0]?.a[0] as number) || isFar(st[0]?.b[0] as number)).toBe(false)
    expect(polygonOpenStretches(tri)).toEqual([])
    // closed again: no far vertex, the cut moved inside the limit, and it stays closed
    const closed = closePolygon(ext, full)
    expect(closed.some((p) => isFar(p[0]) || isFar(p[1]))).toBe(false)
    expect(Math.max(...closed.map((p) => p[0]))).toBeLessThan(100)
    expect(extendPolygon(closed, m, full)).toEqual(closed)
    // already extended: same shape again
    const again = extendPolygon(ext, m, full)
    expect(again.length).toBe(ext.length)
    // inside the plot: untouched
    const inner: [number, number][] = [
      [20, 20],
      [60, 50],
      [20, 80],
    ]
    expect(extendPolygon(inner, m, full)).toEqual(inner)
    // a corner vertex (bottom-left) opens both ways
    const corner = extendPolygon(
      [
        [0.5, 0.5],
        [50, 10],
        [10, 50],
      ],
      m,
      full,
    )
    expect(pointInPolygon([-1e6, -1e6], corner)).toBe(true)
    expect(pointInPolygon([-1e6, 0.2], corner)).toBe(true)
    expect(pointInPolygon([30, 20], corner)).toBe(true)
    expect(pointInPolygon([60, 60], corner)).toBe(false)
    // open round the corner: a stretch along each side, and closing keeps the corner
    expect(
      polygonOpenStretches(corner)
        .map((s) => s.side)
        .sort(),
    ).toEqual(['s', 'w'])
    const closedTri = closePolygon(corner, full)
    expect(closedTri.some((p) => isFar(p[0]) || isFar(p[1]))).toBe(false)
    expect(pointInPolygon([1.2, 1.2], closedTri)).toBe(true) // the corner is kept
    expect(pointInPolygon([30, 20], closedTri)).toBe(true)
    expect(pointInPolygon([5, 5], closedTri)).toBe(true)
    // a rectangle drawn into the bottom-left corner closes to four corners, same events
    const rect = extendPolygon(
      [
        [0.5, 0.5],
        [0.5, 40],
        [60, 40],
        [60, 0.5],
      ],
      m,
      full,
    )
    expect(polygonOpenStretches(rect).length).toBe(2)
    for (const s of polygonOpenStretches(rect))
      expect(s.a[0] === s.b[0] || s.a[1] === s.b[1]).toBe(true) // along a side, not diagonal
    const box = closePolygon(rect, full)
    expect(box.length).toBe(4)
    for (const p of [
      [3, 3],
      [3, 38],
      [58, 3],
      [30, 20],
    ] as [number, number][])
      expect(pointInPolygon(p, box)).toBe(true)
    expect(extendPolygon(box, m, full)).toEqual(box)
  })
  it('notes an ellipse that crosses the axis limit', () => {
    const e = { kind: 'ellipse' as const, cx: 95, cy: 50, a: 10, b: 5, angle: 0 }
    expect(ellipseCrossesAxis(e, full)).toBe(true)
    expect(ellipseCrossesAxis({ ...e, cx: 50 }, full)).toBe(false)
  })
})

describe('beyondAxis', () => {
  it('counts events past the scale limits that the view does not show, side by side', () => {
    const pts = [
      -0.3,
      0.5, // left of the axis
      -0.05,
      0.5, // left of the axis but inside a view that runs past it
      0.5,
      0.5,
      0.5,
      1.2, // above
      1.1,
      -0.2, // right and below
      Number.NaN,
      0.5,
    ]
    const b = beyondAxis(pts, { x: [0, 1], y: [0, 1] }, { x: [-0.1, 1], y: [0, 1] })
    expect(b).toEqual({ left: 1, right: 1, bottom: 1, top: 1, finite: 5 })
    // a zoomed view inside the axis: only what lies beyond the axis itself counts
    expect(beyondAxis(pts, { x: [0, 1], y: [0, 1] }, { x: [0.4, 0.6], y: [0.4, 0.6] }).left).toBe(2)
    // no extent known on an axis: nothing is beyond it
    expect(beyondAxis(pts, { x: [0, 1], y: null }, { x: [0, 1], y: [0, 1] }).top).toBe(0)
  })
})

describe('quadNames', () => {
  it('names quadrants by phenotype, stain first, "-A" stripped', () => {
    expect(quadNames({ name: 'CD4-A', stain: null }, { name: 'B710-A', stain: 'CD8' })).toEqual([
      'CD4− CD8+',
      'CD4+ CD8+',
      'CD4+ CD8−',
      'CD4− CD8−',
    ])
    expect(quadNames('FITC-A', 'PE-A', true)[0]).toBe('Q1: FITC− PE+')
    expect(
      quadNames('CD8 PerCP-Cy55 FLR-A', 'CD4 PE-Cy7 FLR-A').map((n) => n.replace(/−/g, '-')),
    ).toEqual(['CD8- CD4+', 'CD8+ CD4+', 'CD8+ CD4-', 'CD8- CD4-'])
  })

  it('takes the marker out of stains that also name the fluorochrome (Attune and others)', () => {
    expect(
      quadNames(
        { name: 'YL1-A', stain: 'Helios-PE-A' },
        { name: 'RL1-A', stain: 'FoxP3-Alexa Fluor™ 647-A' },
      )[1],
    ).toBe('Helios+ FoxP3+')
    const cases: [string, string][] = [
      ['CD4-PerCP-Cy5.5-A', 'CD4'],
      ['CD25-PE-Cy7-A', 'CD25'],
      ['CD127-Brilliant Violet 421-A', 'CD127'],
      ['CD8-Brilliant Violet 711-A', 'CD8'],
      ['LD-Fixable Near IR-A', 'LD'],
      ['LINE-EGFP-A', 'LINE'],
      ['HLA-DR-PE', 'HLA-DR'],
      ['IL-17A APC', 'IL-17A'],
      ['CD45RA BUV395', 'CD45RA'],
      ['PD-1-BV421', 'PD-1'],
      ['PE-A', 'PE'],
      ['HLA-DR', 'HLA-DR'],
      ['CD3', 'CD3'],
      ['Ki-67', 'Ki-67'],
    ]
    for (const [stain, marker] of cases) expect(stainMarker(stain)).toBe(marker)
  })
})

describe('gatesMissingParams', () => {
  it('flags gates on a missing parameter and the gates below them', () => {
    const dim = (param: string) => ({ param, transform: { type: 'linear' as const } })
    const g = (id: string, parent: string | null, param: string): GateDoc =>
      ({
        id,
        name: id,
        parent,
        dims: [dim(param)],
        shape: { kind: 'range', x: [0, 1] },
      }) as unknown as GateDoc
    const sample = { params: [{ name: 'A' }] } as unknown as SampleDoc
    const m = gatesMissingParams([g('a', null, 'A'), g('b', 'a', 'B'), g('c', 'b', 'A')], sample)
    expect(m.has('a')).toBe(false)
    expect(m.get('b')).toEqual(['B'])
    expect(m.get('c')).toEqual(['B'])
    // a mapped channel counts as present
    const mapped = {
      params: [{ name: 'A' }, { name: 'X' }],
      paramMap: { B: 'X' },
    } as unknown as SampleDoc
    expect(
      gatesMissingParams([g('a', null, 'A'), g('b', 'a', 'B'), g('c', 'b', 'A')], mapped).size,
    ).toBe(0)
    // views and gates made on the mapped sample keep the group's own parameter name
    const view = { kind: 'density', x: dim('X'), y: dim('A'), xRange: null, yRange: null }
    const sv = unmapCommand(mapped, { type: 'setView', groupId: 'g', popKey: 'p', view })
    expect([sv.view.x.param, sv.view.y.param]).toEqual(['B', 'A'])
    const ag = unmapCommand(mapped, { type: 'addGate', groupId: 'g', gate: g('d', null, 'X') })
    expect(ag.gate.dims[0]?.param).toBe('B')
    const other = { type: 'renameGroup', groupId: 'g', name: 'X' }
    expect(unmapCommand(mapped, other)).toBe(other)
    expect(unmapCommand(sample, sv)).toBe(sv)
  })
})

describe('number field commit rules', () => {
  it('commits what equals the 4-digit display but not the stored value', () => {
    // stored 78643.18, shown "78640": retyping 78640 must snap the bound
    expect(numberChanges(true, 78640, 78643.18279569893)).toBe(true)
    expect(numberChanges(true, 78643.18279569893, 78643.18279569893)).toBe(false)
    expect(numberChanges(false, 78640, 78643.18)).toBe(false)
    expect(numberChanges(true, null, null)).toBe(false)
    expect(numberChanges(true, null, 5)).toBe(true)
    expect(numberChanges(true, 5, undefined)).toBe(true)
  })
  it('takes the first cell of a pasted spreadsheet row or column', () => {
    expect(firstPasted('1\t2')).toEqual({ text: '1', multi: true })
    expect(firstPasted('12\n13\n')).toEqual({ text: '12', multi: true })
    expect(firstPasted('1\r\n2')).toEqual({ text: '1', multi: true })
    expect(firstPasted('12,500')).toEqual({ text: '12,500', multi: false })
  })
  it('keeps the clear errors for decimal commas', () => {
    expect(parseNumber('1,5', ',', '.')).toBeNaN()
    expect(parseNumber('1.234,5', ',', '.')).toBeNaN()
  })
})

describe('plotLacking', () => {
  it('lists every parameter a plot cannot read: the gates\u2019 and both axes\u2019', () => {
    const sample = {
      params: [{ name: 'FSC-A' }],
      paramMap: undefined,
    } as never
    expect(plotLacking(sample, ['A'], ['CD4', 'CD8', 'FSC-A', null])).toEqual(['A', 'CD4', 'CD8'])
    expect(plotLacking(sample, undefined, ['FSC-A'])).toEqual([])
  })
})

describe('keyboard gates', () => {
  it('a quadrant made with Enter is centred on the median of the plotted events', () => {
    // 4 x 2 grid over [0, 4] x [0, 2]: most events in the third column, top row
    const data = [0, 0, 1, 0, 0, 1, 8, 1]
    expect(gridMedian({ data, nx: 4, ny: 2, xr: [0, 4], yr: [0, 2] })).toEqual([2.5, 1.5])
    expect(gridMedian({ data: [0, 0], nx: 2, ny: 1, xr: [0, 1], yr: [0, 1] })).toBeNull()
  })
  // two populations on a 64 x 64 grid over [0, 64]: a dense small blob low-left (CD3− CD4−) and a
  // broad cloud up-right (CD3+ CD4+), plus a thin dense band along the bottom (CD3+ CD4−)
  const twoPops = () => {
    const n = 64
    const data = new Float64Array(n * n)
    const add = (cx: number, cy: number, sx: number, sy: number, k: number) => {
      for (let iy = 0; iy < n; iy++)
        for (let ix = 0; ix < n; ix++)
          data[iy * n + ix] =
            (data[iy * n + ix] ?? 0) +
            k * Math.exp(-(((ix - cx) / sx) ** 2 + ((iy - cy) / sy) ** 2) / 2)
    }
    add(10, 8, 2, 2, 400)
    add(44, 44, 7, 7, 60)
    add(40, 8, 10, 1.2, 80)
    return { data, nx: n, ny: n, xr: [0, 64] as [number, number], yr: [0, 64] as [number, number] }
  }
  it('a quadrant made with Enter sits in the dips between the populations', () => {
    const g = twoPops()
    const c = gridSplit(g)
    const med = gridMedian(g)
    // between the blob/band (8 high) and the cloud (44 high); between the blob (10) and the rest
    expect(c?.[1]).toBeGreaterThan(14)
    expect(c?.[1]).toBeLessThan(38)
    expect(c?.[0]).toBeGreaterThan(13)
    expect(c?.[0]).toBeLessThan(30)
    expect(c).not.toEqual(med)
    // one population: no dip, the median
    expect(histValley([0, 1, 3, 8, 12, 8, 3, 1, 0, 0, 0, 0])).toBeNull()
    const one = { data: [0, 0, 0, 0, 5, 0, 0, 0, 0], nx: 3, ny: 3, xr: [0, 3], yr: [0, 3] }
    expect(gridSplit(one as never)).toEqual(gridMedian(one as never))
  })
  it('a magnetic gate made with Enter wraps the densest population at a usable size', () => {
    const g = twoPops()
    const s = keyboardMagnetic(g)
    expect(s?.kind).toBe('polygon')
    const pts = s?.points ?? []
    const xs = pts.map((p) => p[0])
    const ys = pts.map((p) => p[1])
    // round the blob at (10.5, 8.5), not the band or the cloud
    expect(Math.min(...xs)).toBeLessThan(10)
    expect(Math.max(...xs)).toBeGreaterThan(11)
    expect(Math.max(...xs)).toBeLessThan(32)
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThanOrEqual(64 / 12)
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThanOrEqual(64 / 12)
    expect(
      keyboardMagnetic({ data: [0, 0, 0, 0], nx: 2, ny: 2, xr: [0, 1], yr: [0, 1] }),
    ).toBeNull()
  })
  it('reads typed polygon vertices one per line', () => {
    expect(parseVertices('50000, 20000\n150,000\t2e4\n\n1 2')).toBeNull()
    expect(parseVertices('50000, 20000\n150000\t2e4\n1 2\n')).toEqual([
      [50000, 20000],
      [150000, 20000],
      [1, 2],
    ])
    expect(parseVertices('1, 2, 3')).toBeNull()
  })
})

describe('Fit and Pan', () => {
  it('Fit leaves far outliers off and keeps stragglers close to the rest', async () => {
    const { robustFit } = await import('./lib')
    // bulk 0..1000, one event at 1e6: the plot is not squashed to hold it
    const far = robustFit([{ min: -2, lo: 0, hi: 1000, max: 1e6 }]) as [number, number]
    expect(far[1]).toBeCloseTo(1000 + 1002 * 0.04)
    expect(far[0]).toBeCloseTo(-2 - 1002 * 0.04)
    // the highest event just past the 99.9th percentile stays on
    const near = robustFit([{ min: 0, lo: 1, hi: 1000, max: 1050 }]) as [number, number]
    expect(near[1]).toBeCloseTo(1050 + 1050 * 0.04)
    // several samples: the widest bulk, each one's own outliers judged against it
    const two = robustFit([
      { min: 0, lo: 0, hi: 500, max: 520 },
      { min: 0, lo: 0, hi: 1000, max: 5e5 },
    ]) as [number, number]
    expect(two[1]).toBeCloseTo(1000 + 1000 * 0.04)
    // one value nearly everywhere: the extremes decide
    expect(robustFit([{ min: 0, lo: 5, hi: 5, max: 10 }])).toEqual([-0.4, 10.4])
    expect(robustFit([{ min: 5, lo: 5, hi: 5, max: 5 }])).toBeNull()
    expect(robustFit([null, { min: null, lo: 1, hi: 2, max: 3 }])).toBeNull()
  })

  it('Fit pressed again covers every event', async () => {
    const { fullFit, sameWindow } = await import('./lib')
    expect(fullFit([{ min: 0, lo: 1, hi: 9, max: 100 }, null])).toEqual([-4, 104])
    expect(fullFit([{ min: 3, lo: 3, hi: 3, max: 3 }])).toBeNull()
    expect(sameWindow([0, 100], [0, 100.00001])).toBe(true)
    expect(sameWindow([0, 100], [0, 101])).toBe(false)
    expect(sameWindow(null, undefined)).toBe(true)
    expect(sameWindow(null, [0, 1])).toBe(false)
  })

  it('Pan moves the view with the pointer', async () => {
    const { panRange } = await import('./lib')
    // dragging 100 px right on a 400 px plot of 0..1000 shows 250 less: -250..750
    const r = panRange([0, 1000], [0, 100], 100, 0, 400, 300)
    expect(r.x).toEqual([-250, 750])
    expect(r.y).toEqual([0, 100])
    // dragging down shows higher values (y grows upwards)
    expect(panRange([0, 1000], [0, 300], 0, 30, 400, 300).y).toEqual([30, 330])
    expect(panRange([0, 10], [0, 10], 5, 5, 0, 0)).toEqual({ x: [0, 10], y: [0, 10] })
  })
})
