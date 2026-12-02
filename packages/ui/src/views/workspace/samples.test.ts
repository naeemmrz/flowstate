import { describe, expect, it } from 'vitest'
import {
  compLabel,
  findDuplicates,
  groupLabel,
  keywordLabel,
  keywordNames,
  keywordPickerSections,
  rangeBetween,
  sortSamples,
  uniqueName,
} from './samples'

const s = (id: string, name: string, nEvents: number) =>
  ({ id, name, nEvents, params: [], keywords: { $CYT: 'x' }, tags: {}, groupId: 'g' }) as never

describe('workspace sample helpers', () => {
  it('flags later samples with the same name and event count', () => {
    const d = findDuplicates([s('1', 'A', 10), s('2', 'a', 10), s('3', 'A', 11)])
    expect([...d]).toEqual(['2'])
  })
  it('sorts numerically and naturally', () => {
    const list = [s('1', 'S10', 5), s('2', 'S2', 50), s('3', 'S1', 7)]
    expect(sortSamples(list, { key: 'name', dir: 'asc' }, () => '').map((x) => x.id)).toEqual([
      '3',
      '2',
      '1',
    ])
    expect(sortSamples(list, { key: 'nEvents', dir: 'desc' }, () => '').map((x) => x.id)).toEqual([
      '2',
      '3',
      '1',
    ])
  })
  it('selects ranges in either direction', () => {
    expect(rangeBetween(['a', 'b', 'c', 'd'], 'c', 'a')).toEqual(['a', 'b', 'c'])
  })
  it('lists keyword names with $ keywords first', () => {
    expect(keywordNames([{ keywords: { zeta: '1', $CYT: '2' } } as never])).toEqual([
      '$CYT',
      'zeta',
    ])
  })
  it('suffixes taken names', () => {
    expect(uniqueName('Dose', ['x'])).toBe('Dose')
    expect(uniqueName('Dose', ['dose', 'Dose 2'])).toBe('Dose 3')
  })
  it('orders the keyword picker: common, others, $PnX last', () => {
    const names = ['$P2N', 'zeta', '$P10N', '$CYT', 'TUBE NAME', '$DATE', '$BTIM']
    expect(keywordPickerSections(names)).toEqual([
      { label: 'Common', names: ['$DATE', '$CYT', 'TUBE NAME'] },
      { label: 'Keywords', names: ['$BTIM', 'zeta'] },
      { label: 'Parameter keywords ($PnX)', names: ['$P2N', '$P10N'] },
    ])
    expect(keywordPickerSections(names, 'tube')).toEqual([
      { label: 'Common', names: ['TUBE NAME'] },
    ])
  })
})

describe('labels', () => {
  it('gives common keywords friendly names and keeps the rest', () => {
    expect(keywordLabel('$DATE')).toBe('Date')
    expect(keywordLabel('$cyt')).toBe('Cytometer')
    expect(keywordLabel('CUSTOM')).toBe('CUSTOM')
  })
  it('shows the default group in sentence case', () => {
    expect(groupLabel('All Samples')).toBe('All samples')
    expect(groupLabel('Treated')).toBe('Treated')
  })
})

describe('compLabel', () => {
  it('names a file matrix as the Compensation view does', () => {
    expect(compLabel({ name: 'fortessa_fcs30 (acquisition)', origin: 'acquisition' })).toBe(
      'Spillover matrix from the file (fortessa_fcs30)',
    )
    expect(compLabel({ name: 'Edited 1', origin: 'manual' })).toBe('Edited 1')
  })
})
