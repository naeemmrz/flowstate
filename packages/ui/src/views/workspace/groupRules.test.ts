import { newWorkspace, type SampleDoc, type WorkspaceDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import {
  describeRule,
  fieldValues,
  looksLikeControls,
  planRule,
  ruleError,
  ruleFields,
  ruleMatcher,
  ruleMoves,
  ruleResort,
} from './groupRules'

const sample = (id: string, groupId: string, kw: Record<string, string> = {}) =>
  ({ id, name: id, groupId, keywords: kw, tags: {}, params: [] }) as unknown as SampleDoc

function doc(samples: SampleDoc[]): WorkspaceDoc {
  const d = newWorkspace()
  for (const s of samples) {
    d.samples[s.id] = s
    d.sampleOrder.push(s.id)
  }
  return d
}

describe('group rules', () => {
  const ss = [
    sample('Unstim_D1', 'all-samples', { 'TUBE NAME': 'Unstim', $CYT: 'X' }),
    sample('Stim_D1', 'all-samples', { 'TUBE NAME': 'Stim', $CYT: 'X' }),
    sample('Stim_D2', 'g2', { 'TUBE NAME': 'stim', $CYT: 'X' }),
  ]
  it('matches contains / equals / regex, case-insensitively', () => {
    const s = ss[1] as SampleDoc
    expect(ruleMatcher({ field: 'kw:TUBE NAME', op: 'contains', value: 'sti' })(s)).toBe(true)
    expect(ruleMatcher({ field: 'kw:TUBE NAME', op: 'equals', value: 'STIM' })(s)).toBe(true)
    expect(ruleMatcher({ field: 'name', op: 'regex', value: '^stim_' })(s)).toBe(true)
    expect(ruleMatcher({ field: 'name', op: 'regex', value: '^Un' })(s)).toBe(false)
    expect(ruleError({ field: 'name', op: 'regex', value: '(' })).toMatch(/regular expression/)
    expect(ruleMatcher({ field: 'name', op: 'regex', value: '(' })(s)).toBe(false)
    expect(describeRule({ field: 'kw:TUBE NAME', op: 'contains', value: 'Stim' })).toBe(
      'Tube name contains "Stim"',
    )
  })
  it('offers name and varying keywords; lists distinct values', () => {
    expect(ruleFields(ss)).toEqual(['name', 'kw:TUBE NAME'])
    expect(fieldValues(ss, 'kw:TUBE NAME')).toEqual(['Unstim', 'Stim'])
  })
  it('plans which samples match and which move', () => {
    const p = planRule(doc(ss), { field: 'kw:TUBE NAME', op: 'equals', value: 'stim' }, 'g2')
    expect(p.matches.map((s) => s.id)).toEqual(['Stim_D1', 'Stim_D2'])
    expect(p.moves.map((s) => s.id)).toEqual(['Stim_D1'])
  })
  it('sends new samples to the first matching rule group', () => {
    const d = doc(ss)
    d.groups.g2 = {
      id: 'g2',
      name: 'Stim',
      gates: {},
      gateOrder: [],
      views: {},
      tailored: {},
      rule: { field: 'name', op: 'contains', value: 'stim_' },
    }
    d.groupOrder.push('g2')
    const m = ruleMoves(d, ['Unstim_D1', 'Stim_D1', 'Stim_D2'])
    // Unstim_D1 contains "stim_" too: rules are plain text tests.
    expect(m.get('g2')).toEqual(['Unstim_D1', 'Stim_D1'])
  })
  it('a rule beats the group the file was imported into, unless it came as a folder', () => {
    const d = doc([sample('Stim_X', 'g1', { 'TUBE NAME': 'Stim' })])
    d.groups.g1 = {
      id: 'g1',
      name: 'Ctrl',
      gates: {},
      gateOrder: [],
      views: {},
      tailored: {},
      rule: { field: 'name', op: 'contains', value: 'ctrl' },
    }
    d.groups.g2 = {
      id: 'g2',
      name: 'Stim',
      gates: {},
      gateOrder: [],
      views: {},
      tailored: {},
      rule: { field: 'name', op: 'contains', value: 'stim_' },
    }
    d.groupOrder.push('g1', 'g2')
    expect(ruleMoves(d, ['Stim_X']).get('g2')).toEqual(['Stim_X'])
    expect(ruleMoves(d, ['Stim_X'], true).size).toBe(0)
  })
  it('after a tag change, samples leave a rule group they no longer match but not hand-made groups', () => {
    const tagged = (id: string, groupId: string, cond: string) =>
      ({ ...sample(id, groupId), tags: { Condition: cond } }) as SampleDoc
    const d = doc([
      tagged('a', 'ref', 'BCR-XL'),
      tagged('b', 'mine', 'BCR-XL'),
      tagged('c', 'stim', 'BCR-XL'),
    ])
    const g = (id: string, value?: string) => ({
      id,
      name: id,
      gates: {},
      gateOrder: [],
      views: {},
      tailored: {},
      ...(value ? { rule: { field: 'tag:Condition', op: 'equals' as const, value } } : {}),
    })
    d.groups.stim = g('stim', 'BCR-XL')
    d.groups.ref = g('ref', 'Reference')
    d.groups.mine = g('mine')
    d.groupOrder.push('stim', 'ref', 'mine')
    const m = ruleResort(d, ['a', 'b', 'c'], 'all-samples')
    expect([...m]).toEqual([['stim', ['a']]])
  })
  it('recognises compensation controls by name', () => {
    const c = [sample('Comp_BV421_CD3', 'x'), sample('Unstained', 'x')]
    expect(looksLikeControls('Group', c)).toBe(true)
    expect(looksLikeControls('Group', ss)).toBe(false)
    expect(looksLikeControls('Comp', ss)).toBe(true)
    expect(looksLikeControls('Comp', [sample('a', 'x')])).toBe(false)
  })
})
