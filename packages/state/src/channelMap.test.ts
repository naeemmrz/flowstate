import { describe, expect, it } from 'vitest'
import { axisNotes, mapClash, mapNotes, sourceOfChannel } from './channelMap'
import { reduce } from './commands'
import { DEFAULT_GROUP_ID, newWorkspace, type SampleDoc, type WorkspaceDoc } from './document'

const par = (index: number, name: string, stain: string | null, range: number, kind = 'fluor') => ({
  index,
  name,
  stain,
  range,
  kind: kind as 'fluor',
  min: 0,
  max: 1,
  p01: 0,
  p99: 1,
  log_decoded: false,
})
const smp = (id: string, params: ReturnType<typeof par>[]): SampleDoc => ({
  id,
  name: id,
  nEvents: 10,
  params,
  keywords: {},
  spillover: null,
  fcsKey: id,
  groupId: DEFAULT_GROUP_ID,
  compensationId: null,
  transforms: {},
  tags: {},
})

function setup() {
  const doc = newWorkspace()
  const a = smp('a', [
    par(1, 'FSC-A', null, 262144, 'scatter'),
    par(2, 'CD3 APC-H7 FLR-A', null, 262144),
    par(3, 'CD4 PE-Cy7 FLR-A', null, 262144),
  ])
  const b = smp('b', [
    par(1, 'FSC-A', null, 4194304, 'scatter'),
    par(2, 'BUV395-A', 'CD3', 4194304),
    par(3, 'BUV496-A', 'CD4', 4194304),
  ])
  for (const s of [a, b]) {
    doc.samples[s.id] = s
    doc.sampleOrder.push(s.id)
  }
  gate(doc, 'g1', ['FSC-A', 'CD3 APC-H7 FLR-A'])
  return doc
}

function group(doc: WorkspaceDoc) {
  const g = doc.groups[DEFAULT_GROUP_ID]
  if (!g) throw new Error('no group')
  return g
}

/** A rectangle gate of the default group on the named parameters. */
function gate(doc: WorkspaceDoc, id: string, params: string[]) {
  const g = group(doc)
  g.gates[id] = {
    id,
    name: id,
    parent: null,
    dims: params.map((param) => ({ param, transform: { type: 'linear' } })),
    shape: { kind: 'rect', x: [0, 1], y: [0, 1] },
  } as never
  g.gateOrder.push(id)
}

describe('mapNotes', () => {
  it('warns when the range of a mapped channel differs a lot, and not for equal ranges', () => {
    const doc = setup()
    const b = doc.samples.b as SampleDoc
    const notes = mapNotes(doc, b, 'CD3 APC-H7 FLR-A', 'BUV395-A')
    expect(notes.map((n) => n.kind)).toEqual(['range'])
    expect(notes[0]?.text).toContain('4,194,304')
    expect(notes[0]?.text).toContain('Edit for this sample only')
    ;(b.params[1] as { range: number }).range = 262144
    expect(mapNotes(doc, b, 'CD3 APC-H7 FLR-A', 'BUV395-A')).toEqual([])
  })
  it('warns about a native parameter whose range differs (FSC on a 4M file)', () => {
    const doc = setup()
    const n = axisNotes(doc, doc.samples.b as SampleDoc, ['FSC-A'])
    expect(n).toHaveLength(1)
    expect(n[0]?.kind).toBe('range')
    expect(axisNotes(doc, doc.samples.a as SampleDoc, ['FSC-A'])[0]?.text).toContain('in b')
  })
  it('warns when a mapping joins different markers', () => {
    const doc = setup()
    const b = doc.samples.b as SampleDoc
    ;(b.params[1] as { range: number }).range = 262144
    const wrong = mapNotes(doc, b, 'CD3 APC-H7 FLR-A', 'BUV496-A')
    expect(wrong.some((n) => n.kind === 'marker')).toBe(true)
    expect(mapNotes(doc, b, 'CD3 APC-H7 FLR-A', 'BUV395-A').some((n) => n.kind === 'marker')).toBe(
      false,
    )
  })
  it('reads a plot axis that is already on the channel', () => {
    const doc = setup()
    reduce(doc, { type: 'setParamMap', sampleIds: ['b'], map: { 'CD3 APC-H7 FLR-A': 'BUV395-A' } })
    const n = axisNotes(doc, doc.samples.b as SampleDoc, ['BUV395-A'])
    expect(n[0]?.param).toBe('CD3 APC-H7 FLR-A')
  })
})

