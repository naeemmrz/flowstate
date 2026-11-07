import { describe, expect, it } from 'vitest'
import { axisNotes, mapClash, mapNotes, sourceOfChannel } from './channelMap'
import { reduce } from './commands'
import { DEFAULT_GROUP_ID, newWorkspace, type SampleDoc } from './document'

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
  return doc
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
