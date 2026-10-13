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
