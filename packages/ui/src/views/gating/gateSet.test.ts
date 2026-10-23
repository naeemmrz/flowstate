import type { GateDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import { copiedGateCount, copiedRoots, copyGates, pasteInto } from './lib'

const dim = { param: 'FSC-A', transform: { type: 'linear' } as const }
const g = (id: string, parent: string | null): GateDoc => ({
  id,
  name: id,
  parent,
  dims: [dim],
  shape: { kind: 'rect', x: [0, 1], y: [null, null] },
})

describe('copying several gates', () => {
  const gates = { a: g('a', null), a1: g('a1', 'a'), b: g('b', null), c: g('c', null) }
  it('copies each picked gate with its children and pastes them as a set under one parent', () => {
    copyGates(gates, ['a', 'b'])
    expect(copiedGateCount()).toBe(3)
    expect(copiedRoots()).toEqual(['a', 'b'])
    let k = 0
    const out = pasteInto(gates, 'c', () => `n${k++}`)
    if (!out) throw new Error('nothing pasted')
    expect(out.map((x) => x.name)).toEqual(['a (2)', 'a1', 'b (2)'])
    expect(out.filter((x) => x.parent === 'c').length).toBe(2)
    expect(out[1]?.parent).toBe(out[0]?.id)
  })
  it('a child picked together with its ancestor is not copied twice', () => {
    copyGates(gates, ['a1', 'a'])
    expect(copiedGateCount()).toBe(2)
    expect(copiedRoots()).toEqual(['a'])
  })
  it('a single id still works', () => {
    copyGates(gates, 'b')
    expect(copiedRoots()).toEqual(['b'])
  })
})
