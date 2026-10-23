import { atom } from 'jotai'

/** Multi-selection in the sample table (ephemeral). */
export const wsSelectionAtom = atom<string[]>([])
/** Extra table columns: `kw:$DATE` for a keyword, `tag:Condition` for a user tag. */
export const wsColumnsAtom = atom<string[]>(['kw:$DATE'])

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
  | { kind: 'move'; sampleIds: string[] }
  | { kind: 'rule'; groupId: string | null }
export const wsDialogAtom = atom<WsDialog | null>(null)
