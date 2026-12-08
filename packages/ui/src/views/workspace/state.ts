import { useWorkspace } from '@flowstate/state'
import { atom } from 'jotai'
import { useCallback } from 'react'

/** Multi-selection in the sample table (ephemeral). */
export const wsSelectionAtom = atom<string[]>([])
/** Columns a workspace starts with. */
export const DEFAULT_WS_COLUMNS = ['kw:$DATE']
const EMPTY: string[] = []
/**
 * Extra columns of the sample table (`kw:$DATE` for a keyword, `tag:Condition` for a tag). They are
 * part of the project: saved with it, autosaved, and an add or remove is one undo step.
 */
export function useWsColumns(): [
  string[],
  /** `coalesce`: the key of an undo step this change joins (else it is a step of its own). */
  (next: string[] | ((cur: string[]) => string[]), coalesce?: string) => void,
] {
  const stored = useWorkspace((s) => s.doc.wsColumns)
  const dispatch = useWorkspace((s) => s.dispatch)
  const columns = stored ?? DEFAULT_WS_COLUMNS
  const set = useCallback(
    (next: string[] | ((cur: string[]) => string[]), coalesce?: string) => {
      const cur = useWorkspace.getState().doc.wsColumns ?? DEFAULT_WS_COLUMNS
      const cols = typeof next === 'function' ? next(cur) : next
      if (cols.length === cur.length && cols.every((c, i) => c === cur[i])) return
      dispatch(
        { type: 'setWsColumns', columns: cols.length ? cols : EMPTY },
        coalesce,
        coalesce ? undefined : { label: 'Workspace columns' },
      )
    },
    [dispatch],
  )
  return [columns, set]
}

export interface ImportReport {
  at: number
  added: number
  failed: { name: string; message: string }[]
  skipped: string[]
  duplicates: string[]
  /** Imported, with a caveat (e.g. spillover matrix left out). */
  warnings: { name: string; message: string }[]
  /** `.flowstate` projects among the files, opened instead of imported. */
  opened: string[]
  /** FlowJo workspaces / Gating-ML files among the files, opened in the workspace import review. */
  workspaces?: string[]
  /** Imported samples moved into groups by the groups' rules. */
  regrouped?: { group: string; count: number }[]
  /** Where the imported files went: per group, the files and whether a rule put them there. */
  placed?: { group: string; names: string[]; rule: boolean }[]
  /** Files an import cut short by a reload never added. */
  interrupted?: string[]
}
export const importReportAtom = atom<ImportReport | null>(null)
/** What the inspector shows: the last clicked sample, or the last clicked group. */
export const wsInspectAtom = atom<'sample' | 'group'>('sample')
/** Open workspace dialog: move samples to a group, or create / edit a group rule. */
export type WsDialog =
  /** `to`: open on the question about that destination's gates. */
  { kind: 'move'; sampleIds: string[]; to?: string } | { kind: 'rule'; groupId: string | null }
export const wsDialogAtom = atom<WsDialog | null>(null)
