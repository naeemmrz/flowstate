import type { Engine } from '@flowstate/engine'
import type { Dim, Gate } from '@flowstate/schemas'
import { useEffect, useState } from 'react'
import { type AxisSpread, fitToSpread } from './lib'

export interface PopFitRequest {
  engine: Engine
  engineId: string
  compVersion: number
  /** Gates needed to evaluate `pop`. */
  chain: Gate[]
  pop: string
  dim: Dim
  /** Nominal range of the parameter (raw units), for the axis default. */
  paramRange: number
}

/**
 * Axis range (scale units) fitted to the events of a population, by the same rule on every scale
 * (see `fitToSpread`). Null when the default range is as good.
 */
export async function popFittedRange(r: PopFitRequest): Promise<[number, number] | null> {
  const [res, info] = await Promise.all([
    r.engine.stats({
      sample: r.engineId,
      gates: r.chain,
      populations: [r.pop],
      params: [r.dim],
      stats: ['min', 'p5', 'p99', 'max'],
      space: 'scale',
    }),
    r.engine.axisInfo(r.dim.transform, r.paramRange),
  ])
  const st = res.results[r.pop]
  if (!st || st.count < 20) return null
  const v = st.params[r.dim.param] ?? {}
  const spread: AxisSpread = {
    min: v.min ?? null,
    p5: v.p5 ?? null,
    p99: v.p99 ?? null,
    max: v.max ?? null,
  }
  return fitToSpread(spread, info.default_range)
}

// The fit a plot opened with stays for the session (per population and axis), so editing a gate
// upstream does not make the plot jump; Fit (F) refits on demand.
const sticky = new Map<string, Promise<[number, number] | null>>()
const stickyKey = (r: PopFitRequest) =>
  JSON.stringify([r.engineId, r.compVersion, r.pop, r.dim, r.paramRange])

export function stickyPopFit(r: PopFitRequest): Promise<[number, number] | null> {
  const k = stickyKey(r)
  let p = sticky.get(k)
  if (!p) {
    p = popFittedRange(r).catch(() => null)
    sticky.set(k, p)
    if (sticky.size > 500) sticky.delete(sticky.keys().next().value as string)
  }
  return p
}

/** Replace the remembered fit (after an explicit Fit). */
export function rememberPopFit(r: PopFitRequest, range: [number, number] | null): void {
  sticky.set(stickyKey(r), Promise.resolve(range))
}

/**
 * Fitted ranges for the axes of a population's plot: `undefined` while being worked out, null per
 * axis when the default range applies. Requests set to null resolve to null at once.
 */
export function usePopFit(reqs: (PopFitRequest | null)[]): ([number, number] | null)[] | undefined {
  const key = JSON.stringify(reqs.map((r) => (r ? stickyKey(r) : null)))
  const [state, setState] = useState<{ key: string; value: ([number, number] | null)[] } | null>(
    null,
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` encodes the requests
  useEffect(() => {
    if (reqs.every((r) => r === null)) return
    let live = true
    void Promise.all(reqs.map((r) => (r ? stickyPopFit(r) : null))).then(
      (value) => live && setState({ key, value }),
    )
    return () => {
      live = false
    }
  }, [key])
  if (reqs.every((r) => r === null)) return reqs.map(() => null)
  return state && state.key === key ? state.value : undefined
}
