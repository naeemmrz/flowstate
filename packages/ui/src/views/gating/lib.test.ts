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
  chainGates,
  defaultView,
  fittedRange,
  fmtPct,
  gatesOnPlot,
  nextGateName,
  treeRows,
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
