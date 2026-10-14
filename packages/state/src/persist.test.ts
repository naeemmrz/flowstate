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
  it('fills layout style fields added later (point shape)', () => {
    const old = {
      schemaVersion: 2,
      layouts: { l1: { id: 'l1', style: { dotSize: 1, fontFamily: 'X' }, items: [] } },
    }
    const l = migrate(old).layouts.l1
    expect(l?.style.pointShape).toBe('circle')
    expect(l?.style.dotSize).toBe(1)
    expect(l?.style.fontFamily).toBe('X')
  })
  it('single-page layouts become one-page layouts', () => {
    const item = { id: 't', kind: 'text', x: 0, y: 0, w: 1, h: 1 }
    const old = { schemaVersion: 2, layouts: { l1: { id: 'l1', style: {}, items: [item] } } }
    const l = migrate(old).layouts.l1
    expect(l?.pages).toEqual([{ id: 'l1-p1', items: [item] }])
    expect(l && 'items' in l).toBe(false)
  })
  it('unknown documents start fresh', () => {
    expect(migrate({ schemaVersion: 1 }).layoutOrder).toEqual([])
  })
})
