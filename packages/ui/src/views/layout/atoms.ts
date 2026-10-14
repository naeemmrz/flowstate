import { atom } from 'jotai'

export const activeLayoutAtom = atom<string | null>(null)
export const layoutSelectionAtom = atom<string[]>([])
/** The page of the active layout being edited (null: the first page). */
export const activePageAtom = atom<string | null>(null)
/** The sample a layout is currently drawn for (iteration). */
export const iterSampleAtom = atom<string | null>(null)
export const zoomAtom = atom(1)
export interface ExportState {
  busy: boolean
  label: string
  done: number
  total: number
  error: string | null
}
export const exportStateAtom = atom<ExportState>({
  busy: false,
  label: '',
  done: 0,
  total: 0,
  error: null,
})
