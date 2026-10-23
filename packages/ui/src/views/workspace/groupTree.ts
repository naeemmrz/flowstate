import {
  carryTailored,
  cloneTree,
  type GroupDoc,
  newId,
  treeSignature,
  type WorkspaceDoc,
} from '@flowstate/state'

/** What moving samples to a group means for gates: nothing, a copy of a tree, or a choice. */
export interface TreePlan {
  /** Group whose tree the moved samples come from. */
  source: GroupDoc
  dest: GroupDoc
  /** The destination has no gates: it gets a copy of the source tree. */
  copy: boolean
  /** Both have different trees: the user chooses. */
  conflict: boolean
  /** Moved samples that are not in the destination yet. */
  ids: string[]
}

/** Tree decision for moving `sampleIds` to `destId`; null when no gate tree is involved. */
export function planTreeMove(
  doc: WorkspaceDoc,
  sampleIds: string[],
  destId: string,
): TreePlan | null {
  const dest = doc.groups[destId]
  if (!dest) return null
  const ids = sampleIds.filter((id) => doc.samples[id] && doc.samples[id]?.groupId !== destId)
  const from = [...new Set(ids.map((id) => doc.samples[id]?.groupId as string))]
  const source = from
    .map((g) => doc.groups[g])
    .filter((g): g is GroupDoc => !!g && g.gateOrder.length > 0)
    .sort((a, b) => b.gateOrder.length - a.gateOrder.length)[0]
  if (!source) return null
  const has = dest.gateOrder.length > 0
  if (has && treeSignature(source) === treeSignature(dest)) return null
  return { source, dest, copy: !has, conflict: has, ids }
}

/**
 * Commands' worth of tree work for a move, applied with `dispatch` under the move's undo key.
 * `mode` decides a conflict: keep the destination's gates (moved samples' tailored gates carry over
 * by name) or replace them with the source's. Returns a toast sentence ('' when nothing changed).
 */
export function applyTreeMove(
  plan: TreePlan | null,
  mode: 'keep' | 'replace',
  dispatch: (cmd: import('@flowstate/state').Command) => void,
  groupName: string,
): string {
  if (!plan) return ''
  const { source, dest, ids } = plan
  const from = { groupId: source.id, sampleIds: ids }
  if (plan.copy || mode === 'replace') {
    const tree = cloneTree(source, ids, newId)
    dispatch({ type: 'setGroupTree', groupId: dest.id, tree, replace: !plan.copy, from })
    const n = tree.gates.length
    return `${plan.copy ? 'Copied' : 'Replaced with'} ${n} gate${n === 1 ? '' : 's'}${plan.copy ? ` to ${groupName}` : ` from ${source.name}`}`
  }
  const tailored = carryTailored(source, dest, ids)
  dispatch({
    type: 'setGroupTree',
    groupId: dest.id,
    tree: { gates: [], views: {}, tailored },
    replace: false,
    from,
  })
  return ''
}
