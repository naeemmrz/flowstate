import { type Command, undo, useWorkspace } from '@flowstate/state'
import { useRuntime } from '../runtime'
import { busyOperation } from '../runtime/steps'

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
  setParamMap: 'Map channels',
  addCompensation: 'New matrix',
  updateCompensation: 'Edit matrix',
  removeCompensation: 'Delete matrix',
  dropSpillover: 'Remove spillover matrix',
  assignCompensation: 'Assign matrix',
  addStep: 'Run analysis',
  updateStep: 'Update analysis',
  removeStep: 'Delete analysis',
  setSampleParams: 'Update parameters',
  replaceSampleData: 'Replace sample data',
  addTable: 'New table',
  updateTable: 'Edit table',
  removeTable: 'Delete table',
  addChart: 'New chart',
  updateChart: 'Edit chart',
  removeChart: 'Delete chart',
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
  if (cmd.type === 'updateGate') {
    const keys = Object.keys(cmd.patch)
    if (keys.length === 1 && keys[0] === 'name') return 'Rename gate'
    if (keys.length === 1 && keys[0] === 'color') return 'Change gate colour'
  }
  return LABELS[cmd.type] ?? 'Last change'
}

/** Message when undo / redo must wait for a computing analysis action, else null. */
export function waitMessage(): string | null {
  const op = busyOperation()
  return op ? `Wait for “${op}” to finish (or cancel it) before undoing or redoing` : null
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
export async function undoWithFeedback(
  ask: (msg: string) => boolean | Promise<boolean>,
): Promise<string | null> {
  const wait = waitMessage()
  if (wait) return wait
  const entry = useWorkspace.getState().history.past.at(-1)
  if (!entry)
    return useRuntime.getState().importing > 0
      ? 'An import is still running: its samples can be undone once they appear'
      : 'Nothing to undo'
  const removed = samplesRemovedByUndo()
  if (removed.length > 0) {
    const n = removed.length
    const ok = await ask(`Undo will remove ${n} imported sample${n === 1 ? '' : 's'}. Continue?`)
    if (!ok) return null
  }
  const ws = useWorkspace.getState()
  // The history moved on while the question was open: nothing is undone behind the user's back.
  if (ws.history.past.at(-1) !== entry || busyOperation()) return null
  ws.undo()
  return `Undid: ${entry.label ?? commandLabel(entry.command)}`
}

export function redoWithFeedback(): string {
  const wait = waitMessage()
  if (wait) return wait
  const ws = useWorkspace.getState()
  const entry = ws.history.future[0]
  if (!entry) return 'Nothing to redo'
  ws.redo()
  return `Redid: ${entry.label ?? commandLabel(entry.command)}`
}
