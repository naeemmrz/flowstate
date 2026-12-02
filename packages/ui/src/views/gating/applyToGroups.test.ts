import type { GateDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import { planApplyToGroups } from './applyToGroups'

const dim = (param: string) => ({ param, transform: { type: 'linear' as const } })
const gate = (id: string, name: string, parent: string | null, p = 'FSC-A', x = 1): GateDoc => ({
  id,
  name,
  parent,
  dims: [dim(p)],
  shape: { kind: 'range', x: [x, 2] },
})
const group = (id: string, gates: GateDoc[]) => ({
  id,
  name: id,
  gates: Object.fromEntries(gates.map((g) => [g.id, g])),
  gateOrder: gates.map((g) => g.id),
  views: {},
  tailored: {},
})
const sample = (id: string, groupId: string, params: string[]) =>
  ({ id, groupId, params: params.map((name) => ({ name })) }) as never

const doc = (extra: Record<string, ReturnType<typeof group>> = {}) =>
  ({
    groups: {
      a: group('a', [gate('g1', 'Cells', null), gate('g2', 'Live', 'g1', 'FSC-A', 5)]),
      b: group('b', []),
      c: group('c', [gate('h1', 'Cells', null, 'FSC-A', 0)]),
      ...extra,
    },
    groupOrder: ['a', 'b', 'c', ...Object.keys(extra)],
    samples: {
      s1: sample('s1', 'a', ['FSC-A']),
      s2: sample('s2', 'b', ['FSC-A']),
      s3: sample('s3', 'c', ['FSC-A']),
    },
    sampleOrder: ['s1', 's2', 's3'],
  }) as never

let n = 0
const mk = () => `n${++n}`

describe('planApplyToGroups', () => {
  it('adds the chosen gate with the ones above it to groups that have none', () => {
    const plan = planApplyToGroups(doc(), 'a', ['g2'], mk)
    const b = plan.find((p) => p.groupId === 'b')
    expect(b?.adds.map((g) => g.name)).toEqual(['Cells', 'Live'])
    expect(b?.adds[1]?.parent).toBe(b?.adds[0]?.id)
  })
  it('replaces the shape of a gate found at the same place and adds the rest', () => {
    const c = planApplyToGroups(doc(), 'a', ['g2'], mk).find((p) => p.groupId === 'c')
    expect(c?.updates).toEqual([{ id: 'h1', shape: { kind: 'range', x: [1, 2] } }])
    expect(c?.adds.map((g) => g.name)).toEqual(['Live'])
    expect(c?.adds[0]?.parent).toBe('h1')
  })
  it('leaves out a group whose sample lacks a channel', () => {
    const d = doc()
    ;(d as { samples: Record<string, unknown> }).samples.s2 = sample('s2', 'b', ['SSC-A'])
    const b = planApplyToGroups(d, 'a', ['g1'], mk).find((p) => p.groupId === 'b')
    expect(b?.skipped).toMatch(/FSC-A/)
    expect(b?.adds).toEqual([])
  })
  it('carries the whole subtree below a chosen gate', () => {
    const b = planApplyToGroups(doc(), 'a', ['g1'], mk).find((p) => p.groupId === 'b')
    expect(b?.adds.map((g) => g.name)).toEqual(['Cells', 'Live'])
  })
  it('maps the operands of a boolean gate, bringing the gates it combines along', () => {
    const d = doc() as unknown as {
      groups: Record<string, ReturnType<typeof group>>
    }
    const x = gate('x1', 'X', null, 'FSC-A', 3)
    const bool: GateDoc = {
      id: 'bo',
      name: 'Cells and X',
      parent: null,
      dims: [],
      shape: { kind: 'boolean', op: 'and', operands: ['g1', 'x1'] },
    }
    d.groups.a = group('a', [gate('g1', 'Cells', null), x, bool])
    const b = planApplyToGroups(d as never, 'a', ['bo'], mk).find((p) => p.groupId === 'b')
    const ids = new Set(b?.adds.map((g) => g.id))
    const out = b?.adds.find((g) => g.name === 'Cells and X')
    expect(out?.shape.kind === 'boolean' && out.shape.operands.every((o) => ids.has(o))).toBe(true)
    expect(b?.adds.map((g) => g.name)).toEqual(['Cells', 'X', 'Cells and X'])
  })
  it('does not copy a boolean whose operand cannot be placed, and skips identical shapes', () => {
    const d = doc() as unknown as { groups: Record<string, ReturnType<typeof group>> }
    d.groups.c = group('c', [
      gate('h1', 'Cells', null, 'FSC-A', 1),
      gate('h2', 'Live', 'h1', 'FSC-A', 5),
    ])
    const c = planApplyToGroups(d as never, 'a', ['g2'], mk).find((p) => p.groupId === 'c')
    expect(c?.updates).toEqual([])
    expect(c?.adds).toEqual([])
  })
  it('carries cluster gates by cluster, renaming the ones a group already has', () => {
    const cl = (id: string, name: string, c: number): GateDoc => ({
      id,
      name,
      parent: null,
      stepId: 'run1',
      dims: [{ param: 'FlowSOM_1', transform: { type: 'linear' } }],
      shape: { kind: 'range', x: [c - 0.5, c + 0.5] },
    })
    const d = doc() as unknown as { groups: Record<string, ReturnType<typeof group>> }
    d.groups.a = group('a', [cl('a1', 'B cells', 1), cl('a2', 'Monocytes', 2)])
    d.groups.c = group('c', [cl('c1', 'Metacluster 1', 1)])
    const smp = (d as unknown as { samples: Record<string, unknown> }).samples
    for (const id of ['s2', 's3'])
      smp[id] = sample(id, id === 's2' ? 'b' : 'c', ['FSC-A', 'FlowSOM_1'])
    const plan = planApplyToGroups(d as never, 'a', ['a1', 'a2'], mk)
    const c = plan.find((p) => p.groupId === 'c')
    expect(c?.renames).toEqual([{ id: 'c1', name: 'B cells' }])
    expect(c?.adds.map((g) => g.name)).toEqual(['Monocytes'])
    const b = plan.find((p) => p.groupId === 'b')
    expect(b?.adds.map((g) => g.name)).toEqual(['B cells', 'Monocytes'])
  })

  it('applies the shape tailored to the sample on screen', () => {
    const d = doc() as { groups: Record<string, { gates: Record<string, GateDoc> }> }
    // group c already has Cells with the group shape of a: without the tailored shape nothing changes
    const c = d.groups.c?.gates.h1
    if (c) c.shape = { kind: 'range', x: [1, 2] }
    const none = planApplyToGroups(d as never, 'a', ['g1'], () => 'n')
    expect(none.find((p) => p.groupId === 'c')?.updates).toEqual([])
    const tailored = { g1: { kind: 'range' as const, x: [3, 4] as [number, number] } }
    const plan = planApplyToGroups(d as never, 'a', ['g1'], () => 'n', tailored)
    expect(plan.find((p) => p.groupId === 'c')?.updates).toEqual([{ id: 'h1', shape: tailored.g1 }])
    expect(plan.find((p) => p.groupId === 'b')?.adds[0]?.shape).toEqual(tailored.g1)
  })
})
