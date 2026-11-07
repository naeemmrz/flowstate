import { describe, expect, it } from 'vitest'
import { newWorkspace } from './document'
import { checkDoc, ProjectError } from './validate'

const lin = { type: 'linear' }
const rect = (id: string, parent: string | null, name: unknown = id) => ({
  id,
  name,
  parent,
  dims: [
    { param: 'A', transform: lin },
    { param: 'B', transform: lin },
  ],
  shape: { kind: 'rect', x: [0, 1], y: [null, 2] },
})
const sample = (id: string, extra: object = {}) => ({
  id,
  name: id,
  nEvents: 10,
  params: [
    {
      index: 1,
      name: 'A',
      stain: null,
      range: 1,
      kind: 'fluor',
      min: 0,
      max: 1,
      p01: 0,
      p99: 1,
      log_decoded: false,
    },
  ],
  keywords: {},
  spillover: null,
  fcsKey: `k-${id}`,
  groupId: 'all-samples',
  compensationId: null,
  transforms: {},
  tags: {},
  ...extra,
})

describe('checkDoc', () => {
  it('passes a fresh document unchanged', () => {
    const d = newWorkspace()
    const r = checkDoc(d)
    expect(r.notes).toEqual([])
    expect(r.doc).toEqual(d)
  })
  it('refuses newer, missing and non-numeric schema versions', () => {
    const e = (() => {
      try {
        checkDoc({ ...newWorkspace(), schemaVersion: 3 })
      } catch (x) {
        return x
      }
    })()
    expect(e).toBeInstanceOf(ProjectError)
    expect((e as ProjectError).reason).toBe('newer')
    expect(() => checkDoc({ ...newWorkspace(), schemaVersion: undefined })).toThrow(/no schema/)
    expect(() => checkDoc('x')).toThrow(/damaged/)
    expect(() => checkDoc({ schemaVersion: 2, samples: 'abc' })).toThrow(/samples cannot be read/)
  })
  it('drops unreadable samples with a note (the b4-chaos-1 file)', () => {
    const raw = {
      ...newWorkspace(),
      samples: { x: { id: 'x', name: 5, nEvents: 'abc', params: null }, ok: sample('ok') },
      sampleOrder: ['x', 'ok'],
    }
    const r = checkDoc(raw)
    expect(Object.keys(r.doc.samples)).toEqual(['ok'])
    expect(r.doc.sampleOrder).toEqual(['ok'])
    expect(r.notes).toEqual(['Dropped 1 sample that could not be read (“x”)'])
  })
  it('repairs samples: missing group, comp, tags', () => {
    const raw = {
      ...newWorkspace(),
      samples: { s: sample('s', { groupId: 'gone', compensationId: 'nope', tags: undefined }) },
    }
    const r = checkDoc(raw)
    const s = r.doc.samples.s
    expect(s?.groupId).toBe('all-samples')
    expect(s?.compensationId).toBeNull()
    expect(s?.tags).toEqual({})
    expect(r.doc.sampleOrder).toEqual(['s'])
    expect(r.notes).toHaveLength(2)
  })
  it('drops gates whose parent is missing, with their children, and parent loops', () => {
    const d = newWorkspace()
    const g = d.groups['all-samples']
    if (!g) throw new Error('no group')
    const raw = {
      ...d,
      groups: {
        'all-samples': {
          ...g,
          gates: {
            a: rect('a', null),
            b: rect('b', 'nope'),
            c: rect('c', 'b'),
            l1: rect('l1', 'l2'),
            l2: rect('l2', 'l1'),
            n: rect('n', 'a', null),
          },
          gateOrder: ['a', 'b', 'c', 'zz'],
        },
      },
    }
    const r = checkDoc(raw)
    const out = r.doc.groups['all-samples']
    expect(Object.keys(out?.gates ?? {}).sort()).toEqual(['a', 'n'])
    expect(out?.gateOrder).toEqual(['a', 'n'])
    expect(out?.gates.n?.name).toBe('Unnamed gate')
    expect(r.notes.join('\n')).toMatch(/Dropped 3 gates whose parent population was missing/)
    expect(r.notes.join('\n')).toMatch(/parent loop/)
  })
  it('moves tables of missing groups home, drops unreadable layout items', () => {
    const raw = {
      ...newWorkspace(),
      tables: { t: { id: 't', name: 'T', groupId: 'gone', columns: [] } },
      layouts: {
        l: {
          id: 'l',
          name: 'L',
          groupId: 'all-samples',
          style: {},
          items: [{ id: 'i', kind: 'text', x: 0, y: 0, w: 1, h: 1, text: 'hi' }, { kind: 'plot' }],
        },
      },
      layoutOrder: ['l'],
    }
    const r = checkDoc(raw)
    expect(r.doc.tables.t?.groupId).toBe('all-samples')
    expect(r.doc.layouts.l?.pages[0]?.items).toHaveLength(1)
    expect(r.doc.layouts.l?.style.pointShape).toBe('circle')
    expect(r.notes).toHaveLength(2)
  })
  it('keeps chart layout items and drops ones without a chart id', () => {
    const base = { x: 0, y: 0, w: 100, h: 80 }
    const raw = {
      ...newWorkspace(),
      layouts: {
        l: {
          id: 'l',
          name: 'L',
          groupId: 'all-samples',
          style: {},
          items: [
            { id: 'a', kind: 'chart', chartId: 'c1', ...base },
            { id: 'b', kind: 'chart', ...base },
          ],
        },
      },
      layoutOrder: ['l'],
    }
    const items = checkDoc(raw).doc.layouts.l?.pages[0]?.items
    expect(items?.map((i) => i.id)).toEqual(['a'])
  })
  it('reports unknown top-level entries (the b4-chaos-16 file)', () => {
    const r = checkDoc({ ...newWorkspace(), gates: { g: { parentId: 'nope' } } })
    expect(r.notes).toEqual(['Ignored 1 unknown entry (“gates”)'])
  })
  it('keeps tailored gates (sample -> gate -> shape) of existing samples and gates', () => {
    const d = newWorkspace()
    const g = d.groups['all-samples']
    if (!g) throw new Error('no group')
    const shape = { kind: 'rect', x: [0, 1], y: [0, 1] }
    const raw = {
      ...d,
      samples: { s: sample('s') },
      groups: {
        'all-samples': {
          ...g,
          gates: { a: rect('a', null) },
          gateOrder: ['a'],
          tailored: { s: { a: shape, gone: shape }, nobody: { a: shape } },
        },
      },
    }
    expect(checkDoc(raw).doc.groups['all-samples']?.tailored).toEqual({ s: { a: shape } })
  })
})

