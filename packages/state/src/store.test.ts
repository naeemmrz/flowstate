import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_GROUP_ID, type SampleDoc } from './document'
import { useWorkspace } from './store'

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
const param = (name: string) => ({
  index: 1,
  name,
  stain: null,
  range: 1,
  kind: 'other' as const,
  min: 0,
  max: 1,
  p01: 0,
  p99: 1,
  log_decoded: false,
})

describe('dispatch options', () => {
  beforeEach(() => {
    useWorkspace.getState().reset()
    useWorkspace.getState().dispatch({ type: 'addSample', sample: sample('s1') })
  })

  it('keeps the label of the first command of a coalesced step', () => {
    const ws = useWorkspace.getState()
    ws.dispatch({ type: 'renameSample', id: 's1', name: 'a' }, 'k', { label: 'Re-run SOM' })
    ws.dispatch({ type: 'renameSample', id: 's1', name: 'b' }, 'k', { label: 'other' })
    const past = useWorkspace.getState().history.past
    expect(past).toHaveLength(2)
    expect(past.at(-1)?.label).toBe('Re-run SOM')
  })

  it('amends an earlier entry with the same key and keeps redo', () => {
    const ws = useWorkspace.getState()
    ws.dispatch({ type: 'renameSample', id: 's1', name: 'run' }, 'step', { label: 'Run X' })
    ws.dispatch({ type: 'renameWorkspace', name: 'meanwhile' })
    ws.dispatch({ type: 'setSampleParams', sampleId: 's1', params: [param('X')] }, 'step', {
      amend: true,
    })
    let st = useWorkspace.getState()
    expect(st.history.past).toHaveLength(3)
    expect(st.history.past[1]?.label).toBe('Run X')
    expect(st.history.past[1]?.command.type).toBe('renameSample')
    st.undo()
    st = useWorkspace.getState()
    expect(st.doc.name).not.toBe('meanwhile')
    expect(st.doc.samples.s1?.params).toHaveLength(1)
    st.undo()
    st = useWorkspace.getState()
    // one undo takes back the run and its bookkeeping
    expect(st.doc.samples.s1?.name).toBe('s-s1')
    expect(st.doc.samples.s1?.params).toHaveLength(0)
    st.redo()
    st.redo()
    st = useWorkspace.getState()
    expect(st.doc.samples.s1?.params).toHaveLength(1)
    expect(st.doc.name).toBe('meanwhile')
  })

  it('applies an amend without an entry when its step is not in the past', () => {
    const ws = useWorkspace.getState()
    ws.dispatch({ type: 'renameSample', id: 's1', name: 'run' }, 'step')
    useWorkspace.getState().undo()
    useWorkspace
      .getState()
      .dispatch({ type: 'setSampleParams', sampleId: 's1', params: [param('X')] }, 'step', {
        amend: true,
      })
    const st = useWorkspace.getState()
    expect(st.history.past).toHaveLength(1)
    expect(st.history.future).toHaveLength(1)
    expect(st.doc.samples.s1?.params).toHaveLength(1)
  })

  it('merges consecutive plot view changes into one undo step', () => {
    const ws = useWorkspace.getState()
    const dim = (param: string) => ({ param, transform: { type: 'linear' } as const })
    const view = (x: string, y: string) => ({
      x: dim(x),
      y: dim(y),
      kind: 'density' as const,
      xRange: null,
      yRange: null,
    })
    const set = (x: string, y: string) =>
      useWorkspace.getState().dispatch({
        type: 'setView',
        groupId: DEFAULT_GROUP_ID,
        popKey: 'root',
        view: view(x, y),
      })
    set('CD3', 'SSC-A')
    set('CD3', 'CD4')
    ws.dispatch({ type: 'renameSample', id: 's1', name: 'a' })
    set('CD8', 'CD4')
    const past = useWorkspace.getState().history.past
    // addSample, both axis changes, the rename, the next axis change
    expect(past.map((e) => e.command.type)).toEqual([
      'addSample',
      'setView',
      'renameSample',
      'setView',
    ])
    useWorkspace.getState().undo()
    useWorkspace.getState().undo()
    useWorkspace.getState().undo()
    expect(useWorkspace.getState().doc.groups[DEFAULT_GROUP_ID]?.views.root).toBeUndefined()
  })
})
