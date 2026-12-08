import type { Shape } from '@flowstate/schemas'
import {
  DEFAULT_GROUP_ID,
  type GateDoc,
  newWorkspace,
  reduce,
  type SampleDoc,
} from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import {
  checkPair,
  compareCounts,
  describeCheck,
  droppedGroups,
  FLOWJO_GROUPS_TAG,
  flowjoCount,
  groupNameOf,
  groupQuadrants,
  identityMismatch,
  matchAll,
  planImport,
  sortRows,
  type VerifyRow,
  verificationCsv,
} from './convert'
import type { ImportedGate, ImportedSample, ImportedWorkspace } from './types'

const lin = { type: 'linear' } as const
const dims = [
  { param: 'FSC-A', transform: lin },
  { param: 'SSC-A', transform: lin },
]
const rect = (id: string, name: string, parent: string | null, x0: number): ImportedGate => ({
  gate: { id, name, parent, dims, shape: { kind: 'rect', x: [x0, 10], y: [0, 10] } },
  path: parent ? `Cells/${name}` : name,
  owning_group: null,
  expected_count: null,
})
const sample = (name: string, x0: number, groups: string[], idp = ''): ImportedSample => {
  const cells = rect(`${idp}c`, 'Cells', null, 0)
  const live = rect(`${idp}l`, 'Live', `${idp}c`, x0)
  const not: ImportedGate = {
    gate: {
      id: `${idp}n`,
      name: 'NotLive',
      parent: `${idp}c`,
      dims: [],
      shape: { kind: 'boolean', op: 'not', operands: [`${idp}l`] },
    },
    path: 'Cells/NotLive',
    owning_group: null,
    expected_count: null,
  }
  return {
    name,
    sample_id: name,
    uri: `file:///data/${name}.fcs`,
    keywords: { $TOT: '100' },
    groups,
    compensation: null,
    transforms: { 'FSC-A': { type: 'asinh', cofactor: 5 } },
    gates: [cells, live, not],
    expected_total: 100,
    counts: { [`${idp}c`]: 90, [`${idp}l`]: 40 },
  }
}
const param = (name: string, index: number) => ({
  index,
  name,
  stain: null,
  range: 1024,
  kind: 'scatter' as const,
  min: 0,
  max: 1024,
  p01: 0,
  p99: 1000,
  log_decoded: false,
})
const doc = (params = ['FSC-A', 'SSC-A']) => {
  const d = newWorkspace()
  for (const id of ['d1', 'd2']) {
    const s: SampleDoc = {
      id,
      name: id === 'd1' ? 'A' : 'B',
      nEvents: 100,
      params: params.map(param),
      keywords: {},
      spillover: null,
      fcsKey: id,
      groupId: DEFAULT_GROUP_ID,
      compensationId: null,
      transforms: {},
      tags: {},
    }
    reduce(d, { type: 'addSample', sample: s })
  }
  return d
}
const imp = (s: ImportedSample[]): ImportedWorkspace => ({
  format: 'flowjo-wsp',
  workspace_name: 'W',
  flowjo_version: '10',
  samples: s,
  groups: [],
  warnings: [],
})