describe('diffSettings', () => {
  const step = {
    id: 's1',
    kind: 'analysis',
    name: 'FlowSOM 1',
    sampleIds: [],
    request: {},
    columns: [],
    summary: null,
    createdAt: 1,
  }
  it('keeps the settings of an existing step and drops bad fields and unknown steps', () => {
    const raw = {
      ...newWorkspace('x'),
      steps: { s1: step },
      stepOrder: ['s1'],
      diffSettings: {
        s1: { measure: 'state', test: 'limma', by: 'tag:Condition', markers: ['a', 3], junk: 1 },
        gone: { measure: 'abundance' },
      },
    }
    const { doc } = checkDoc(raw)
    expect(doc.diffSettings).toEqual({
      s1: { measure: 'state', test: 'limma', by: 'tag:Condition', markers: ['a'] },
    })
  })
})

describe('paramMap', () => {
  it('keeps mappings onto existing parameters and drops the rest with a note', () => {
    const raw = {
      ...newWorkspace(),
      samples: { s: sample('s', { paramMap: { X: 'A', Y: 'gone', A: 'A', Z: 5 } }) },
    }
    const r = checkDoc(raw)
    expect(r.doc.samples.s?.paramMap).toEqual({ X: 'A' })
    expect(r.notes.length).toBe(1)
  })
  it('keeps the first of two parameters mapped onto one channel', () => {
    const raw = {
      ...newWorkspace(),
      samples: { s: sample('s', { paramMap: { X: 'A', W: 'A' } }) },
    }
    const r = checkDoc(raw)
    expect(r.doc.samples.s?.paramMap).toEqual({ X: 'A' })
    expect(r.notes.length).toBe(1)
  })
  it('opens projects without any mapping unchanged', () => {
    const raw = { ...newWorkspace(), samples: { s: sample('s') } }
    const r = checkDoc(raw)
    expect(r.doc.samples.s?.paramMap).toBeUndefined()
    expect(r.notes).toEqual([])
  })
})
