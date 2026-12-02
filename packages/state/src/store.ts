import { create } from 'zustand'
import { apply, type Command, type History, redo, undo } from './commands'
import { newWorkspace, type WorkspaceDoc } from './document'

const MAX_HISTORY = 500

export interface DispatchOptions {
  /** Undo/redo label of the step this command starts (kept when later commands merge into it). */
  label?: string
  /**
   * Bookkeeping that belongs to an earlier step: merge into the newest past entry with the same
   * `coalesce` key even when other entries followed it, and keep the redo stack. With no such entry
   * (its step was undone) the change is applied without a history entry, so redo stays intact.
   */
  amend?: boolean
}

export interface WorkspaceStore {
  doc: WorkspaceDoc
  history: History
  /** Apply a command. A repeated `coalesce` key merges with the previous entry (one undo step per drag). */
  dispatch: (cmd: Command, coalesce?: string, opts?: DispatchOptions) => void
  undo: () => void
  redo: () => void
  canUndo: () => boolean
  canRedo: () => boolean
  reset: (doc?: WorkspaceDoc) => void
}

export const useWorkspace = create<WorkspaceStore>((set, get) => ({
  doc: newWorkspace(),
  history: { past: [], future: [] },
  dispatch: (cmd, coalesce, opts) =>
    set((s) => {
      // Consecutive plot view changes (axes, plot type) are one undo step, so they do not bury
      // the gate edits around them.
      const key = coalesce ?? (cmd.type === 'setView' ? 'view' : undefined)
      const { doc, entry } = apply(s.doc, cmd, key)
      if (opts?.label) entry.label = opts.label
      const at = key
        ? opts?.amend
          ? s.history.past.findLastIndex((e) => e.coalesce === key)
          : s.history.past.at(-1)?.coalesce === key
            ? s.history.past.length - 1
            : -1
        : -1
      if (opts?.amend && at < 0) return { doc }
      const last = s.history.past[at]
      if (last) {
        const merged = {
          ...last,
          command: opts?.amend ? last.command : cmd,
          patches: [...last.patches, ...entry.patches],
          inversePatches: [...entry.inversePatches, ...last.inversePatches],
          at: entry.at,
        }
        const past = s.history.past.with(at, merged)
        return { doc, history: { past, future: opts?.amend ? s.history.future : [] } }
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
