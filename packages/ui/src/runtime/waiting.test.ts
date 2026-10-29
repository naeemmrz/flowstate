import type { WorkspaceDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import { replayOrder, waitingGates } from './waiting'

const step = (id: string, kind: string, columns: string[], request = {}) =>
  ({ id, kind, name: id, sampleIds: ['s'], request, columns }) as never
const gate = (id: string, over: object = {}) =>
  ({ id, name: id, parent: null, dims: [], ...over }) as never
const doc = (steps: never[], gates: never[]) =>
  ({
    steps: Object.fromEntries((steps as { id: string }[]).map((s) => [s.id, s])),
    stepOrder: (steps as { id: string }[]).map((s) => s.id),
    groups: {
      g: {
        gates: Object.fromEntries((gates as { id: string }[]).map((x) => [x.id, x])),
        gateOrder: (gates as { id: string }[]).map((x) => x.id),
      },
    },
    groupOrder: ['g'],
  }) as unknown as Pick<WorkspaceDoc, 'groups' | 'groupOrder' | 'steps' | 'stepOrder'>

describe('waiting runs', () => {
  const umap = step('u', 'analysis', ['UMAP1'])
  const som = step('f', 'analysis', ['Cluster'])
  const cg = gate('c1', { stepId: 'f', dims: [{ param: 'Cluster' }] })
  const child = gate('c2', { parent: 'c1' })
  it('clustering runs that gates use replay before embeddings', () => {
    expect(replayOrder(doc([umap, som], [cg]))).toEqual(['f', 'u'])
    expect(replayOrder(doc([umap, som], []))).toEqual(['u', 'f'])
  })
  it('never moves a run ahead of a step it needs', () => {
    const dep = step('f', 'analysis', ['Cluster'], { params: [{ name: 'UMAP1' }] })
    expect(replayOrder(doc([umap, dep], [cg]))).toEqual(['u', 'f'])
    const qc = step('q', 'qc', ['Q'])
    expect(replayOrder(doc([qc, som], [cg]))).toEqual(['q', 'f'])
  })
  it('gates on a run that is not ready wait, with their sub-gates', () => {
    const d = doc([umap, som], [cg, child, gate('x')])
    expect([...waitingGates(d, { f: 'running', u: 'ready' }).keys()]).toEqual(['c1', 'c2'])
    expect(waitingGates(d, { f: 'ready', u: 'ready' }).size).toBe(0)
  })
})
