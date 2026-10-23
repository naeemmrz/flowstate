import { describe, expect, it } from 'vitest'
import { reduce } from './commands'
import { DEFAULT_GROUP_ID, type GateDoc, newGroup, newWorkspace, type SampleDoc } from './document'
import { carryTailored, cloneTree, treeSignature } from './groupTree'

const dim = { param: 'FSC-A', transform: { type: 'linear' } as const }
const gate = (id: string, name: string, parent: string | null, extra: Partial<GateDoc> = {}) =>
  ({
    id,
    name,
    parent,
    dims: [dim, { ...dim, param: 'SSC-A' }],
    shape: { kind: 'rect', x: [0, 10], y: [0, 10] },
    ...extra,
  }) as GateDoc

function docWithTree() {
  const doc = newWorkspace()
  const g = doc.groups[DEFAULT_GROUP_ID]
  if (!g) throw new Error('no group')
  for (const x of [
    gate('a', 'Cells', null),
    gate('b', 'Live', 'a', { quadId: 'q1' }),
    gate('c', 'Both', 'a', {
      shape: { kind: 'boolean', op: 'and', operands: ['a', 'b'] } as never,
    }),
  ]) {
    g.gates[x.id] = x
    g.gateOrder.push(x.id)
  }
  g.views.root = { x: dim, y: null, kind: 'histogram', xRange: null, yRange: null }
  g.views.a = { x: dim, y: dim, kind: 'density', xRange: null, yRange: null }
  g.tailored.s1 = { b: { kind: 'rect', x: [1, 2], y: [1, 2] } }
  for (const id of ['s1', 's2'])
    doc.samples[id] = { id, name: id, groupId: DEFAULT_GROUP_ID, tags: {} } as SampleDoc
  doc.sampleOrder = ['s1', 's2']
  return doc
}

describe('gate tree copies', () => {
  it('cloneTree gives fresh ids, keeps parents, operands, quad ids, views and tailored shapes', () => {
    const doc = docWithTree()
    let n = 0
    const t = cloneTree(doc.groups[DEFAULT_GROUP_ID] as never, ['s1'], () => `n${++n}`)
    expect(t.gates.map((g) => g.name)).toEqual(['Cells', 'Live', 'Both'])
    const ids = new Map(t.gates.map((g) => [g.name, g.id]))
    expect(t.gates.every((g) => !['a', 'b', 'c'].includes(g.id))).toBe(true)
    expect(t.gates[1]?.parent).toBe(ids.get('Cells'))
    expect(t.gates[1]?.quadId).not.toBe('q1')
    const both = t.gates[2]?.shape
    expect(both?.kind === 'boolean' && both.operands).toEqual([ids.get('Cells'), ids.get('Live')])
    expect(Object.keys(t.views).sort()).toEqual(['root', ids.get('Cells')].sort())
    expect(t.tailored.s1?.[ids.get('Live') as string]).toBeDefined()
  })

  it('setGroupTree gives an empty destination the tree, as one reducer step; the source keeps its own', () => {
    const doc = docWithTree()
    doc.groups.dest = newGroup('dest', 'Stim')
    doc.groupOrder.push('dest')
    const src = doc.groups[DEFAULT_GROUP_ID] as never
    const tree = cloneTree(src, ['s1'], () => Math.random().toString(36))
    reduce(doc, { type: 'moveSamples', sampleIds: ['s1'], groupId: 'dest' })
    reduce(doc, {
      type: 'setGroupTree',
      groupId: 'dest',
      tree,
      replace: false,
      from: { groupId: DEFAULT_GROUP_ID, sampleIds: ['s1'] },
    })
    expect(doc.samples.s1?.groupId).toBe('dest')
    expect(doc.groups.dest?.gateOrder).toHaveLength(3)
    expect(Object.keys(doc.groups.dest?.tailored.s1 ?? {})).toHaveLength(1)
    expect(doc.groups[DEFAULT_GROUP_ID]?.gateOrder).toHaveLength(3)
    expect(doc.groups[DEFAULT_GROUP_ID]?.tailored.s1).toBeUndefined()
  })

  it('replace swaps the tree and re-points table columns by name path', () => {
    const doc = docWithTree()
    doc.groups.dest = newGroup('dest', 'Stim')
    doc.groups.dest.gates.old = gate('old', 'Cells', null)
    doc.groups.dest.gateOrder.push('old')
    doc.tables.t = {
      id: 't',
      name: 'T',
      groupId: 'dest',
      columns: [{ id: 'c1', population: 'old', stat: 'count', param: null, label: '' }],
    } as never
    const tree = cloneTree(doc.groups[DEFAULT_GROUP_ID] as never, [], () =>
      Math.random().toString(36),
    )
    reduce(doc, { type: 'setGroupTree', groupId: 'dest', tree, replace: true })
    expect(doc.groups.dest.gates.old).toBeUndefined()
    expect(doc.groups.dest.gateOrder).toHaveLength(3)
    const cells = tree.gates.find((g) => g.name === 'Cells')?.id
    expect(
      (doc.tables.t as unknown as { columns: { population: string }[] }).columns[0]?.population,
    ).toBe(cells)
  })

  it('treeSignature ignores ids; carryTailored follows name paths', () => {
    const doc = docWithTree()
    const src = doc.groups[DEFAULT_GROUP_ID] as never as ReturnType<typeof newGroup>
    const copy = newGroup('x', 'X')
    const t = cloneTree(src, ['s1'], () => Math.random().toString(36))
    for (const g of t.gates) {
      copy.gates[g.id] = g
      copy.gateOrder.push(g.id)
    }
    expect(treeSignature(copy)).toBe(treeSignature(src))
    const carried = carryTailored(src, copy, ['s1'])
    const live = t.gates.find((g) => g.name === 'Live')?.id as string
    expect(carried.s1?.[live]).toBeDefined()
  })
})
