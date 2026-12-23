import type { PointShape } from '@flowstate/plot-engine'
import type { ParamInfo, TransformSpec } from '@flowstate/schemas'
import { type ColorMapName, defaultTransform } from '@flowstate/state'
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { formatShortcut } from '../commands/registry'
import { askConfirm } from '../design-system/confirm'
import { colorMapLut, normalizeColorMap } from '../export/colormaps'
import { defaultSpecFor } from '../views/compensation/transforms'

export type UiDensity = 'compact' | 'default' | 'comfortable'
export type FluorTransform = 'logicle' | 'biex' | 'asinh' | 'log'
export type ScatterTransform = 'linear' | 'log'
/**
 * A gate drawn to the plot frame where the frame is the end of the scale: `stay` keeps it at the
 * axis (events beyond the axis are not included until asked for); `open` runs it on beyond the
 * axis at once (FlowJo style).
 */
export type EdgeGates = 'stay' | 'open'

/** User preferences (per browser / per desktop install), persisted in localStorage. */
export interface Settings {
  density: UiDensity
  fontSize: number
  pointShape: PointShape
  pointSize: number
  maxEvents: number
  /** `auto` follows the theme's own density colour map. */
  colorMap: 'auto' | ColorMapName
  fluorTransform: FluorTransform
  scatterTransform: ScatterTransform
  autosaveMs: number
  confirmDelete: boolean
  /** Gating stage: one large plot, or a 2×2 grid (selected population plus its children). */
  gatingLayout: 'single' | 'grid'
  /** On start with a session to restore: ask what to do, or carry on where it was left. */
  startup: 'ask' | 'continue'
  /** Gates drawn or dragged to the axis limit: stay there, or run on beyond the axis. */
  edgeGates: EdgeGates
  /** Population names show their + and − signs raised ("CD3⁺ CD4⁻"). */
  superscriptSigns: boolean
  /** What Claude Code may do in the open project (see claude/). */
  claude: 'off' | 'read' | 'edit'
}

export const DEFAULT_SETTINGS: Settings = {
  density: 'default',
  fontSize: 13,
  pointShape: 'circle',
  pointSize: 1.6,
  maxEvents: 1_000_000,
  colorMap: 'auto',
  fluorTransform: 'logicle',
  scatterTransform: 'linear',
  autosaveMs: 800,
  confirmDelete: false,
  gatingLayout: 'single',
  startup: 'ask',
  edgeGates: 'stay',
  superscriptSigns: true,
  claude: 'off',
}

interface SettingsStore extends Settings {
  set: (patch: Partial<Settings>) => void
  reset: () => void
}

export const safeStorage = createJSONStorage(() => {
  try {
    return localStorage
  } catch {
    const mem = new Map<string, string>()
    return {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    }
  }
})

export const useSettings = create<SettingsStore>()(
  persist(
    (set) => ({
      ...DEFAULT_SETTINGS,
      set: (patch) => set(patch),
      reset: () => set(DEFAULT_SETTINGS),
    }),
    {
      name: 'flowstate.settings',
      storage: safeStorage,
      version: 4,
      // v2 defaulted fluorescence to log; v3 returns to logicle because a log axis clamps the
      // 5-10 % of compensated events that sit at or below zero. A user who had the v2 default
      // (never chose log explicitly) follows the new default; an explicit choice is kept.
      migrate: (persisted, version) => {
        const p = (persisted ?? {}) as Partial<Settings>
        if (version < 2 && p.fluorTransform === 'logicle') p.fluorTransform = 'log'
        if (version < 3 && p.fluorTransform === 'log') p.fluorTransform = 'logicle'
        // v4: the retired "Legacy rainbow" density map reads as FlowState.
        if (p.colorMap === 'rainbow') p.colorMap = 'flowstate'
        return p as SettingsStore
      },
      partialize: ({ set: _s, reset: _r, ...rest }) => rest,
      merge: (persisted, current) => ({ ...current, ...(persisted as Partial<Settings>) }),
    },
  ),
)

export const settings = (): Settings => useSettings.getState()

/** Push the interface settings (density, font size) on to the document root. */
export function applyUiSettings(s: Settings = settings()): void {
  const root = document.documentElement
  if (s.density === 'default') root.removeAttribute('data-density')
  else root.setAttribute('data-density', s.density)
  root.style.setProperty('--fs-font-size', `${s.fontSize}px`)
}

/** Density colour map in effect: the explicit choice, or the theme's own (`--fs-plot-cmap`). */
export function densityColorMap(): ColorMapName {
  const c = settings().colorMap
  if (c !== 'auto') return normalizeColorMap(c)
  const v = getComputedStyle(document.documentElement).getPropertyValue('--fs-plot-cmap').trim()
  return normalizeColorMap((v || 'viridis') as ColorMapName)
}
export const densityLut = (): Uint8Array => colorMapLut(densityColorMap())

function preferred(p: ParamInfo): TransformSpec | null {
  const s = settings()
  const range = p.range > 0 ? p.range : 262144
  if (p.kind === 'scatter')
    return s.scatterTransform === 'log' ? { type: 'log', decades: 4.5, top: range } : null
  if (p.kind !== 'fluor') return null
  switch (s.fluorTransform) {
    case 'logicle':
      return null
    case 'biex':
      return defaultSpecFor('biex', range)
    case 'asinh':
      return { type: 'asinh', cofactor: 150 }
    case 'log':
      return { type: 'log', decades: 4.5, top: range }
  }
}

/**
 * Per-parameter transforms to store on a newly imported sample when the preferred defaults differ
 * from the built-in ones (existing samples are never re-transformed, so their gates stay put).
 */
export function preferredTransforms(params: ParamInfo[]): Record<string, TransformSpec> {
  const out: Record<string, TransformSpec> = {}
  for (const p of params) {
    const t = preferred(p)
    if (t && JSON.stringify(t) !== JSON.stringify(defaultTransform(p))) out[p.name] = t
  }
  return out
}

/**
 * Workspace transform defaults to add for a newly imported sample: the preferred transform of each
 * parameter that has no workspace default yet and differs from the built-in one. Stored once per
 * parameter (not as an override on every sample), so the Transforms tab's workspace default edits
 * them; existing defaults are never changed, so gates already drawn stay put.
 */
export function preferredTransformDefaults(
  existing: Record<string, TransformSpec>,
  params: ParamInfo[],
): Record<string, TransformSpec> {
  const out: Record<string, TransformSpec> = {}
  for (const [name, t] of Object.entries(preferredTransforms(params)))
    if (!existing[name]) out[name] = t
  return out
}

/**
 * Ask before deleting (in the app's confirm dialog) when the user turned confirmation on;
 * otherwise go ahead (undo is available).
 */
export function confirmDelete(what: string): Promise<boolean> {
  if (!settings().confirmDelete) return Promise.resolve(true)
  return askConfirm({
    title: `Delete ${what}?`,
    message: `You can undo this with ${formatShortcut('mod+z')}.`,
    confirmLabel: 'Delete',
    danger: true,
  })
}
