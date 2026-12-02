import type { Gate } from '@flowstate/schemas'
import { describe, expect, it } from 'vitest'
import { apply, type History, redo, reduce, undo } from './commands'
import {
  DEFAULT_GROUP_ID,
  type GateDoc,
  type LayoutDoc,
  layoutSheet,
  layoutSheets,
  newId,
  newLayout,
  newWorkspace,
  pageDims,
  type SampleDoc,
  sheetSample,
} from './document'
import { descendants, gatesForSample, populationPath } from './selectors'

const sample = (id: string): SampleDoc => ({
  id,
  name: `s-${id}`,
  nEvents: 10,
  params: [],
  keywords: {},
  spillover: null,
  fcsKey: id,
  groupId: DEFAULT_GROUP_ID,
  compensationId: null,
  transforms: {},
  tags: {},
})
const dim = { param: 'FSC-A', transform: { type: 'linear' } as const }
const rect = (id: string, parent: string | null, x0 = 0): GateDoc => ({
  id,
  name: id,
  parent,
  dims: [dim, { ...dim, param: 'SSC-A' }],
  shape: { kind: 'rect', x: [x0, 10], y: [0, 10] },
})

describe('command log', () => {
  it('apply → undo returns a deep-equal document; redo re-applies', () => {
    const d0 = newWorkspace('A')
    const id = newId()
    const a1 = apply(d0, { type: 'addSample', sample: sample(id) })
    const a2 = apply(a1.doc, { type: 'renameSample', id, name: 's1-renamed' })
    let h: History = { past: [a1.entry, a2.entry], future: [] }
    expect(a2.doc.samples[id]?.name).toBe('s1-renamed')
    expect(a2.doc.rev).toBe(2)

    let r = undo(a2.doc, h)
    expect(r.doc).toEqual(a1.doc)
    r = undo(r.doc, r.history)
    expect(r.doc).toEqual(d0)
    h = r.history
    expect(h.future).toHaveLength(2)
    r = redo(r.doc, h)
    r = redo(r.doc, r.history)
    expect(r.doc).toEqual(a2.doc)
  })

  it('gates: tree, tailoring, cascading removal', () => {
    const d = newWorkspace()
    const run = (cmd: Parameters<typeof reduce>[1]) => reduce(d, cmd)
    run({ type: 'addSample', sample: sample('s1') })
    run({ type: 'addSample', sample: sample('s2') })
    for (const g of [rect('cells', null), rect('live', 'cells'), rect('cd3', 'live')]) {
      run({ type: 'addGate', groupId: DEFAULT_GROUP_ID, gate: g })
    }
    const bool: GateDoc = {
      id: 'b',
      name: 'b',
      parent: null,
      dims: [],
      shape: { kind: 'boolean', op: 'not', operands: ['cd3'] },
    }
    run({ type: 'addGate', groupId: DEFAULT_GROUP_ID, gate: bool })
    const g = d.groups[DEFAULT_GROUP_ID]
    if (!g) throw new Error('group')
    expect(descendants(g.gates, 'cells')).toEqual(['live', 'cd3'])
    expect(populationPath(g.gates, 'cd3')).toBe('/cells/live/cd3')

    run({
      type: 'tailorGate',
      groupId: DEFAULT_GROUP_ID,
      sampleId: 's2',
      gateId: 'live',
      shape: { kind: 'rect', x: [5, 10], y: [0, 10] },
    })
    const first = gatesForSample(d, 's1').find((x: Gate) => x.id === 'live')
    const second = gatesForSample(d, 's2').find((x: Gate) => x.id === 'live')
    expect(first?.shape).toMatchObject({ x: [0, 10] })
    expect(second?.shape).toMatchObject({ x: [5, 10] })

    run({ type: 'removeGate', groupId: DEFAULT_GROUP_ID, gateId: 'live' })
    expect(Object.keys(g.gates).sort()).toEqual(['cells'])
    expect(g.tailored.s2).toEqual({})
  })
})

