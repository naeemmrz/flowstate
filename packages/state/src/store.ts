import { create } from 'zustand'
import { apply, type Command, type History, redo, undo } from './commands'
import { newWorkspace, type WorkspaceDoc } from './document'

const MAX_HISTORY = 500

export interface WorkspaceStore {
  doc: WorkspaceDoc
  history: History
  /** Apply a command. A repeated `coalesce` key merges with the previous entry (one undo step per drag). */
  dispatch: (cmd: Command, coalesce?: string) => void
  undo: () => void
  redo: () => void
  canUndo: () => boolean
  canRedo: () => boolean
  reset: (doc?: WorkspaceDoc) => void
}

export const useWorkspace = create<WorkspaceStore>((set, get) => ({
  doc: newWorkspace(),
  history: { past: [], future: [] },
  dispatch: (cmd, coalesce) =>
    set((s) => {
      const { doc, entry } = apply(s.doc, cmd, coalesce)
      const last = s.history.past.at(-1)
      if (coalesce && last?.coalesce === coalesce) {
        const merged = {
          ...last,
          command: cmd,
          patches: [...last.patches, ...entry.patches],
          inversePatches: [...entry.inversePatches, ...last.inversePatches],
          at: entry.at,
        }
        return { doc, history: { past: [...s.history.past.slice(0, -1), merged], future: [] } }
      }
      const past = [...s.history.past, entry].slice(-MAX_HISTORY)
      return { doc, history: { past, future: [] } }
    }),
  undo: () => set((s) => undo(s.doc, s.history)),
  redo: () => set((s) => redo(s.doc, s.history)),
  canUndo: () => get().history.past.length > 0,
  canRedo: () => get().history.future.length > 0,
  reset: (doc) => set({ doc: doc ?? newWorkspace(), history: { past: [], future: [] } }),
}))
