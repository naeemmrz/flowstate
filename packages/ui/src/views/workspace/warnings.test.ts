import { describe, expect, it } from 'vitest'
import { shorten, summariseImporter, summarisePerSample } from './warnings'

describe('importer warning summaries', () => {
  it('merges skipped gates with the same reason and keeps the raw text', () => {
    const raw = [
      "gate 'CD3+' skipped: a rectangle gate needs two dimensions",
      "gate 'CD4+' skipped: a rectangle gate needs two dimensions",
      "gate 'Q1' skipped: unknown parameter FJ-X",
    ]
    const items = summariseImporter(raw)
    expect(items.map((i) => i.summary)).toEqual([
      '2 gates skipped: a rectangle gate needs two dimensions',
      '1 gate skipped: unknown parameter FJ-X',
    ])
    expect(items[0]?.raw).toEqual(raw.slice(0, 2))
  })
  it('names the two boolean cases plainly and passes other messages through', () => {
    const items = summariseImporter([
      "boolean population 'A/B' has no dependents; skipped",
      "boolean population 'C' skipped: it refers to unknown population 'D'",
      'this workspace contains no samples: there is nothing to import',
    ])
    expect(items[0]?.summary).toBe('1 boolean population skipped: it has no dependents')
    expect(items[1]?.summary).toBe(
      '1 boolean population skipped: it refers to an unknown population',
    )
    expect(items[2]?.summary).toBe('this workspace contains no samples: there is nothing to import')
  })
  it('never lets a long message through as one wall of text', () => {
    const long = `Something went wrong ${'with a very long explanation '.repeat(30)}`
    const [it] = summariseImporter([long])
    expect((it?.summary.length ?? 0) <= 111).toBe(true)
    expect(it?.summary.endsWith('…')).toBe(true)
    expect(it?.raw).toEqual([long])
    expect(shorten('short one')).toBe('short one')
  })
  it('summarises per sample with a count of the remaining notes', () => {
    const items = summarisePerSample([
      { name: 'a.fcs', message: 'FL1: 12 events have NaN or infinite values (not shown in plots)' },
      { name: 'a.fcs', message: 'Time ticks look odd' },
      { name: 'b.fcs', message: 'Spillover matrix names a detector (X)' },
    ])
    expect(items).toHaveLength(2)
    expect(items[0]?.summary).toBe(
      'a.fcs: FL1: 12 events have NaN or infinite values (not shown in plots) (and 1 more note)',
    )
    expect(items[0]?.raw).toHaveLength(2)
    expect(items[1]?.summary).toBe('b.fcs: Spillover matrix names a detector (X)')
  })
})
