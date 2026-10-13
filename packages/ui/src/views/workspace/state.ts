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
}
export const importReportAtom = atom<ImportReport | null>(null)
