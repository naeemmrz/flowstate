import { describe, expect, it } from 'vitest'
import { matchSampleTable, parseSampleTable } from './sampleTable'

const samples = [
  { id: 'a', name: 'P1_BCR-XL.fcs' },
  { id: 'b', name: 'P1_Reference' },
]

describe('parseSampleTable', () => {
  it('finds the delimiter and strips quotes and a byte-order mark', () => {
    for (const sep of [',', '\t', ';']) {
      const t = parseSampleTable(`﻿file${sep}"Condition"${sep}Patient\nx.fcs${sep}A${sep}P1\n`)
      expect(t?.header).toEqual(['file', 'Condition', 'Patient'])
      expect(t?.rows).toEqual([['x.fcs', 'A', 'P1']])
    }
  })
  it('keeps a quoted delimiter inside the cell', () => {
    expect(parseSampleTable('file,note\nx,"a, b"')?.rows[0]).toEqual(['x', 'a, b'])
  })
  it('rejects text with no data row or a single column', () => {
    expect(parseSampleTable('file,Condition')).toBeNull()
    expect(parseSampleTable('a\nb')).toBeNull()
  })
})

describe('matchSampleTable', () => {
  it('matches by name ignoring extension and case, and reports the rest', () => {
    const t = parseSampleTable(
      'Sample,Condition,Patient\np1_bcr-xl,BCR-XL,P1\nP1_Reference.fcs,Reference,P1\nghost,x,y',
    )
    if (!t) throw new Error('table')
    const m = matchSampleTable(t, samples)
    expect(m.keyColumn).toBe('Sample')
    expect(m.tags).toEqual(['Condition', 'Patient'])
    expect(m.matched).toBe(2)
    expect(m.unmatched).toEqual(['ghost'])
    expect(m.assignments).toContainEqual({ id: 'a', key: 'Condition', value: 'BCR-XL' })
    expect(m.assignments).toHaveLength(4)
  })
  it('uses the first column when no column is called file or sample', () => {
    const t = parseSampleTable('id,Dose\nP1_Reference,10')
    if (!t) throw new Error('table')
    expect(matchSampleTable(t, samples).assignments).toEqual([
      { id: 'b', key: 'Dose', value: '10' },
    ])
  })
  it('prefers the file column over a name column to its left, and matches paths', () => {
    const t = parseSampleTable('Name,File,Dose\nfoo,C:\\data\\P1_Reference.fcs,5')
    if (!t) throw new Error('table')
    const m = matchSampleTable(t, samples)
    expect(m.keyColumn).toBe('File')
    expect(m.assignments).toContainEqual({ id: 'b', key: 'Name', value: 'foo' })
  })
  it('skips empty cells and counts repeated rows', () => {
    const t = parseSampleTable('file,A,B\nP1_Reference,x,\nP1_Reference,,y')
    if (!t) throw new Error('table')
    const m = matchSampleTable(t, samples)
    expect(m.duplicates).toBe(1)
    expect(m.assignments).toEqual([
      { id: 'b', key: 'A', value: 'x' },
      { id: 'b', key: 'B', value: 'y' },
    ])
  })
  it('exact case wins over a case-only match', () => {
    const t = parseSampleTable('file,A\ndup,1')
    if (!t) throw new Error('table')
    const m = matchSampleTable(t, [
      { id: 'u', name: 'DUP.fcs' },
      { id: 'l', name: 'dup.fcs' },
    ])
    expect(m.assignments).toEqual([{ id: 'l', key: 'A', value: '1' }])
  })
  it('a comma inside a tab-separated header does not change the delimiter', () => {
    const t = parseSampleTable('file\tNote, long\tDose\nx.fcs\ta\t1')
    expect(t?.header).toEqual(['file', 'Note, long', 'Dose'])
  })
})
