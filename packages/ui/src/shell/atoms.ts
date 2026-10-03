import { atom } from 'jotai'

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
export const themeAtom = atom<'system' | 'light' | 'dark'>('system')
export const toastAtom = atom<{ id: number; text: string } | null>(null)
