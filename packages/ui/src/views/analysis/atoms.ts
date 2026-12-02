import type { AnalysisKind } from '@flowstate/engine'
import { atom } from 'jotai'

/** Run shown in the explorer (step id). */
export const runSelectedAtom = atom<string | null>(null)
/** Launcher card whose form is open. */
export const launcherKindAtom = atom<AnalysisKind | null>(null)
/** Wall-clock duration of runs executed in this session (not persisted). */
export const runTimingsAtom = atom<Record<string, number>>({})
/** Highlighted cluster (1-based id) shared by heatmap, bars, tree and embedding. */
export const clusterSelectedAtom = atom<number | null>(null)
/** Heatmap display options, kept when the run changes (after merging metaclusters) and across reloads. */
export interface HeatmapOptions {
  mode: 'zscore' | 'minmax' | 'mem'
  order: boolean
  dendro: boolean
  values: boolean
  labelMin: number
}
const HEATMAP_KEY = 'flowstate.heatmap'
const heatmapDefaults: HeatmapOptions = {
  mode: 'zscore',
  order: true,
  dendro: false,
  values: false,
  labelMin: 1,
}
function readHeatmap(): HeatmapOptions {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(HEATMAP_KEY) ?? 'null')
    return v && typeof v === 'object' ? { ...heatmapDefaults, ...v } : heatmapDefaults
  } catch {
    return heatmapDefaults
  }
}
const heatmapBase = atom<HeatmapOptions>(readHeatmap())
export const heatmapOptionsAtom = atom(
  (get) => get(heatmapBase),
  (get, set, next: HeatmapOptions | ((o: HeatmapOptions) => HeatmapOptions)) => {
    const v = typeof next === 'function' ? next(get(heatmapBase)) : next
    set(heatmapBase, v)
    try {
      globalThis.localStorage?.setItem(HEATMAP_KEY, JSON.stringify(v))
    } catch {
      // storage unavailable: the options still hold for this session
    }
  },
)
