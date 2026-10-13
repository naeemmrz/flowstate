import { describe, expect, it } from 'vitest'
import { migrate } from './persist'

describe('migrate', () => {
  it('fills fields added after the first v2 documents', () => {
    const old = { schemaVersion: 2, id: 'x', name: 'old', rev: 3, samples: {}, sampleOrder: [] }
    const d = migrate(old)
    expect(d.id).toBe('x')
    expect(d.layouts).toEqual({})
    expect(d.layoutOrder).toEqual([])
    expect(d.groups).toBeDefined()
  })
  it('unknown documents start fresh', () => {
    expect(migrate({ schemaVersion: 1 }).layoutOrder).toEqual([])
  })
})
