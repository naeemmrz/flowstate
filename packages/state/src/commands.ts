import { applyPatches, enablePatches, type Patch, produceWithPatches } from 'immer'
import type { SampleDoc, WorkspaceDoc } from './document'

enablePatches()

/** Every mutation of the document is one of these. Serialisable, so the same log is undo, autosave, and later a CRDT op stream. */
export type Command =
  | { type: 'renameWorkspace'; name: string }
  | { type: 'addSample'; sample: SampleDoc }
  | { type: 'removeSample'; id: string }
  | { type: 'renameSample'; id: string; name: string }

export function reduce(doc: WorkspaceDoc, cmd: Command): void {
  switch (cmd.type) {
    case 'renameWorkspace':
      doc.name = cmd.name
      break
    case 'addSample':
      doc.samples[cmd.sample.id] = cmd.sample
      doc.sampleOrder.push(cmd.sample.id)
      break
    case 'removeSample':
      delete doc.samples[cmd.id]
      doc.sampleOrder = doc.sampleOrder.filter((s) => s !== cmd.id)
      break
    case 'renameSample': {
      const s = doc.samples[cmd.id]
      if (s) s.name = cmd.name
      break
    }
  }
  doc.rev += 1
}

export interface HistoryEntry {
  command: Command
  patches: Patch[]
  inversePatches: Patch[]
  at: number
}

export interface History {
  past: HistoryEntry[]
  future: HistoryEntry[]
}

export function apply(doc: WorkspaceDoc, cmd: Command): { doc: WorkspaceDoc; entry: HistoryEntry } {
  const [next, patches, inversePatches] = produceWithPatches(doc, (d) => reduce(d, cmd))
  return { doc: next, entry: { command: cmd, patches, inversePatches, at: Date.now() } }
}

export function undo(doc: WorkspaceDoc, history: History): { doc: WorkspaceDoc; history: History } {
  const entry = history.past.at(-1)
  if (!entry) return { doc, history }
  return {
    doc: applyPatches(doc, entry.inversePatches),
    history: { past: history.past.slice(0, -1), future: [entry, ...history.future] },
  }
}

export function redo(doc: WorkspaceDoc, history: History): { doc: WorkspaceDoc; history: History } {
  const entry = history.future[0]
  if (!entry) return { doc, history }
  return {
    doc: applyPatches(doc, entry.patches),
    history: { past: [...history.past, entry], future: history.future.slice(1) },
  }
}
