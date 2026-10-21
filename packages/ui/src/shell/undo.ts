import { type Command, undo, useWorkspace } from '@flowstate/state'

const LABELS: Partial<Record<Command['type'], string>> = {
  renameWorkspace: 'Rename project',
  addSample: 'Import samples',
  removeSample: 'Remove sample',
  renameSample: 'Rename sample',
  setSampleTag: 'Edit tag',
  addGroup: 'New group',
  renameGroup: 'Rename group',
  removeGroup: 'Delete group',
  moveSamples: 'Move samples',
  addGate: 'New gate',
  addGates: 'Paste gates',
  updateGate: 'Edit gate',
  removeGate: 'Delete gate',
  convertGateToPolygon: 'Convert gate to polygon',
  reparentGate: 'Move gate',
  tailorGate: 'Edit gate for one sample',
  setView: 'Change plot axes',
  setTransformDefault: 'Change transform',
  setSampleTransform: 'Change sample transform',
  addCompensation: 'New matrix',
  updateCompensation: 'Edit matrix',
  removeCompensation: 'Delete matrix',
  assignCompensation: 'Assign matrix',
  addStep: 'Run analysis',
  updateStep: 'Update analysis',
  removeStep: 'Delete analysis',
  setSampleParams: 'Update parameters',
  addTable: 'New table',
  updateTable: 'Edit table',
  removeTable: 'Delete table',
  addLayout: 'New layout',
  updateLayout: 'Edit layout',
  removeLayout: 'Delete layout',
  setLayoutItems: 'Edit layout page',
  addLayoutPage: 'Add page',
  removeLayoutPage: 'Delete page',
  moveLayoutPage: 'Move page',
  setLayoutPageSample: 'Pin page to sample',
  applyLayoutPageToSamples: 'Apply page to all samples',
}

/** Human label of a document command, for "Undid: …" feedback. */
export function commandLabel(cmd: Command): string {
  return LABELS[cmd.type] ?? 'Last change'
}

/** Samples the next undo would remove (an import being undone). */
export function samplesRemovedByUndo(): string[] {
  const { doc, history } = useWorkspace.getState()
  if (!history.past.length) return []
  const prev = undo(doc, history).doc
  return doc.sampleOrder.filter((id) => !prev.samples[id])
}

/**
 * Undo with feedback. Undoing an import asks first, since it drops the imported samples.
 * Returns the toast text (null when cancelled).
 */
export function undoWithFeedback(ask: (msg: string) => boolean): string | null {
  const ws = useWorkspace.getState()
  const entry = ws.history.past.at(-1)
  if (!entry) return 'Nothing to undo'
  const removed = samplesRemovedByUndo()
  if (removed.length > 0) {
    const n = removed.length
    if (!ask(`Undo will remove ${n} imported sample${n === 1 ? '' : 's'}. Continue?`)) return null
  }
  ws.undo()
  return `Undid: ${commandLabel(entry.command)}`
}

export function redoWithFeedback(): string {
  const ws = useWorkspace.getState()
  const entry = ws.history.future[0]
  if (!entry) return 'Nothing to redo'
  ws.redo()
  return `Redid: ${commandLabel(entry.command)}`
}