describe('convertGateToPolygon', () => {
  it('turns a finite rect (and its tailored overrides) into a 4-vertex polygon, undoably', () => {
    const d = newWorkspace()
    const g = DEFAULT_GROUP_ID
    const r = (c: Parameters<typeof reduce>[1]) => reduce(d, c)
    r({ type: 'addSample', sample: sample('s') })
    r({ type: 'addGate', groupId: g, gate: rect('a', null) })
    r({
      type: 'tailorGate',
      groupId: g,
      sampleId: 's',
      gateId: 'a',
      shape: rect('a', null, 2).shape,
    })
    r({ type: 'convertGateToPolygon', groupId: g, gateId: 'a' })
    expect(d.groups[g]?.gates.a?.shape).toEqual({
      kind: 'polygon',
      points: [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ],
    })
    expect(d.groups[g]?.tailored.s?.a?.kind).toBe('polygon')
  })

  it('leaves open-ended rects (quadrants, half-planes) alone', () => {
    const d = newWorkspace()
    const g = DEFAULT_GROUP_ID
    const open: GateDoc = { ...rect('q', null), shape: { kind: 'rect', x: [null, 5], y: [0, 10] } }
    reduce(d, { type: 'addGate', groupId: g, gate: open })
    reduce(d, { type: 'convertGateToPolygon', groupId: g, gateId: 'q' })
    expect(d.groups[g]?.gates.q?.shape.kind).toBe('rect')
  })
})

