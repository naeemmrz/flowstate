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
  | 'about'
export const viewAtom = atom<View>('workspace')

const readFlag = (key: string, dflt: boolean): boolean => {
  try {
    const v = localStorage.getItem(key)
    return v === null ? dflt : v === '1'
  } catch {
    return dflt
  }
}
const writeFlag = (key: string, v: boolean) => {
  try {
    localStorage.setItem(key, v ? '1' : '0')
  } catch {
    /* storage unavailable */
  }
}
const RAIL_KEY = 'fs.rail.expanded'
const baseRailExpanded = atom(readFlag(RAIL_KEY, true))
/** The rail shows a text label beside each icon (remembered). */
export const railExpandedAtom = atom(
  (get) => get(baseRailExpanded),
  (_get, set, v: boolean) => {
    set(baseRailExpanded, v)
    writeFlag(RAIL_KEY, v)
  },
)
const GUIDE_KEY = 'fs.gettingStarted.dismissed'
const baseGuideDismissed = atom(readFlag(GUIDE_KEY, false))
/** The "Getting started" card was dismissed (remembered; Help reopens it). */
export const guideDismissedAtom = atom(
  (get) => get(baseGuideDismissed),
  (_get, set, v: boolean) => {
    set(baseGuideDismissed, v)
    writeFlag(GUIDE_KEY, v)
  },
)
const EXPORTED_KEY = 'fs.gettingStarted.exported'
const baseGuideExported = atom(readFlag(EXPORTED_KEY, false))
/** An export from the Layout editor finished at least once (remembered): the card ticks Export. */
export const guideExportedAtom = atom(
  (get) => get(baseGuideExported),
  (_get, set, v: boolean) => {
    set(baseGuideExported, v)
    writeFlag(EXPORTED_KEY, v)
  },
)
/** The card was reopened from Help: shown even when the project has samples. */
export const guideReopenedAtom = atom(false)
/** When the project was last autosaved (ms since epoch), for the status bar. */
export const lastAutosaveAtom = atom<number | null>(null)
export const paletteOpenAtom = atom(false)
export const inspectorOpenAtom = atom(true)
export const themeAtom = atom<ThemeId>(loadTheme())
const INSPECTOR_KEY = 'fs.panel.inspector'
const readWidth = (key: string, dflt: number): number => {
  try {
    const n = Number(localStorage.getItem(key))
    return Number.isFinite(n) && n > 0 ? n : dflt
  } catch {
    return dflt
  }
}
const baseInspectorW = atom<number>(readWidth(INSPECTOR_KEY, 280))
/** Right panel width, persisted in localStorage. */
export const inspectorWidthAtom = atom(
  (get) => get(baseInspectorW),
  (_get, set, w: number) => {
    set(baseInspectorW, w)
    try {
      localStorage.setItem(INSPECTOR_KEY, String(w))
    } catch {
      /* storage unavailable */
    }
  },
)

/** Default left-panel widths of the views that own a left column. */
export const LEFT_DEFAULTS: Partial<Record<View, number>> = {
  workspace: 240,
  gating: 280,
  compensation: 240,
  tables: 240,
  layout: 240,
  qc: 240,
}
/**
 * Default left panel width of a view in a window `vw` px wide. Gating's population tree nests deep
 * on real gating strategies (seven levels with quadrants), and its names need the room: a wide
 * window gives it about a quarter of the width, up to 380 px.
 */
export function leftDefault(view: View, vw: number): number | undefined {
  const d = LEFT_DEFAULTS[view]
  if (d === undefined || view !== 'gating') return d
  return Math.max(d, Math.min(380, Math.round(vw * 0.24)))
}
const LEFT_KEY = 'fs.panel.left'
const readLeft = (): Partial<Record<View, number>> => {
  try {
    return JSON.parse(localStorage.getItem(LEFT_KEY) ?? '{}')
  } catch {
    return {}
  }
}
const baseLeftW = atom<Partial<Record<View, number>>>(readLeft())
/** Per-view left panel width (0 = collapsed), persisted in localStorage. */
export const leftWidthsAtom = atom(
  (get) => get(baseLeftW),
  (get, set, patch: Partial<Record<View, number>>) => {
    const next = { ...get(baseLeftW), ...patch }
    set(baseLeftW, next)
    try {
      localStorage.setItem(LEFT_KEY, JSON.stringify(next))
    } catch {
      /* storage unavailable */
    }
  },
)
/** Below this CSS width the side panels stop being columns and open as overlays. */
export const NARROW_PX = 1100
const narrowQuery = `(max-width: ${NARROW_PX - 0.02}px)`
const isNarrow = () => {
  try {
    return globalThis.matchMedia?.(narrowQuery).matches ?? false
  } catch {
    return false
  }
}
/** Narrow window (small screen or browser zoom): side panels are overlays, closed by default. */
export const narrowAtom = atom(isNarrow())
narrowAtom.onMount = (set) => {
  const mq = globalThis.matchMedia?.(narrowQuery)
  if (!mq) return
  const on = () => set(mq.matches)
  on()
  mq.addEventListener('change', on)
  return () => mq.removeEventListener('change', on)
}
/** Which side panel is open as an overlay in a narrow window. */
export const overlayAtom = atom<'left' | 'inspector' | null>(null)

/** A short message for the user, optionally with one action (e.g. Undo). */
export interface Toast {
  id: number
  text: string
  action?: { label: string; run: () => void }
  /** How long it stays (ms), when not the usual. */
  ttl?: number
}
export const toastAtom = atom<Toast | null>(null)

/** Ephemeral selection (not saved in the document). */
export const selectedSampleAtom = atom<string | null>(null)
export const selectedGroupAtom = atom<string | null>(null)
/** Selected population = gate id, or null for "all events". */
export const selectedPopAtom = atom<string | null>(null)
export const selectedGateAtom = atom<string | null>(null)
