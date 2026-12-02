import { atom } from 'jotai'
import type { ChannelFilter } from './groups'

/** Doc id of the matrix currently shown (null when the shown matrix is an acquisition variant). */
export const selectedCompAtom = atom<string | null>(null)
export const compTabAtom = atom<'compensation' | 'transforms'>('compensation')
/** Matrix cell last focused: drives the preview pair plot. */
export const compCellAtom = atom<{ row: number; col: number } | null>(null)
/** Group whose compensation is shown. */
export const compGroupAtom = atom<string | null>(null)
/** Per group: the matrix entry being viewed (`acq:<key>` or `doc:<id>`). */
export const compEntryAtom = atom<Record<string, string>>({})
/** Preview beside the matrix: one plot for the selected cell, or every pair in matrix order. */
export const compPlotModeAtom = atom<'single' | 'all'>('single')
export const compChannelsAtom = atom<ChannelFilter>('both')
/** What the inspector shows about the current matrix. */
export const compSummaryAtom = atom<{
  name: string
  origin: string
  detectors: number
  users: string[]
  /** Every off-diagonal value is 0: applying it changes nothing. */
  identity: boolean
} | null>(null)
/** Names of the current group's samples whose spillover matrix from the file was removed by the user. */
export const compRemovedAtom = atom<string[]>([])
