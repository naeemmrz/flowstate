import { DEFAULT_GROUP_ID, newWorkspace, reduce, type SampleDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import { compareCounts, matchAll, planImport, verificationCsv } from './convert'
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
const doc = () => {
  const d = newWorkspace()
  for (const id of ['d1', 'd2']) {
    const s: SampleDoc = {
      id,
      name: id === 'd1' ? 'A' : 'B',
      nEvents: 100,
      params: [],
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
    expect(d.samples.d1?.transforms['FSC-A']).toEqual({ type: 'asinh', cofactor: 5 })
    expect(plan.verify).toHaveLength(2)
    expect(plan.verify[0]?.populations.find((p) => p.path === 'Cells')?.expected).toBe(90)
  })

  it('puts ungrouped samples in the default group and shares identical compensation', () => {
    const d = doc()
    const comp = { name: 'M', detectors: ['A', 'B'], values: [1, 0.1, 0.2, 1] }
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
})

describe('matching and verification', () => {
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
})
