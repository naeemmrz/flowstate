import { atom } from 'jotai'
import { loadTheme, type ThemeId } from '../design-system/themes'

export type View =
  | 'workspace'
  | 'gating'
  | 'layout'
  | 'tables'
  | 'compensation'
  | 'analysis'
  | 'qc'
  | 'settings'
export const viewAtom = atom<View>('workspace')
export const paletteOpenAtom = atom(false)
export const inspectorOpenAtom = atom(true)
export const themeAtom = atom<ThemeId>(loadTheme())
export const inspectorWidthAtom = atom<number>(280)
export const toastAtom = atom<{ id: number; text: string } | null>(null)

/** Ephemeral selection (not saved in the document). */
export const selectedSampleAtom = atom<string | null>(null)
export const selectedGroupAtom = atom<string | null>(null)
/** Selected population = gate id, or null for "all events". */
export const selectedPopAtom = atom<string | null>(null)
export const selectedGateAtom = atom<string | null>(null)
