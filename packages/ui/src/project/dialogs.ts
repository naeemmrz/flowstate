import type { AutosaveEntry, DamagedEntry } from '@flowstate/state'
import { atom, getDefaultStore } from 'jotai'

export type UnsavedChoice = 'save' | 'discard' | 'cancel'

/** Pending "save changes?" question; the dialog resolves it. */
export const unsavedAskAtom = atom<{ name: string; resolve: (c: UnsavedChoice) => void } | null>(
  null,
)
/** The "Open recent" dialog is showing. */
export const recentOpenAtom = atom(false)
/** The project this tab would have restored is open in another tab (the notice offers a copy). */
export const heldProjectAtom = atom<AutosaveEntry | null>(null)
/** What was repaired when a project opened (shown once in a dialog). */
export const projectNotesAtom = atom<{ name: string; notes: string[] } | null>(null)
/** Damaged autosaves were set aside on this start (notice offering Open recent). */
export const quarantineNoticeAtom = atom<DamagedEntry[]>([])
/** Offer "Save project…" in the status bar (browsers that can only download). */
export const savePromptAtom = atom(false)

const store = getDefaultStore()

export function askUnsaved(name: string): Promise<UnsavedChoice> {
  store.get(unsavedAskAtom)?.resolve('cancel')
  return new Promise((resolve) =>
    store.set(unsavedAskAtom, {
      name,
      resolve: (c) => {
        store.set(unsavedAskAtom, null)
        resolve(c)
      },
    }),
  )
}