describe('planImport', () => {
  it('remaps ids, tailors differing samples and keeps boolean operands consistent', () => {
    const d = doc()
    let n = 0
    const plan = planImport(
      imp([
        sample('A', 2, ['All Samples', 'Tumour'], 'a'),
        sample('B', 5, ['All Samples', 'Tumour'], 'b'),
      ]),
      [
        { imported: sample('A', 2, ['All Samples', 'Tumour'], 'a'), docSampleId: 'd1' },
        { imported: sample('B', 5, ['All Samples', 'Tumour'], 'b'), docSampleId: 'd2' },
      ],
      d,
      () => `id${++n}`,
    )
    for (const c of plan.commands) reduce(d, c)
    const gid = d.groupOrder.find((g) => d.groups[g]?.name === 'Tumour') as string
    const g = d.groups[gid]
    expect(g?.gateOrder).toHaveLength(3)
    const names = g?.gateOrder.map((id) => g.gates[id]?.name)
    expect(names).toEqual(['Cells', 'Live', 'NotLive'])
    const [cells, live, notLive] = (g?.gateOrder ?? []).map((id) => g?.gates[id])
    expect(live?.parent).toBe(cells?.id)
    expect(notLive?.shape).toMatchObject({ kind: 'boolean', operands: [live?.id] })
    expect(d.samples.d1?.groupId).toBe(gid)
    expect(d.samples.d2?.groupId).toBe(gid)
    // sample B differs only in Live -> exactly one tailored gate
    expect(Object.keys(g?.tailored.d2 ?? {})).toEqual([live?.id])
    expect(g?.tailored.d1).toBeUndefined()
    // both samples share FlowJo's scale: it becomes the default, not two overrides
    expect(d.transformDefaults['FSC-A']).toEqual({ type: 'asinh', cofactor: 5 })
    expect(d.samples.d1?.transforms['FSC-A']).toBeUndefined()
    expect(plan.created.defaults.map((x) => x.param)).toEqual(['FSC-A'])
    expect(plan.verify).toHaveLength(2)
    // a second FlowJo group is a note, not something that was left out
    expect(plan.info.some((n) => /is in FlowJo groups/.test(n))).toBe(true)
    expect(plan.notes.some((n) => /is in FlowJo groups/.test(n))).toBe(false)
    expect(plan.verify[0]?.populations.find((p) => p.path === 'Cells')?.expected).toBe(90)
  })

  it('puts ungrouped samples in the default group and shares identical compensation', () => {
    const d = doc()
    const comp = { name: 'M', detectors: ['FSC-A', 'SSC-A'], values: [1, 0.1, 0.2, 1] }
    const a = { ...sample('A', 2, ['All Samples'], 'a'), compensation: comp }
    const b = { ...sample('B', 2, ['All Samples'], 'b'), compensation: comp }
    const plan = planImport(
      imp([a, b]),
      [
        { imported: a, docSampleId: 'd1' },
        { imported: b, docSampleId: 'd2' },
      ],
      d,
    )
    for (const c of plan.commands) reduce(d, c)
    expect(d.compensationOrder).toHaveLength(1)
    expect(d.samples.d1?.compensationId).toBe(d.samples.d2?.compensationId)
    expect(d.groups[DEFAULT_GROUP_ID]?.gateOrder).toHaveLength(3)
  })

  it('reports populations present in only one sample instead of dropping silently', () => {
    const d = doc()
    const a = sample('A', 2, [], 'a')
    const b = sample('B', 2, [], 'b')
    b.gates.push(rect('bx', 'Extra', 'bc', 1))
    const plan = planImport(
      imp([a, b]),
      [
        { imported: a, docSampleId: 'd1' },
        { imported: b, docSampleId: 'd2' },
      ],
      d,
    )
    expect(plan.notes.join(' ')).toMatch(/Extra/)
  })

  it('leaves out gates on parameters the sample lacks, with their children and dependents', () => {
    const d = doc(['FSC-A'])
    const a = sample('A', 2, [], 'a')
    const c = checkPair({ imported: a, docSampleId: 'd1' }, d.samples.d1)
    expect(c.missing).toEqual(['SSC-A'])
    expect(c.blocked.size).toBe(3)
    expect(describeCheck(c)).toBe('missing parameter: SSC-A (3 gates affected)')
    const plan = planImport(imp([a]), [{ imported: a, docSampleId: 'd1' }], d)
    for (const cmd of plan.commands) reduce(d, cmd)
    expect(d.groups[DEFAULT_GROUP_ID]?.gateOrder).toHaveLength(0)
    expect(plan.verify[0]?.populations.every((p) => p.gateId === null)).toBe(true)
    expect(plan.verify[0]?.populations[0]?.skipped).toBe('missing SSC-A')
    expect(plan.notes.join(' ')).toMatch(/has no SSC-A: 3 gates not imported/)
  })

  it('does not apply a compensation whose detectors are missing, and blocks gates on them', () => {
    const d = doc()
    const comp = { name: 'M', detectors: ['FSC-A', 'FL9'], values: [1, 0.1, 0.2, 1] }
    const a = { ...sample('A', 2, [], 'a'), compensation: comp }
    const c = checkPair({ imported: a, docSampleId: 'd1' }, d.samples.d1)
    expect(c.compMissing).toEqual(['FL9'])
    expect(describeCheck(c)).toMatch(/compensation cannot be applied/)
    const plan = planImport(imp([a]), [{ imported: a, docSampleId: 'd1' }], d)
    expect(plan.commands.some((x) => x.type === 'assignCompensation')).toBe(false)
    expect(plan.notes.join(' ')).toMatch(/not applied/)
  })

  it('re-importing: skip merges, keep both renames, replace swaps the gates', () => {
    const run = (mode: 'skip' | 'keep' | 'replace') => {
      const d = doc()
      const a = sample('A', 2, [], 'a')
      for (const cmd of planImport(imp([a]), [{ imported: a, docSampleId: 'd1' }], d).commands)
        reduce(d, cmd)
      const before = [...(d.groups[DEFAULT_GROUP_ID]?.gateOrder ?? [])]
      const plan = planImport(imp([a]), [{ imported: a, docSampleId: 'd1' }], d, undefined, {
        duplicates: mode,
      })
      expect(plan.duplicates.map((x) => x.path)).toContain('/Cells')
      for (const cmd of plan.commands) reduce(d, cmd)
      const g = d.groups[DEFAULT_GROUP_ID]
      return { before, g, plan }
    }
    const skip = run('skip')
    expect(skip.g?.gateOrder).toEqual(skip.before)
    expect(skip.plan.verify[0]?.populations.map((p) => p.gateId)).toEqual(skip.before)
    const keep = run('keep')
    expect(keep.g?.gateOrder.map((id) => keep.g?.gates[id]?.name)).toEqual([
      'Cells',
      'Live',
      'NotLive',
      'Cells (2)',
      'Live',
      'NotLive',
    ])
    const rep = run('replace')
    expect(rep.g?.gateOrder).toHaveLength(3)
    expect(rep.g?.gateOrder.some((id) => rep.before.includes(id))).toBe(false)
  })

  it('writes FlowJo scales to the default; a differing sample or an unimported one keeps its own', () => {
    const d = doc()
    const a0 = sample('A', 2, ['Tumour'], 'a')
    const a = { ...a0, transforms: { ...a0.transforms, 'SSC-A': lin } }
    const b = {
      ...sample('B', 2, ['Tumour'], 'b'),
      transforms: { 'FSC-A': lin, 'SSC-A': { type: 'asinh', cofactor: 150 } as const },
    }
    const c = { ...sample('C', 2, ['Tumour'], 'c'), transforms: { 'SSC-A': lin } }
    reduce(d, {
      type: 'addSample',
      sample: { ...(d.samples.d1 as SampleDoc), id: 'd3', name: 'C', fcsKey: 'd3' },
    })
    const plan = planImport(
      imp([a, b, c]),
      [
        { imported: a, docSampleId: 'd1' },
        { imported: b, docSampleId: 'd2' },
        { imported: c, docSampleId: 'd3' },
      ],
      d,
    )
    for (const cmd of plan.commands) reduce(d, cmd)
    // FSC-A: d3 is imported without a scale for it, so no default; overrides as before
    expect(d.transformDefaults['FSC-A']).toBeUndefined()
    expect(d.samples.d2?.transforms['FSC-A']).toEqual(lin)
    // SSC-A: two of three use linear: that is the default, d2 keeps its asinh
    expect(d.transformDefaults['SSC-A']).toEqual(lin)
    expect(d.samples.d3?.transforms['SSC-A']).toBeUndefined()
    expect(d.samples.d2?.transforms['SSC-A']).toEqual({ type: 'asinh', cofactor: 150 })
  })

  it('applies a Gating-ML template in the current group with its transforms', () => {
    const d = doc()
    reduce(d, { type: 'addGroup', id: 'g1', name: 'Mine' })
    reduce(d, { type: 'moveSamples', sampleIds: ['d1'], groupId: 'g1' })
    const t = {
      ...sample('(Gating-ML)', 2, []),
      transforms: { 'FSC-A': { type: 'asinh', cofactor: 5 } as const, FL9: lin },
    }
    const w = { ...imp([t]), format: 'gating-ml', workspace_name: 'Gating-ML' }
    const plan = planImport(w, [{ imported: t, docSampleId: 'd1' }], d)
    for (const cmd of plan.commands) reduce(d, cmd)
    expect(d.groupOrder.map((g) => d.groups[g]?.name)).not.toContain('Gating-ML')
    expect(d.groups.g1?.gateOrder).toHaveLength(3)
    expect(d.samples.d1?.groupId).toBe('g1')
    expect(d.samples.d1?.transforms['FSC-A']).toEqual({ type: 'asinh', cofactor: 5 })
    expect(d.samples.d1?.transforms.FL9).toBeUndefined()
    expect(plan.created.gates.map((g) => g.path)).toEqual(['Cells', 'Cells/Live', 'Cells/NotLive'])
  })
})

