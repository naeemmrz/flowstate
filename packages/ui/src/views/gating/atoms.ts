import { atom } from 'jotai'

export type GateTool = 'select' | 'rect' | 'polygon' | 'ellipse' | 'quadrant' | 'range'

export const toolAtom = atom<GateTool>('select')
/** When on, geometry edits create a per-sample override instead of changing the group gate. */
export const editForSampleAtom = atom(false)
/** Gate id whose name is being edited inline on the plot. */
export const renamingGateAtom = atom<string | null>(null)
/** Which axis picker is open (opened by the X / Y keys). */
export const axisPickerAtom = atom<'x' | 'y' | null>(null)
/** Session-only label nudges (pixels) per gate. */
export const labelOffsetsAtom = atom<Record<string, [number, number]>>({})