describe('layouts', () => {
  it('add, update and remove with undo', () => {
    const d0 = newWorkspace()
    const layout = newLayout('l1', 'Figure 1', DEFAULT_GROUP_ID)
    const a1 = apply(d0, { type: 'addLayout', layout })
    expect(a1.doc.layoutOrder).toEqual(['l1'])
    const a2 = apply(a1.doc, {
      type: 'updateLayout',
      id: 'l1',
      patch: {
        name: 'Fig 1b',
        pages: [
          {
            id: 'p1',
            items: [
              {
                id: 't',
                kind: 'text',
                x: 1,
                y: 2,
                w: 30,
                h: 12,
                text: 'hi',
                fontSize: 10,
                bold: false,
                color: '#000',
                align: 'left',
              },
            ],
          },
        ],
      },
    })
    expect(a2.doc.layouts.l1?.pages[0]?.items).toHaveLength(1)
    const a3 = apply(a2.doc, { type: 'removeLayout', id: 'l1' })
    expect(a3.doc.layouts.l1).toBeUndefined()
    expect(a3.doc.layoutOrder).toEqual([])
    const back = undo(a3.doc, { past: [a1.entry, a2.entry, a3.entry], future: [] })
    expect(back.doc).toEqual(a2.doc)
  })

  it('pages: add, set items, move, remove (never the last) with undo', () => {
    const a0 = apply(newWorkspace(), {
      type: 'addLayout',
      layout: newLayout('l', 'F', DEFAULT_GROUP_ID),
    })
    const first = a0.doc.layouts.l?.pages[0]?.id as string
    const a1 = apply(a0.doc, { type: 'addLayoutPage', id: 'l', page: { id: 'p2', items: [] } })
    const a2 = apply(a1.doc, {
      type: 'addLayoutPage',
      id: 'l',
      page: { id: 'p3', items: [] },
      index: 0,
    })
    expect(a2.doc.layouts.l?.pages.map((p) => p.id)).toEqual(['p3', first, 'p2'])
    const a3 = apply(a2.doc, { type: 'moveLayoutPage', id: 'l', pageId: 'p3', to: 2 })
    expect(a3.doc.layouts.l?.pages.map((p) => p.id)).toEqual([first, 'p2', 'p3'])
    const text = {
      id: 't',
      kind: 'text' as const,
      x: 0,
      y: 0,
      w: 10,
      h: 10,
      text: 'x',
      fontSize: 9,
      bold: false,
      color: '#000',
      align: 'left' as const,
    }
    const a4 = apply(a3.doc, { type: 'setLayoutItems', id: 'l', pageId: 'p2', items: [text] })
    const l4 = a4.doc.layouts.l as LayoutDoc
    expect(layoutSheet(l4, 'p2').items).toHaveLength(1)
    expect(layoutSheet(l4, first).items).toHaveLength(0)
    expect(layoutSheet(l4, 'missing').pageId).toBe(first)
    expect(layoutSheets(l4).map((s) => s.pageId)).toEqual([first, 'p2', 'p3'])
    let d = a4.doc
    for (const id of ['p2', 'p3', first])
      d = apply(d, { type: 'removeLayoutPage', id: 'l', pageId: id }).doc
    expect(d.layouts.l?.pages).toHaveLength(1)
    const back = undo(a4.doc, { past: [a3.entry, a4.entry], future: [] })
    expect(back.doc).toEqual(a3.doc)
  })

  it('pages can be pinned to a sample, and applied to all samples in one undo step', () => {
    let d = newWorkspace()
    for (const id of ['a', 'b', 'c']) d = apply(d, { type: 'addSample', sample: sample(id) }).doc
    const a0 = apply(d, { type: 'addLayout', layout: newLayout('l', 'F', DEFAULT_GROUP_ID) })
    const first = a0.doc.layouts.l?.pages[0]?.id as string
    const a1 = apply(a0.doc, { type: 'addLayoutPage', id: 'l', page: { id: 'end', items: [] } })
    expect(layoutSheet(a1.doc.layouts.l as LayoutDoc, first).sample).toBeNull()
    expect(sheetSample(a1.doc.samples, { sample: null }, 'a')).toBe('a')

    const a2 = apply(a1.doc, {
      type: 'applyLayoutPageToSamples',
      id: 'l',
      pageId: first,
      sample: 'a',
      pages: [
        { id: 'pb', items: [], sample: 'b' },
        { id: 'pc', items: [], sample: 'c' },
      ],
    })
    const l2 = a2.doc.layouts.l as LayoutDoc
    expect(l2.pages.map((p) => [p.id, p.sample ?? null])).toEqual([
      [first, 'a'],
      ['pb', 'b'],
      ['pc', 'c'],
      ['end', null],
    ])
    expect(layoutSheet(l2, 'pc').sample).toBe('c')
    expect(sheetSample(a2.doc.samples, layoutSheet(l2, 'pc'), 'a')).toBe('c')
    // A page pinned to a sample that no longer exists falls back to the iterated sample.
    expect(sheetSample(a2.doc.samples, { sample: 'gone' }, 'a')).toBe('a')
    expect(undo(a2.doc, { past: [a1.entry, a2.entry], future: [] }).doc).toEqual(a1.doc)

    const a3 = apply(a2.doc, { type: 'setLayoutPageSample', id: 'l', pageId: 'pb', sample: null })
    expect(a3.doc.layouts.l?.pages[1]).toEqual({ id: 'pb', items: [] })
    const a4 = apply(a3.doc, { type: 'setLayoutPageSample', id: 'l', pageId: 'pb', sample: 'c' })
    expect(a4.doc.layouts.l?.pages[1]?.sample).toBe('c')

    // Applied while showing sample b: the pages still come in sample order.
    const b2 = apply(a1.doc, {
      type: 'applyLayoutPageToSamples',
      id: 'l',
      pageId: first,
      sample: 'b',
      pages: [
        { id: 'pa', items: [], sample: 'a' },
        { id: 'pc', items: [], sample: 'c' },
      ],
    })
    expect(b2.doc.layouts.l?.pages.map((p) => p.id)).toEqual(['pa', first, 'pc', 'end'])
  })

  it('page dimensions follow size and orientation', () => {
    const l = newLayout('l', 'x', DEFAULT_GROUP_ID)
    expect(pageDims(l.page)).toEqual({ width: 842, height: 595 })
    expect(pageDims({ ...l.page, orientation: 'portrait' })).toEqual({ width: 595, height: 842 })
    expect(pageDims({ ...l.page, size: 'custom', width: 300, height: 200 })).toEqual({
      width: 300,
      height: 200,
    })
  })

  it('assignCompensation can create the matrix in the same undo step', () => {
    const a0 = apply(newWorkspace(), { type: 'addSample', sample: sample('a') })
    const comp = {
      id: 'm',
      name: 'new',
      spec: { detectors: ['A'], values: [1] },
      origin: 'manual' as const,
    }
    const a1 = apply(a0.doc, {
      type: 'assignCompensation',
      sampleIds: ['a'],
      compensationId: 'm',
      add: comp,
    })
    expect(a1.doc.samples.a?.compensationId).toBe('m')
    expect(a1.doc.compensationOrder).toEqual(['m'])
    const back = undo(a1.doc, { past: [a0.entry, a1.entry], future: [] })
    expect(back.doc.compensations.m).toBeUndefined()
    expect(back.doc.samples.a?.compensationId).toBeNull()
  })

  it('removeCompensation moves its samples to a fallback in one undo step', () => {
    const spec = { detectors: ['A'], values: [1] }
    let d = apply(newWorkspace(), { type: 'addSample', sample: sample('a') }).doc
    d = apply(d, { type: 'addSample', sample: sample('b') }).doc
    const a0 = apply(d, {
      type: 'assignCompensation',
      sampleIds: ['a', 'b'],
      compensationId: 'm',
      add: { id: 'm', name: 'edited', spec, origin: 'manual' },
    })
    const acq = { id: 'q', name: 'acq', spec, origin: 'acquisition' as const }
    const a1 = apply(a0.doc, {
      type: 'removeCompensation',
      id: 'm',
      fallback: { a: 'q' },
      add: [acq],
    })
    expect(a1.doc.compensations.m).toBeUndefined()
    expect(a1.doc.compensationOrder).toEqual(['q'])
    expect(a1.doc.samples.a?.compensationId).toBe('q')
    expect(a1.doc.samples.b?.compensationId).toBeNull()
    const back = undo(a1.doc, { past: [a0.entry, a1.entry], future: [] })
    expect(back.doc.compensations.m?.name).toBe('edited')
    expect(back.doc.compensations.q).toBeUndefined()
    expect(back.doc.samples.a?.compensationId).toBe('m')
    expect(back.doc.samples.b?.compensationId).toBe('m')
  })
})