describe('matching and verification', () => {
  it('lists verification rows by sample in hierarchy order, or differences first', () => {
    const row = (sampleName: string, population: string, status: VerifyRow['status']) =>
      ({ sampleName, population, status }) as VerifyRow
    const rows = [
      row('E10', 'Cells', 'exact'),
      row('E10', 'Cells/Live', 'fail'),
      row('E2', 'Cells', 'fail'),
      row('E2', 'Cells/Live', 'exact'),
    ]
    const key = (r: VerifyRow) => `${r.sampleName} ${r.population}`
    expect(sortRows(rows, false).map(key)).toEqual([
      'E2 Cells',
      'E2 Cells/Live',
      'E10 Cells',
      'E10 Cells/Live',
    ])
    expect(sortRows(rows, true).map(key)).toEqual([
      'E2 Cells',
      'E10 Cells/Live',
      'E2 Cells/Live',
      'E10 Cells',
    ])
  })

  it('matches by file name and event count', () => {
    const d = doc()
    const w = imp([sample('A', 2, []), sample('B', 2, [])])
    const m = matchAll(w, Object.values(d.samples))
    expect(m.map((x) => x?.docSampleId)).toEqual(['d1', 'd2'])
  })
  it('compares counts exactly, within 0.01%, or fails', () => {
    expect(compareCounts(1000, 1000).status).toBe('exact')
    expect(compareCounts(100000, 100005).status).toBe('within')
    expect(compareCounts(1000, 1010).status).toBe('fail')
    expect(compareCounts(null, 5).status).toBe('unknown')
    expect(compareCounts(0, 0).status).toBe('exact')
    expect(compareCounts(0, 3).status).toBe('fail')
    expect(flowjoCount(0)).toBe(0)
    expect(flowjoCount(-1)).toBeNull()
    expect(flowjoCount(undefined)).toBeNull()
  })
  it('writes a CSV with escaping', () => {
    const csv = verificationCsv([
      {
        sampleName: 'a,b',
        population: 'P',
        flowjo: 1,
        flowstate: 1,
        diff: 0,
        pct: 0,
        status: 'exact',
      },
    ])
    expect(csv).toContain('"a,b",P,1,1,0,0.0000,exact')
  })
  it('labels statuses with the words of the on-screen badges', () => {
    const row = (status: 'within' | 'fail' | 'unknown') => ({
      sampleName: 's',
      population: 'P',
      flowjo: status === 'unknown' ? null : 100,
      flowstate: 99,
      diff: status === 'unknown' ? null : -1,
      pct: status === 'unknown' ? null : -1,
      status,
    })
    const csv = verificationCsv([row('within'), row('fail'), row('unknown')])
    expect(csv).toContain(',differs slightly')
    expect(csv).toMatch(/,differs\n|,differs$/m)
    expect(csv).toContain(',no FlowJo count')
    expect(csv).not.toContain('fail')
  })
})

