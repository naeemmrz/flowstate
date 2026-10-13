import type { Gate } from '@flowstate/schemas'
import { describe, expect, it } from 'vitest'
import { apply, type History, reduce, redo, undo } from './commands'
import { DEFAULT_GROUP_ID, type GateDoc, newId, newWorkspace, type SampleDoc } from './document'
import { descendants, gatesForSample, populationPath } from './selectors'

const sample = (id: string): SampleDoc => ({
  id,
  name: `s-${id}`,
  nEvents: 10,
  params: [],
  keywords: {},
  spillover: null,
  fcsKey: id,
  groupId: DEFAULT_GROUP_ID,
  compensationId: null,
  transforms: {},
  tags: {},
})
const dim = { param: 'FSC-A', transform: { type: 'linear' } as const }
const rect = (id: string, parent: string | null, x0 = 0): GateDoc => ({
  id,
  name: id,
  parent,
  dims: [dim, { ...dim, param: 'SSC-A' }],
  shape: { kind: 'rect', x: [x0, 10], y: [0, 10] },
})

describe('command log', () => {
  it('apply → undo returns a deep-equal document; redo re-applies', () => {
    const d0 = newWorkspace('A')
    const id = newId()
    const a1 = apply(d0, { type: 'addSample', sample: sample(id) })
    const a2 = apply(a1.doc, { type: 'renameSample', id, name: 's1-renamed' })
    let h: History = { past: [a1.entry, a2.entry], future: [] }
    expect(a2.doc.samples[id]?.name).toBe('s1-renamed')
    expect(a2.doc.rev).toBe(2)

    let r = undo(a2.doc, h)
    expect(r.doc).toEqual(a1.doc)
    r = undo(r.doc, r.history)
    expect(r.doc).toEqual(d0)
    h = r.history
    expect(h.future).toHaveLength(2)
    r = redo(r.doc, h)
    r = redo(r.doc, r.history)
    expect(r.doc).toEqual(a2.doc)
  })

  it('gates: tree, tailoring, cascading removal', () => {
    const d = newWorkspace()
    const run = (cmd: Parameters<typeof reduce>[1]) => reduce(d, cmd)
    run({ type: 'addSample', sample: sample('s1') })
    run({ type: 'addSample', sample: sample('s2') })
    for (const g of [rect('cells', null), rect('live', 'cells'), rect('cd3', 'live')]) {
      run({ type: 'addGate', groupId: DEFAULT_GROUP_ID, gate: g })
    }
    const bool: GateDoc = {
      id: 'b',
      name: 'b',
      parent: null,
      dims: [],
      shape: { kind: 'boolean', op: 'not', operands: ['cd3'] },
    }
    run({ type: 'addGate', groupId: DEFAULT_GROUP_ID, gate: bool })
    const g = d.groups[DEFAULT_GROUP_ID]
    if (!g) throw new Error('group')
    expect(descendants(g.gates, 'cells')).toEqual(['live', 'cd3'])
    expect(populationPath(g.gates, 'cd3')).toBe('/cells/live/cd3')

    run({
      type: 'tailorGate',
      groupId: DEFAULT_GROUP_ID,
      sampleId: 's2',
      gateId: 'live',
      shape: { kind: 'rect', x: [5, 10], y: [0, 10] },
    })
    const first = gatesForSample(d, 's1').find((x: Gate) => x.id === 'live')
    const second = gatesForSample(d, 's2').find((x: Gate) => x.id === 'live')
    expect(first?.shape).toMatchObject({ x: [0, 10] })
    expect(second?.shape).toMatchObject({ x: [5, 10] })

    run({ type: 'removeGate', groupId: DEFAULT_GROUP_ID, gateId: 'live' })
    expect(Object.keys(g.gates).sort()).toEqual(['cells'])
    expect(g.tailored.s2).toEqual({})
  })
})