describe('dropSpillover', () => {
  it('forgets the matrix from the file, stops applying it and undoes in one step', () => {
    const spec = { detectors: ['A'], values: [1] }
    const withSpill = { ...sample('a'), spillover: spec, compensationId: 'q' }
    const d0 = apply(newWorkspace(), {
      type: 'addCompensation',
      comp: { id: 'q', name: 'acq', spec, origin: 'acquisition' },
    })
    const d1 = apply(d0.doc, { type: 'addSample', sample: withSpill })
    const d2 = apply(d1.doc, { type: 'dropSpillover', sampleIds: ['a'] })
    expect(d2.doc.samples.a?.spillover).toBeNull()
    expect(d2.doc.samples.a?.compensationId).toBeNull()
    expect(d2.doc.compensations.q).toBeUndefined()
    expect(d2.doc.compensationOrder).toEqual([])
    const back = undo(d2.doc, { past: [d0.entry, d1.entry, d2.entry], future: [] })
    expect(back.doc.samples.a?.spillover).toEqual(spec)
    expect(back.doc.samples.a?.compensationId).toBe('q')
    expect(back.doc.compensations.q?.origin).toBe('acquisition')
  })
  it('records the removal as the user’s, and restoreSpillover puts the matrix back (undoable)', () => {
    const spec = { detectors: ['A'], values: [1] }
    const d0 = apply(newWorkspace(), {
      type: 'addSample',
      sample: { ...sample('a'), spillover: spec, compensationId: null },
    })
    expect(d0.doc.samples.a?.spilloverRemoved).toBeUndefined()
    const d1 = apply(d0.doc, { type: 'dropSpillover', sampleIds: ['a'] })
    expect(d1.doc.samples.a?.spillover).toBeNull()
    expect(d1.doc.samples.a?.spilloverRemoved).toBe(true)
    const d2 = apply(d1.doc, { type: 'restoreSpillover', spillover: { a: spec, missing: spec } })
    expect(d2.doc.samples.a?.spillover).toEqual(spec)
    expect(d2.doc.samples.a?.spilloverRemoved).toBeUndefined()
    expect(d2.doc.samples.missing).toBeUndefined()
    const back = undo(d2.doc, { past: [d0.entry, d1.entry, d2.entry], future: [] })
    expect(back.doc.samples.a?.spillover).toBeNull()
    expect(back.doc.samples.a?.spilloverRemoved).toBe(true)
  })
})