describe('FlowJo groups', () => {
  it('goes to the group owning the gates and keeps every membership as a tag', () => {
    const s = sample('A', 2, ['All Samples', 'Stim', 'Day 1'], 'a')
    for (const g of s.gates) g.owning_group = 'Day 1'
    expect(groupNameOf(s)).toBe('Day 1')
    expect(droppedGroups(s)).toEqual(['All Samples', 'Stim'])
    const d = doc()
    const plan = planImport(imp([s]), [{ imported: s, docSampleId: 'd1' }], d)
    for (const c of plan.commands) reduce(d, c)
    const gid = d.samples.d1?.groupId as string
    expect(d.groups[gid]?.name).toBe('Day 1')
    expect(d.samples.d1?.tags[FLOWJO_GROUPS_TAG]).toBe('All Samples, Stim, Day 1')
    expect(plan.info.join(' ')).toContain('Stim')
  })

  it('a sample only in All Samples stays where it is and loses nothing', () => {
    const s = sample('A', 2, ['All Samples'])
    expect(groupNameOf(s)).toBeNull()
    expect(droppedGroups(s)).toEqual([])
  })
})

describe('identityMismatch', () => {
  const s = sample('A', 2, [])
  const docSample = (keywords: Record<string, string>, nEvents = 100) =>
    ({ ...doc().samples.d1, keywords, nEvents }) as SampleDoc
  it('flags a different event count, file name, date or start time', () => {
    const p = { imported: s, docSampleId: 'd1' }
    expect(identityMismatch(p, docSample({ $TOT: '100' }))).toEqual([])
    expect(identityMismatch(p, docSample({ $TOT: '200000' }, 200000))[0]).toContain(
      '200,000 events in the FCS file, 100 in the workspace',
    )
    const w = { ...s, keywords: { $TOT: '100', $DATE: '15-SEP-2017', $FIL: 'a.fcs' } }
    const q = { imported: w, docSampleId: 'd1' }
    expect(identityMismatch(q, docSample({ $DATE: '15-Sep-2017', $FIL: 'A.FCS' }))).toEqual([])
    expect(identityMismatch(q, docSample({ $date: '16-SEP-2017' }))).toEqual([
      '$DATE 16-SEP-2017 here, 15-SEP-2017 in the workspace',
    ])
  })
})

