import type { Engine } from '@flowstate/engine'
import { edgeClampOf, pileLabel } from '@flowstate/plot-engine'
import type { ParamInfo, TransformSpec } from '@flowstate/schemas'
import { useEffect, useState } from 'react'
import { useEngine } from '../../shell/EngineProvider'
import { clampOf } from './usePlotData'

const BINS = 256

export interface ClampedShare {
  low: number
  high: number
  total: number
  /** "6.0% of events below axis minimum" (the wording of the plot's own marker). */
  text: string | null
}

/** Events a transform clamps to the edge of its default axis (log: zero and negatives), of all events. */
export async function clampedShare(
  engine: Engine,
  sample: string,
  param: ParamInfo | { name: string; range: number },
  transform: TransformSpec,
): Promise<ClampedShare | null> {
  const dim = { param: param.name, transform }
  const [lo, hi] = await clampOf(engine, dim)
  if (lo === null && hi === null) return null
  const range = (await engine.axisInfo(transform, param.range > 0 ? param.range : 262144))
    .default_range
  const h = await engine.hist1d({ sample, x: dim, range, bins: BINS, gates: [], population: null })
  const edge = edgeClampOf(lo, hi, range, BINS)
  const low = edge.clampedLow ? (h.data[0] ?? 0) : 0
  const high = edge.clampedHigh ? (h.data[BINS - 1] ?? 0) : 0
  const side = low >= high ? 'low' : 'high'
  const n = Math.max(low, high)
  return { low, high, total: h.count, text: n > 0 ? pileLabel(n, h.count, side) : null }
}

/** The clamped share of one parameter on one sample under a transform; null while loading / when none. */
export function useClampedShare(
  sample: string | undefined,
  param: { name: string; range: number } | undefined,
  transform: TransformSpec,
  compVersion = 0,
): ClampedShare | null {
  const engine = useEngine()
  const [state, setState] = useState<{ key: string; v: ClampedShare | null } | null>(null)
  const key = JSON.stringify([sample, param?.name, transform, compVersion])
  // biome-ignore lint/correctness/useExhaustiveDependencies: key encodes the inputs
  useEffect(() => {
    if (!engine || !sample || !param) return
    let live = true
    const t = setTimeout(() => {
      clampedShare(engine, sample, param, transform)
        .then((v) => live && setState({ key, v }))
        .catch(() => live && setState({ key, v: null }))
    }, 150)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [engine, key])
  return state && state.key === key ? state.v : null
}
