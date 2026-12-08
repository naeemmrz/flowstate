import type { PointShape } from '@flowstate/plot-engine'
import { atom } from 'jotai'
import { settings } from '../../shell/settings'

export type GateTool =
  | 'select'
  /** Drag the visible part of the plot; gates stay where they are. */
  | 'pan'
  | 'rect'
  | 'polygon'
  | 'ellipse'
  | 'quadrant'
  | 'range'
  | 'magnetic'

export const toolAtom = atom<GateTool>('select')
/** When on, geometry edits create a per-sample override instead of changing the group gate. */
export const editForSampleAtom = atom(false)
/** Gate id whose name is being edited inline on the plot. */
export const renamingGateAtom = atom<string | null>(null)
/**
 * Gates picked together (Ctrl+A on the plot): the full set, primary gate first. Only counts while
 * it holds two or more ids and the selected gate is one of them; any other selection resets it.
 */
export const gateSelAtom = atom<string[]>([])
/** Which axis picker is open (opened by the X / Y keys). */
export const axisPickerAtom = atom<'x' | 'y' | null>(null)
/** Session-only label nudges (pixels) per gate. */
export const labelOffsetsAtom = atom<Record<string, [number, number]>>({})
/** Most events drawn in a dot plot (default one million); density rasters always bin every event. */
export const maxPointsAtom = atom(settings().maxEvents)
/** Stats strip entries computed on the displayed scale (`median|BUV395-A`); absent = data values. */
export const stripScaleAtom = atom<Record<string, true>>({})
/** Dot size in CSS pixels for dot plots. */
export const dotSizeAtom = atom(settings().pointSize)
/** Marker shape for dot and density plots. */
export const pointShapeAtom = atom<PointShape>(settings().pointShape)
/** The size at which density markers have their default span (dot-size atom value). */
export const DOT_SIZE_DEFAULT = 1.6
export const DOT_SIZE_RANGE = { min: 0.6, max: 6, step: 0.1 } as const
/** Populations picked together (Ctrl/Shift+click in the tree); two or more switch the stage to a plot grid. */
export const MULTI_ROOT = '__root__'
export const multiPopsAtom = atom<string[]>([])
/**
 * Session-only zoom per plot (see `zoomKey`): kept out of the document so zooming is not an undo
 * step. `null` ranges mean the default range for that axis.
 */
export const zoomAtom = atom<
  Record<string, { xRange: [number, number] | null; yRange: [number, number] | null }>
>({})

/** Workspace groups folded in the Gating sample list (kept when the view remounts for another group). */
export const gatingCollapsedAtom = atom<string[]>([])

/**
 * Backgating: the population whose events are drawn (in its own colour) on the plots of the
 * populations it came from, so an interesting nested population can be traced back through its
 * parents (null: off). Kept while moving up the tree, so it is not the selected population.
 */
export const backgateAtom = atom<string | null>(null)
