import { newWorkspace, type SampleDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import {
  acquisitionVariants,
  canDeleteComp,
  deleteFallback,
  detectorLabels,
  editedName,
  groupEntries,
  groupMode,
  specKey,
  visibleDetectors,
} from './groups'

const spec = (v: number) => ({ detectors: ['A-A', 'B-A'], values: [1, v, 0, 1] })
const sample = (id: string, sp: ReturnType<typeof spec> | null, comp: string | null) =>
  ({
    id,
    name: id,
    groupId: 'g',
    spillover: sp,
    compensationId: comp,
    params: [],
  }) as unknown as SampleDoc

describe('compensation groups', () => {
  it('collapses identical acquisition matrices into one variant', () => {
    const v = acquisitionVariants([
      sample('a', spec(0.1), null),
      sample('b', spec(0.1), null),
      sample('c', spec(0.2), null),
      sample('d', null, null),
    ])
    expect(v.map((x) => x.sampleIds)).toEqual([['a', 'b'], ['c']])
  })
  it('derives the group mode', () => {
    const doc = newWorkspace()
    doc.compensations.x = { id: 'x', name: 'x', spec: spec(0.1), origin: 'acquisition' }
    doc.compensations.y = { id: 'y', name: 'y', spec: spec(0.5), origin: 'manual' }
    expect(groupMode(doc, [sample('a', spec(0.1), null)])).toBe('none')
    expect(groupMode(doc, [sample('a', spec(0.1), 'x')])).toBe('acquisition')
    expect(groupMode(doc, [sample('a', spec(0.1), 'y')])).toBe('edit')
  })
  it('filters Height / Area detectors', () => {
    const d = ['FSC-A', 'FSC-H', 'VL1-A', 'VL1-H', 'Time']
    expect(visibleDetectors(d, 'both')).toEqual([0, 1, 2, 3, 4])
    expect(visibleDetectors(d, 'area')).toEqual([0, 2, 4])
    expect(visibleDetectors(d, 'height')).toEqual([1, 3, 4])
  })
  it('names edited matrices YYYYMMDD_edited, avoiding clashes', () => {
    const now = new Date(2026, 9, 14, 10)
    expect(editedName([], now)).toBe('20261014_edited')
    expect(editedName(['20261014_edited'], now)).toBe('20261014_edited_2')
    expect(editedName(['20261014_edited', '20261014_edited_2'], now)).toBe('20261014_edited_3')
  })
  it('lists a group as acquisition matrix plus its own edited copies, flagging the one in use', () => {
    const doc = newWorkspace()
    doc.groups.g = { ...doc.groups[doc.groupOrder[0] as string], id: 'g', name: 'G' } as never
    doc.compensations.x = { id: 'x', name: 'Acq', spec: spec(0.1), origin: 'acquisition' }
    doc.compensations.e = { id: 'e', name: 'ed', spec: spec(0.3), origin: 'manual', groupId: 'g' }
    doc.compensations.o = {
      id: 'o',
      name: 'other',
      spec: spec(0.3),
      origin: 'manual',
      groupId: 'h',
    }
    doc.compensationOrder = ['x', 'e', 'o']
    doc.samples.a = sample('a', spec(0.1), 'x')
    let es = groupEntries(doc, 'g')
    expect(es.map((e) => [e.label, e.inUse])).toEqual([
      ['Spillover matrix from the file', true],
      ['ed', false],
    ])
    doc.samples.a = sample('a', spec(0.1), 'e')
    es = groupEntries(doc, 'g')
    expect(es.map((e) => e.inUse)).toEqual([false, true])
  })
  it('labels detectors with their marker', () => {
    const s = {
      params: [
        { name: 'BL1-A', stain: 'CD3 FITC' },
        { name: 'FSC-A', stain: null },
        { name: 'RL1-A', stain: 'RL1-A' },
      ],
    } as unknown as SampleDoc
    expect(detectorLabels([s])).toEqual({ 'BL1-A': 'CD3 FITC' })
  })
  it('lets every matrix but the acquisition matrix be deleted', () => {
    const c = (origin: 'acquisition' | 'manual' | 'controls' | 'import') => ({
      id: origin,
      name: origin,
      spec: spec(0.1),
      origin,
    })
    expect(canDeleteComp(c('acquisition'))).toBe(false)
    expect(canDeleteComp(c('manual'))).toBe(true)
    expect(canDeleteComp(c('controls'))).toBe(true)
    expect(canDeleteComp(c('import'))).toBe(true)
    expect(canDeleteComp(undefined)).toBe(false)
  })
  it('sends the users of a deleted matrix back to their acquisition matrix', () => {
    const doc = newWorkspace()
    doc.compensations.x = { id: 'x', name: 'Acq', spec: spec(0.1), origin: 'acquisition' }
    doc.compensations.e = { id: 'e', name: 'ed', spec: spec(0.3), origin: 'manual' }
    doc.samples.a = sample('a', spec(0.1), 'e')
    doc.samples.b = sample('b', spec(0.2), 'e')
    doc.samples.c = sample('c', spec(0.2), 'e')
    doc.samples.d = sample('d', null, 'e')
    doc.samples.f = sample('f', spec(0.1), 'x')
    let n = 0
    const r = deleteFallback(doc, 'e', () => `new${++n}`)
    // a reuses the existing acquisition matrix; b and c share one new one; d has none
    expect(r.fallback).toEqual({ a: 'x', b: 'new1', c: 'new1', d: null })
    expect(r.add.map((c) => [c.id, c.origin, specKey(c.spec)])).toEqual([
      ['new1', 'acquisition', specKey(spec(0.2))],
    ])
    expect(deleteFallback(doc, 'x', () => 'z').fallback).toEqual({ f: 'z' })
  })
  it('keys specs stably', () => {
    expect(specKey(spec(0.1))).toBe(specKey(spec(0.1)))
    expect(specKey(spec(0.1))).not.toBe(specKey(spec(0.2)))
  })
})

import { controlsName } from './groups'

describe('controls matrix names', () => {
  it('are dated YYYYMMDD and numbered when taken', () => {
    const d = new Date(2026, 9, 21)
    expect(controlsName([], d)).toBe('From controls 20261021')
    expect(controlsName(['From controls 20261021'], d)).toBe('From controls 20261021 (2)')
  })
})
