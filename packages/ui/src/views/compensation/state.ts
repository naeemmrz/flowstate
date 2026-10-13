import { atom } from 'jotai'

export const selectedCompAtom = atom<string | null>(null)
export const compTabAtom = atom<'compensation' | 'transforms'>('compensation')
/** Matrix cell last focused: drives the preview pair plot. */
export const compCellAtom = atom<{ row: number; col: number } | null>(null)
