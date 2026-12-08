import type { GateDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import { nameParts } from './SignedName'
import { dropZone, planMove, siblingStep } from './treeMove'

const gate = (id: string, parent: string | null, name = id): GateDoc => ({
  id,
  name,
  parent,
  dims: [],
  shape: { kind: 'rect', x: [0, 1], y: [0, 1] },
})
const tree = (...gs: GateDoc[]) => Object.fromEntries(gs.map((g) => [g.id, g]))

describe('planMove', () => {
  const gates = tree(
    gate('cd4', null, 'CD4+'),
    gate('cd8', null, 'CD8+'),
    gate('a', 'cd4', 'CD107a+'),
    gate('b', 'cd8', 'CD107a+'),
  )
  const order = ['cd4', 'a', 'cd8', 'b']

  it('renames a gate moved next to a sibling of the same name, and says so', () => {
    const plan = planMove(gates, order, 'b', { parent: 'cd4' })
    expect(plan).toEqual({
      ok: true,
      name: 'CD107a+ (2)',
      text: 'Moved CD107a+ into CD4+ as “CD107a+ (2)”: CD4+ already has a population called CD107a+',
    })
  })

  it('refuses a move into its own branch and ignores moves that change nothing', () => {
    expect(planMove(gates, order, 'cd4', { parent: 'a' })).toEqual({
      ok: false,
      text: "Can't move CD4+ inside its own subpopulation",
    })
    expect(planMove(gates, order, 'a', { parent: 'cd4' })).toBeNull()
    expect(planMove(gates, order, 'cd4', { parent: null, before: 'cd8' })).toBeNull()
    expect(planMove(gates, order, 'cd4', { parent: null, before: 'cd4' })).toBeNull()
    // `before` must be a child of the parent
    expect(planMove(gates, order, 'cd4', { parent: null, before: 'a' })).toBeNull()
  })

  it('reorders siblings', () => {
    expect(planMove(gates, order, 'cd8', { parent: null, before: 'cd4' })).toEqual({
      ok: true,
      name: 'CD8+',
      text: 'Moved CD8+ above CD4+',
    })
    expect(planMove(gates, order, 'cd4', { parent: null, after: 'cd8' })?.ok).toBe(true)
  })
})

describe('siblingStep', () => {
  const gates = tree(gate('a', null), gate('a1', 'a'), gate('b', null), gate('c', null))
  const order = ['a', 'a1', 'b', 'c']
  it('steps over siblings only, null at either end', () => {
    expect(siblingStep(gates, order, 'b', -1)).toEqual({ parent: null, before: 'a' })
    expect(siblingStep(gates, order, 'b', 1)).toEqual({ parent: null, after: 'c' })
    expect(siblingStep(gates, order, 'a', -1)).toBeNull()
    expect(siblingStep(gates, order, 'a1', 1)).toBeNull()
  })
})

describe('dropZone', () => {
  it('top and bottom thirds place, the middle reparents', () => {
    expect(dropZone(2, 24)).toBe('before')
    expect(dropZone(12, 24)).toBe('into')
    expect(dropZone(22, 24)).toBe('after')
  })
})

describe('nameParts', () => {
  const sups = (name: string) =>
    nameParts(name)
      .map((p) => (p.sup ? `^${p.text}` : p.text))
      .join('')
  it('raises only the marker sign of a FlowJo NOT name ("IL2+-")', () => {
    expect(sups('IL2+-')).toBe('IL2^+-')
    expect(sups('TNFa-+')).toBe('TNFa^−+')
    expect(sups('CD4+')).toBe('CD4^+')
    expect(sups('CD4++ CD8-')).toBe('CD4^++ CD8^−')
  })
})