describe('removeGate and tables', () => {
  it('keeps table columns of removed populations, marked missing, and undo restores them', () => {
    let d = newWorkspace()
    const g = DEFAULT_GROUP_ID
    const h: History = { past: [], future: [] }
    const run = (c: Parameters<typeof reduce>[1]) => {
      const r = apply(d, c)
      d = r.doc
      h.past.push(r.entry)
    }
    run({ type: 'addGate', groupId: g, gate: rect('cells', null) })
    run({ type: 'addGate', groupId: g, gate: rect('live', 'cells') })
    run({
      type: 'addTable',
      table: {
        id: 't',
        name: 'T',
        groupId: g,
        columns: [
          { id: 'c1', population: 'live', stat: 'count', param: null, label: 'Live n' },
          { id: 'c2', population: 'cells', stat: 'count', param: null, label: '' },
        ],
      },
    })
    run({ type: 'removeGate', groupId: g, gateId: 'live' })
    const cols = d.tables.t?.columns ?? []
    expect(cols.map((c) => c.id)).toEqual(['c1', 'c2'])
    expect(cols[0]).toMatchObject({ label: 'Live n', missing: '/cells/live' })
    expect(cols[1]?.missing).toBeUndefined()
    d = undo(d, h).doc
    expect(d.tables.t?.columns[0]?.missing).toBeUndefined()
    expect(d.groups[g]?.gates.live).toBeDefined()
  })
})

describe('group options', () => {
  it('marks controls and sets / clears a rule, undoably', () => {
    let d = newWorkspace()
    const h: History = { past: [], future: [] }
    const run = (c: Parameters<typeof reduce>[1]) => {
      const r = apply(d, c)
      d = r.doc
      h.past.push(r.entry)
    }
    run({ type: 'addGroup', id: 'g', name: 'Comp' })
    run({ type: 'setGroupOptions', id: 'g', controls: true })
    run({
      type: 'setGroupOptions',
      id: 'g',
      rule: { field: 'name', op: 'contains', value: 'Comp' },
    })
    expect(d.groups.g).toMatchObject({ controls: true, rule: { value: 'Comp' } })
    run({ type: 'setGroupOptions', id: 'g', controls: false, rule: null })
    expect(d.groups.g?.controls).toBeUndefined()
    expect(d.groups.g?.rule).toBeUndefined()
    d = undo(d, h).doc
    expect(d.groups.g).toMatchObject({ controls: true, rule: { op: 'contains' } })
  })
})

describe('setDiffSettings', () => {
  it('stores the settings per run', () => {
    const doc = newWorkspace('x')
    reduce(doc, {
      type: 'setDiffSettings',
      stepId: 's1',
      settings: { measure: 'state', test: 'rank' },
    })
    reduce(doc, { type: 'setDiffSettings', stepId: 's2', settings: { pairBy: 'none' } })
    expect(doc.diffSettings).toEqual({
      s1: { measure: 'state', test: 'rank' },
      s2: { pairBy: 'none' },
    })
  })
})