describe('range warnings need a gate drawn on another file', () => {
  it('says nothing when no gate of the group uses the plotted parameter', () => {
    const doc = setup()
    const b = doc.samples.b as SampleDoc
    expect(axisNotes(doc, b, ['FSC-A'])).toHaveLength(1)
    group(doc).gates = {}
    expect(axisNotes(doc, b, ['FSC-A'])).toEqual([])
    expect(mapNotes(doc, b, 'CD3 APC-H7 FLR-A', 'BUV395-A')).toEqual([])
  })
  it('says nothing for a gate tailored to this sample (it is in its own units)', () => {
    const doc = setup()
    group(doc).tailored.b = { g1: { kind: 'rect', x: [0, 1], y: [0, 1] } }
    expect(axisNotes(doc, doc.samples.b as SampleDoc, ['FSC-A'])).toEqual([])
    expect(axisNotes(doc, doc.samples.a as SampleDoc, ['FSC-A'])).toHaveLength(1)
  })
  it('compares with the closest file, not the first one (CyTOF $PnR is a per-file maximum)', () => {
    const doc = newWorkspace()
    const ranges = [140, 876, 5430, 900]
    ranges.forEach((r, i) => {
      const s = smp(`s${i}`, [par(1, 'CD14(Gd160)Dd', 'CD14', r)])
      doc.samples[s.id] = s
      doc.sampleOrder.push(s.id)
    })
    gate(doc, 'g', ['CD14(Gd160)Dd'])
    // 140 is 6x below 876, but 900 is as wide: the gate may well be in these units.
    expect(axisNotes(doc, doc.samples.s1 as SampleDoc, ['CD14(Gd160)Dd'])).toEqual([])
    expect(axisNotes(doc, doc.samples.s0 as SampleDoc, ['CD14(Gd160)Dd'])[0]?.text).toContain(
      'in s1',
    )
  })
  it('never warns about the range of mass channels', () => {
    const doc = newWorkspace()
    for (const [id, r] of [
      ['m1', 140],
      ['m2', 5430],
    ] as const) {
      const s = smp(id, [par(1, 'CD33(Nd148)Dd', 'CD33', r, 'mass')])
      doc.samples[s.id] = s
      doc.sampleOrder.push(s.id)
    }
    gate(doc, 'g', ['CD33(Nd148)Dd'])
    expect(axisNotes(doc, doc.samples.m1 as SampleDoc, ['CD33(Nd148)Dd'])).toEqual([])
  })
})

describe('one gate parameter per channel', () => {
  it('the newest mapping onto a channel replaces the older one, deterministically', () => {
    const doc = setup()
    reduce(doc, { type: 'setParamMap', sampleIds: ['b'], map: { 'CD3 APC-H7 FLR-A': 'BUV395-A' } })
    const b = doc.samples.b as SampleDoc
    expect(mapClash(b, 'CD4 PE-Cy7 FLR-A', 'BUV395-A')).toBe('CD3 APC-H7 FLR-A')
    expect(sourceOfChannel(b, 'BUV395-A')).toBe('CD3 APC-H7 FLR-A')
    reduce(doc, { type: 'setParamMap', sampleIds: ['b'], map: { 'CD4 PE-Cy7 FLR-A': 'BUV395-A' } })
    expect(b.paramMap).toEqual({ 'CD4 PE-Cy7 FLR-A': 'BUV395-A' })
    // two in one command: the later one wins
    reduce(doc, {
      type: 'setParamMap',
      sampleIds: ['b'],
      map: { 'CD3 APC-H7 FLR-A': 'BUV496-A', 'CD4 PE-Cy7 FLR-A': 'BUV496-A' },
    })
    expect(b.paramMap).toEqual({ 'CD4 PE-Cy7 FLR-A': 'BUV496-A' })
  })
})
