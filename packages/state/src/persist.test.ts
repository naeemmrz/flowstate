import { describe, expect, it } from 'vitest'
import { apply } from './commands'
import { DEFAULT_CONTOUR, DEFAULT_LAYOUT_STYLE, newWorkspace, resolveContour } from './document'
import {
  autosaveOverflow,
  exportBundle,
  fcsKeyOf,
  migrate,
  readBundle,
  registerProjectExtra,
  storeBundle,
} from './persist'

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
  it('new layouts default to 2.5 pt points; a stored size (the old 0.7) is kept, a missing one filled', () => {
    expect(DEFAULT_LAYOUT_STYLE.dotSize).toBe(2.5)
    const old = {
      schemaVersion: 2,
      layouts: {
        a: { id: 'a', style: { dotSize: 0.7 }, items: [] },
        b: { id: 'b', style: {}, items: [] },
      },
    }
    const d = migrate(old)
    expect(d.layouts.a?.style.dotSize).toBe(0.7)
    expect(d.layouts.b?.style.dotSize).toBe(2.5)
    expect(d.layouts.b?.style.contourLevels).toBe(9)
  })
  it('resolves contour options: plot over page over defaults, clamped to the ranges', () => {
    expect(resolveContour()).toEqual(DEFAULT_CONTOUR)
    const r = resolveContour(
      { contourLevels: 5, contourFill: true },
      { contourLevels: 40, contourWidth: -2, contourSmooth: null },
    )
    expect(r.contourLevels).toBe(20)
    expect(r.contourWidth).toBe(0.5)
    expect(r.contourSmooth).toBe(1)
    expect(r.contourFill).toBe(true)
    expect(resolveContour({ contourLevels: 1 }).contourLevels).toBe(3)
  })
  it('single-page layouts become one-page layouts', () => {
    const item = { id: 't', kind: 'text', x: 0, y: 0, w: 1, h: 1 }
    const old = { schemaVersion: 2, layouts: { l1: { id: 'l1', style: {}, items: [item] } } }
    const l = migrate(old).layouts.l1
    expect(l?.pages).toEqual([{ id: 'l1-p1', items: [item] }])
    expect(l && 'items' in l).toBe(false)
  })
  it('refuses documents it cannot read instead of starting fresh', () => {
    expect(() => migrate({ schemaVersion: 1 })).toThrow(/schema 1/)
    expect(() => migrate({ schemaVersion: 3 })).toThrow(/newer FlowState \(schema 3\)/)
    expect(() => migrate({ id: 'x' })).toThrow(/no schema version/)
    expect(() => migrate(null)).toThrow(/damaged/)
  })
})

describe('fcsKeyOf', () => {
  it('maps chunk keys and manifests to their file key', () => {
    expect(fcsKeyOf('abc/0')).toBe('abc')
    expect(fcsKeyOf('abc/12')).toBe('abc')
    expect(fcsKeyOf('abc')).toBe('abc')
  })
})

describe('autosaveOverflow', () => {
  const e = (docId: string, savedAt: number, samples = 1) => ({
    docId,
    name: docId,
    savedAt,
    samples,
  })
  it('keeps at most five slots, dropping empty projects first, then the oldest', () => {
    const index = [e('now', 9), e('a', 8), e('b', 7, 0), e('c', 6), e('d', 5), e('f', 4)]
    expect(autosaveOverflow(index, 'now').map((x) => x.docId)).toEqual(['b'])
    const full = [e('now', 9), e('a', 8), e('c', 6), e('d', 5), e('f', 4), e('g', 3)]
    expect(autosaveOverflow(full, 'now').map((x) => x.docId)).toEqual(['g'])
    expect(autosaveOverflow(index.slice(0, 5), 'now')).toEqual([])
  })
  it('never drops the slot of a project open in another tab', () => {
    const full = [e('now', 9), e('a', 8), e('c', 6), e('d', 5), e('f', 4), e('g', 3)]
    expect(autosaveOverflow(full, 'now', new Set(['g'])).map((x) => x.docId)).toEqual(['f'])
  })
})

describe('project extras (presets travel in project.json)', () => {
  it('writes registered extras next to the document and hands them back on open', async () => {
    const seen: unknown[] = []
    registerProjectExtra({
      key: 'testExtra',
      write: (d) => (d.presetIds?.length ? d.presetIds.map((id) => ({ id })) : undefined),
      read: (v) => void seen.push(v),
    })
    let doc = newWorkspace('P')
    // nothing tracked: nothing embedded, the document is untouched
    const plain = readBundle(await exportBundle(doc))
    expect(plain.projectExtras).toEqual({})
    doc = apply(doc, { type: 'trackPresets', ids: ['a', 'b', 'a'] }).doc
    expect(doc.presetIds).toEqual(['a', 'b'])
    const b = readBundle(await exportBundle(doc))
    expect(b.projectExtras).toEqual({ testExtra: [{ id: 'a' }, { id: 'b' }] })
    expect('testExtra' in (b.doc as unknown as Record<string, unknown>)).toBe(false)
    expect(b.doc.presetIds).toEqual(['a', 'b'])
    await storeBundle(b)
    expect(seen).toEqual([[{ id: 'a' }, { id: 'b' }]])
  })
})
