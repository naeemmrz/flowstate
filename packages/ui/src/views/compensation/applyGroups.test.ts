import { newWorkspace, type SampleDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import { applyTargets, defaultTargets } from './ApplyGroups'
import { matrixUse } from './groups'
import { fmtCell, inParamOrder, isNoise, isUnusual } from './spillover'

const params = (names: string[]) => names.map((name) => ({ name }))
const sample = (id: string, groupId: string, names: string[], comp: string | null = null) =>
  ({ id, name: id, groupId, params: params(names), compensationId: comp }) as unknown as SampleDoc

describe('apply a matrix to groups', () => {
  const spec = { detectors: ['A', 'B'], values: [1, 0.1, 0, 1] }
  const comp = { id: 'm', name: 'M', spec, origin: 'controls' as const, groupId: 'comp' }
  const d = newWorkspace()
  for (const [id, name, controls] of [
    ['comp', 'Comp', true],
    ['u', 'Unstim', false],
    ['s', 'Stim', false],
  ] as const) {
    d.groups[id] = { id, name, gates: {}, gateOrder: [], views: {}, tailored: {}, controls }
    d.groupOrder.push(id)
  }
  for (const s of [
    sample('c1', 'comp', ['A', 'B']),
    sample('u1', 'u', ['A', 'B'], 'm'),
    sample('u2', 'u', ['A']),
    sample('s1', 's', ['A', 'B']),
  ])
    d.samples[s.id] = s
  it('lists groups with usable samples and ticks all but controls', () => {
    const t = applyTargets(d, comp)
    expect(t.map((x) => [x.id, x.sampleIds.length, x.skipped, x.using])).toEqual([
      ['comp', 1, 0, 0],
      ['u', 1, 1, 1],
      ['s', 1, 0, 0],
    ])
    expect(defaultTargets(t, 'comp')).toEqual(['u', 's'])
  })
  it('counts the tri-state of a group', () => {
    const u = Object.values(d.samples).filter((s) => s.groupId === 'u')
    // u2 lacks detector B, so the one capable sample using it makes "all".
    expect(matrixUse(u, comp)).toEqual({ using: 1, eligible: 1, state: 'all' })
    const s = Object.values(d.samples).filter((x) => x.groupId === 's')
    expect(matrixUse(s, comp).state).toBe('none')
    expect(matrixUse([...s, sample('s2', 's', ['A', 'B'], 'm')], comp)).toMatchObject({
      using: 1,
      eligible: 2,
      state: 'some',
    })
  })
})

describe('computed matrix display', () => {
  it('reorders detectors to acquisition order', () => {
    const r = inParamOrder({ detectors: ['B', 'A'], values: [1, 0.2, 0.3, 1] }, ['A', 'B'])
    expect(r).toEqual({ detectors: ['A', 'B'], values: [1, 0.3, 0.2, 1] })
  })
  it('treats tiny values as noise', () => {
    expect(isNoise(-0.0001)).toBe(true)
    expect(isUnusual(-0.0001)).toBe(false)
    expect(isUnusual(-0.01)).toBe(true)
    expect(fmtCell(0.123456)).toBe('12.346')
    expect(fmtCell(-0.000001)).toBe('0')
  })
})