describe('FlowJo quadrants', () => {
  const quad = (xs: number, ys: number, parent: string | null = null): GateDoc[] => {
    const mk = (
      id: string,
      x: [number | null, number | null],
      y: [number | null, number | null],
    ): GateDoc => ({
      id,
      name: id,
      parent,
      dims,
      shape: { kind: 'rect' as const, x, y },
    })
    return [
      mk('q1', [null, xs], [ys, null]),
      mk('q2', [xs, null], [ys, null]),
      mk('q3', [xs, null], [null, ys]),
      mk('q4', [null, xs], [null, ys]),
    ]
  }
  it('four rectangles with one centre become one quadrant gate', () => {
    const gates = quad(5, 7)
    let n = 0
    groupQuadrants(gates, () => `quad${++n}`)
    expect(gates.map((g) => g.quadId)).toEqual(['quad1', 'quad1', 'quad1', 'quad1'])
  })
  it('leaves rectangles with different centres, a lone quadrant and ordinary rects alone', () => {
    const mixed = [...quad(5, 7).slice(0, 3), ...quad(6, 7).slice(3)]
    groupQuadrants(mixed)
    expect(mixed.every((g) => !g.quadId)).toBe(true)
    const lone = quad(5, 7).slice(0, 1)
    groupQuadrants(lone)
    expect(lone[0]?.quadId).toBeUndefined()
    const plain = [
      {
        id: 'r',
        name: 'r',
        parent: null,
        dims,
        shape: {
          kind: 'rect' as const,
          x: [1, 2] as [number, number],
          y: [1, 2] as [number, number],
        },
      },
    ]
    groupQuadrants(plain)
    expect(plain[0] && 'quadId' in plain[0]).toBe(false)
  })
  it('two quadrants under different parents are separate quadrant gates', () => {
    const gates = [...quad(5, 7, 'a'), ...quad(5, 7, 'b').map((g) => ({ ...g, id: `${g.id}b` }))]
    groupQuadrants(gates)
    const ids = new Set(gates.map((g) => g.quadId))
    expect(ids.size).toBe(2)
  })
  it('planImport marks the group gates of a quadrant import', () => {
    const d = doc()
    const s: ImportedSample = {
      ...sample('A', 0, ['All Samples'], 'a'),
      gates: quad(5, 7).map((g) => ({
        gate: g,
        path: g.name,
        owning_group: null,
        expected_count: null,
      })),
    }
    const plan = planImport(imp([s]), [{ imported: s, docSampleId: 'd1' }], d)
    for (const c of plan.commands) reduce(d, c)
    const g = Object.values(d.groups).find((x) => x.gateOrder.length === 4)
    const ids = new Set(g?.gateOrder.map((id) => g.gates[id]?.quadId))
    expect(ids.size).toBe(1)
    expect([...ids][0]).toBeTruthy()
  })
})

