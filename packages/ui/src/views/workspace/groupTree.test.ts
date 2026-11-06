import {
  DEFAULT_GROUP_ID,
  type GateDoc,
  newGroup,
  newWorkspace,
  type SampleDoc,
} from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import { planTreeMove } from './groupTree'

const dim = (param: string) => ({ param, transform: { type: 'linear' } as const })
const params = (...names: string[]) => names.map((name) => ({ name }))

function doc() {
  const d = newWorkspace()
  const src = d.groups[DEFAULT_GROUP_ID]
  if (!src) throw new Error('no group')
  src.gates.g = {
    id: 'g',
    name: 'Cells',
    parent: null,
    dims: [dim('CD45'), dim('DNA1')],
    shape: { kind: 'rect', x: [0, 1], y: [0, 1] },
  } as GateDoc
  src.gateOrder.push('g')
  d.groups.facs = newGroup('facs', 'FACS')
  d.groupOrder.push('facs')
  const add = (id: string, groupId: string, p: string[]) => {
    d.samples[id] = { id, name: id, groupId, tags: {}, params: params(...p) } as never as SampleDoc
    d.sampleOrder.push(id)
  }
  add('cy', DEFAULT_GROUP_ID, ['CD45', 'DNA1'])
  return { d, add }
}

describe('planTreeMove', () => {
  it('copies the tree into an empty group whose samples have the channels', () => {
    const { d, add } = doc()
    add('other', 'facs', ['CD45', 'DNA1', 'CD3'])
    expect(planTreeMove(d, ['cy'], 'facs')?.copy).toBe(true)
  })

  it('copies into a group with no samples', () => {
    const { d } = doc()
    expect(planTreeMove(d, ['cy'], 'facs')?.copy).toBe(true)
  })

  it('does not copy gates the samples already there cannot evaluate', () => {
    const { d, add } = doc()
    add('fsc', 'facs', ['FSC-A', 'SSC-A'])
    expect(planTreeMove(d, ['cy'], 'facs')).toBeNull()
  })
})
