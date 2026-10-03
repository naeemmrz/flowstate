import { create } from 'zustand'
import { apply, type Command, type History, redo, undo } from './commands'
import { newWorkspace, type WorkspaceDoc } from './document'

export interface WorkspaceStore {
  doc: WorkspaceDoc
  history: History
  dispatch: (cmd: Command) => void
  undo: () => void
  redo: () => void
  canUndo: () => boolean
  canRedo: () => boolean
  reset: (doc?: WorkspaceDoc) => void
}

export const useWorkspace = create<WorkspaceStore>((set, get) => ({
  doc: newWorkspace(),
  history: { past: [], future: [] },
  dispatch: (cmd) =>
    set((s) => {
      const { doc, entry } = apply(s.doc, cmd)
      return { doc, history: { past: [...s.history.past, entry], future: [] } }
    }),
  undo: () => set((s) => undo(s.doc, s.history)),
  redo: () => set((s) => redo(s.doc, s.history)),
  canUndo: () => get().history.past.length > 0,
  canRedo: () => get().history.future.length > 0,
  reset: (doc) => set({ doc: doc ?? newWorkspace(), history: { past: [], future: [] } }),
}))