describe('Gating-ML gates on Time in seconds', () => {
  const T = { param: 'Time', transform: lin }
  const F = { param: 'FSC-A', transform: lin }
  const g = (id: string, d: ImportedGate['gate']['dims'], shape: Shape): ImportedGate => ({
    gate: { id, name: id, parent: null, dims: d, shape },
    path: id,
    owning_group: null,
    expected_count: null,
  })
  const template: ImportedSample = {
    ...sample('(Gating-ML)', 0, []),
    transforms: {},
    counts: {},
    expected_total: null,
    gates: [
      g('rect', [T, F], { kind: 'rect', x: [1.5, 180], y: [null, 100] }),
      g('range', [T], { kind: 'range', x: [null, 2] }),
      g('poly', [F, T], {
        kind: 'polygon',
        points: [
          [1, 1],
          [2, 3],
          [4, 0.5],
        ],
      }),
      g('quad', [T, F], { kind: 'rect', x: [null, 10], y: [50, null] }),
      g('ell', [T, F], { kind: 'ellipse', cx: 10, cy: 20, a: 4, b: 1, angle: 0.5 }),
      g('logtime', [{ param: 'Time', transform: { type: 'asinh', cofactor: 5 } }], {
        kind: 'range',
        x: [1, 2],
      }),
      g('other', [F, { param: 'SSC-A', transform: lin }], {
        kind: 'rect',
        x: [1, 2],
        y: [3, 4],
      }),
    ],
  }
  const gml = (extra: Partial<ImportedWorkspace> = {}): ImportedWorkspace => ({
    ...imp([template]),
    format: 'gating-ml',
    ...extra,
  })
  const timeDoc = (step: string | null) => {
    const d = doc(['FSC-A', 'SSC-A', 'Time'])
    for (const s of Object.values(d.samples)) if (step) s.keywords = { $TIMESTEP: step }
    return d
  }
  const shapes = (plan: ReturnType<typeof planImport>) => {
    const add = plan.commands.find((c) => c.type === 'addGates')
    if (add?.type !== 'addGates') throw new Error('no gates')
    return Object.fromEntries(add.gates.map((x) => [x.name, x.shape]))
  }
  const pairs = [{ imported: template, docSampleId: 'd1' }]

  it('divides every linear Time coordinate by $TIMESTEP, other axes untouched', () => {
    const plan = planImport(gml(), pairs, timeDoc('0.01'))
    const s = shapes(plan)
    const near = (v: number | null | undefined, want: number) => expect(v).toBeCloseTo(want, 6)
    if (s.rect?.kind !== 'rect' || s.quad?.kind !== 'rect') throw new Error('rect')
    near(s.rect.x[0], 150)
    near(s.rect.x[1], 18000)
    expect(s.rect.y).toEqual([null, 100])
    expect(s.range).toMatchObject({ kind: 'range', x: [null, 200] })
    expect(s.quad.x[0]).toBeNull()
    near(s.quad.x[1], 1000)
    expect(s.quad.y).toEqual([50, null])
    if (s.poly?.kind !== 'polygon') throw new Error('polygon')
    expect(s.poly.points.map(([x]) => x)).toEqual([1, 2, 4])
    for (const [i, [, y]] of s.poly.points.entries()) near(y, [100, 300, 50][i] as number)
    // a Time scale other than linear is not seconds-linear: left as it is
    expect(s.logtime).toEqual({ kind: 'range', x: [1, 2] })
    expect(s.other).toEqual({ kind: 'rect', x: [1, 2], y: [3, 4] })
    expect(plan.info).toContain(
      'Gates on Time were converted from seconds to raw ticks using $TIMESTEP (0.01).',
    )
  })

  it('scales an ellipse into the ellipse through the scaled boundary', () => {
    const s = shapes(planImport(gml(), pairs, timeDoc('0.5')))
    if (s.ell?.kind !== 'ellipse') throw new Error('ellipse')
    const e = s.ell
    expect([e.cx, e.cy]).toEqual([20, 20])
    // boundary points of the original, with x doubled, lie on the new ellipse
    for (let t = 0; t < 6; t += 0.7) {
      const [c, sn] = [Math.cos(0.5), Math.sin(0.5)]
      const [u, v] = [4 * Math.cos(t), Math.sin(t)]
      const x = (10 + u * c - v * sn) * 2 - e.cx
      const y = 20 + u * sn + v * c - e.cy
      const [ce, se] = [Math.cos(e.angle), Math.sin(e.angle)]
      const p = (x * ce + y * se) / e.a
      const q = (-x * se + y * ce) / e.b
      expect(p * p + q * q).toBeCloseTo(1, 9)
    }
  })

  it('leaves Time alone without $TIMESTEP, in FlowState’s own files and in FlowJo workspaces', () => {
    const unchanged = (plan: ReturnType<typeof planImport>) => {
      expect(shapes(plan).rect).toEqual({ kind: 'rect', x: [1.5, 180], y: [null, 100] })
      expect(plan.info.some((n) => n.includes('$TIMESTEP'))).toBe(false)
    }
    unchanged(planImport(gml(), pairs, timeDoc(null)))
    unchanged(planImport(gml({ time_in_ticks: true }), pairs, timeDoc('0.01')))
    unchanged(planImport({ ...gml(), format: 'flowjo-wsp' }, pairs, timeDoc('0.01')))
  })

  it('tailors the Time gate of a sample with another $TIMESTEP', () => {
    const d = timeDoc('0.01')
    const d2 = d.samples.d2
    if (d2) d2.keywords = { $TIMESTEP: '0.1' }
    const plan = planImport(
      gml(),
      [
        { imported: template, docSampleId: 'd1' },
        { imported: template, docSampleId: 'd2' },
      ],
      d,
    )
    const tailored = plan.commands.filter((c) => c.type === 'tailorGate')
    expect(tailored).toHaveLength(5)
    expect(plan.info.filter((n) => n.includes('$TIMESTEP'))).toHaveLength(2)
  })
})
