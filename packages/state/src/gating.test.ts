import { describe, expect, it } from 'vitest'
import { reduce } from './commands'
import { DEFAULT_GROUP_ID, type GateDoc, newWorkspace, type SampleDoc } from './document'
import { gatesForSample, mappedParam, markerMatch, markerOf, transformFor } from './selectors'
import { useWorkspace } from './store'

const dim = { param: 'FSC-A', transform: { type: 'linear' } as const }
const rect = (id: string, parent: string | null): GateDoc => ({
  id,
  name: id,
  parent,
  dims: [dim, { ...dim, param: 'SSC-A' }],
  shape: { kind: 'rect', x: [0, 10], y: [0, 10] },
})
const sample = (id: string, transforms: SampleDoc['transforms'] = {}): SampleDoc => ({
  id,
  name: id,
  nEvents: 10,
  params: [
    {
      index: 1,
      name: 'CD3',
      stain: null,
      range: 1000,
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
  fcsKey: id,
  groupId: DEFAULT_GROUP_ID,
  compensationId: null,
  transforms,
  tags: {},
})

describe('reparentGate', () => {
  it('moves a subtree and refuses cycles', () => {
    const doc = newWorkspace()
    const G = DEFAULT_GROUP_ID
    reduce(doc, {
      type: 'addGates',
      groupId: G,
      gates: [rect('a', null), rect('b', 'a'), rect('c', null)],
    })
    reduce(doc, { type: 'reparentGate', groupId: G, gateId: 'a', parent: 'c' })
    expect(doc.groups[G]?.gates.a?.parent).toBe('c')
    // b under a under c: c can't go under b (cycle) nor under itself.
    reduce(doc, { type: 'reparentGate', groupId: G, gateId: 'c', parent: 'b' })
    reduce(doc, { type: 'reparentGate', groupId: G, gateId: 'c', parent: 'c' })
    expect(doc.groups[G]?.gates.c?.parent).toBeNull()
    reduce(doc, { type: 'reparentGate', groupId: G, gateId: 'b', parent: null })
    expect(doc.groups[G]?.gates.b?.parent).toBeNull()
  })
})

describe('transform precedence', () => {
  it('sample override, then workspace default, then built-in; default + clearing is one undo step', () => {
    const log = { type: 'log', decades: 4.5, top: 1000 } as const
    const asinh = { type: 'asinh', cofactor: 150 } as const
    const st = useWorkspace.getState()
    st.reset()
    st.dispatch({ type: 'addSample', sample: sample('s1', { CD3: log }) })
    st.dispatch({ type: 'addSample', sample: sample('s2', { CD3: log }) })
    const doc = () => useWorkspace.getState().doc
    expect(transformFor(doc(), 's1', 'CD3')).toEqual(log)
    const n = useWorkspace.getState().history.past.length
    const key = 'tf-test'
    st.dispatch({ type: 'setTransformDefault', param: 'CD3', spec: asinh }, key)
    // The override still wins until it is cleared...
    expect(transformFor(doc(), 's1', 'CD3')).toEqual(log)
    for (const id of ['s1', 's2'])
      st.dispatch({ type: 'setSampleTransform', sampleId: id, param: 'CD3', spec: null }, key)
    expect(transformFor(doc(), 's1', 'CD3')).toEqual(asinh)
    expect(transformFor(doc(), 's2', 'CD3')).toEqual(asinh)
    expect(useWorkspace.getState().history.past.length).toBe(n + 1)
    useWorkspace.getState().undo()
    expect(transformFor(doc(), 's2', 'CD3')).toEqual(log)
    expect(doc().transformDefaults.CD3).toBeUndefined()
  })
})

describe('channel mapping', () => {
  const withStain = (s: SampleDoc, name: string, stain: string): SampleDoc => ({
    ...s,
    params: [{ ...(s.params[0] as SampleDoc['params'][0]), name, stain }],
  })
  const setup = () => {
    const doc = newWorkspace()
    const G = DEFAULT_GROUP_ID
    const a = withStain(sample('a'), 'CD3 APC', 'CD3')
    const b = withStain(sample('b'), 'BUV395-A', 'cd-3')
    for (const s of [a, b]) {
      doc.samples[s.id] = s
      doc.sampleOrder.push(s.id)
    }
    reduce(doc, {
      type: 'addGates',
      groupId: G,
      gates: [{ ...rect('g', null), dims: [{ ...dim, param: 'CD3 APC' }] }],
    })
    return doc
  }
  it('resolves, substitutes in gates and clears with null; one command per undo step', () => {
    const doc = setup()
    expect(mappedParam(doc.samples.b as SampleDoc, 'CD3 APC')).toBeUndefined()
    expect(markerOf(doc, 'CD3 APC')).toBe('CD3')
    expect(markerMatch(doc.samples.b as SampleDoc, 'CD3')?.name).toBe('BUV395-A')
    reduce(doc, { type: 'setParamMap', sampleIds: ['a', 'b'], map: { 'CD3 APC': 'BUV395-A' } })
    // a has CD3 APC itself: no mapping; b gets it
    expect(doc.samples.a?.paramMap).toBeUndefined()
    expect(doc.samples.b?.paramMap).toEqual({ 'CD3 APC': 'BUV395-A' })
    expect(mappedParam(doc.samples.b as SampleDoc, 'CD3 APC')).toBe('BUV395-A')
    expect(gatesForSample(doc, 'b')[0]?.dims[0]?.param).toBe('BUV395-A')
    expect(gatesForSample(doc, 'a')[0]?.dims[0]?.param).toBe('CD3 APC')
    reduce(doc, { type: 'setParamMap', sampleIds: ['b'], map: { 'CD3 APC': 'nope' } })
    expect(doc.samples.b?.paramMap).toEqual({ 'CD3 APC': 'BUV395-A' })
    reduce(doc, { type: 'setParamMap', sampleIds: ['b'], map: { 'CD3 APC': null } })
    expect(doc.samples.b?.paramMap).toBeUndefined()
  })
})
