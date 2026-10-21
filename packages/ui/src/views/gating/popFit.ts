import type { Engine } from '@flowstate/engine'
import type { Dim, Gate } from '@flowstate/schemas'
import { type GroupDoc, gatesForSample, toEngineGates, type WorkspaceDoc } from '@flowstate/state'
import { useEffect, useMemo, useState } from 'react'
import { useRuntime } from '../../runtime'
import { type AxisSpread, chainGates, fitToSpread, mergeSpreads } from './lib'

/** One loaded sample a fit covers: its engine id, compensation version and gate chain. */
export interface FitSample {
  engineId: string
  compVersion: number
  /** Gates needed to evaluate the population in this sample (its own tailored versions). */
  chain: Gate[]
}

export interface PopFitRequest {
  engine: Engine
  /** Every loaded sample of the group: the fit covers them all, so flipping samples keeps the axes. */
  samples?: FitSample[]
  /** One sample only (when `samples` is not given). */
  engineId?: string
  compVersion?: number
  chain?: Gate[]
  pop: string
  dim: Dim
  /** Nominal range of the parameter (raw units), for the axis default. */
  paramRange: number
  /** Range of a derived parameter (embedding, PC): its default, fitted to min..max. */
  derived?: [number, number] | null
}

/**
 * Child plots are fitted on linear axes only (scatter, embeddings): log-like fluorescence axes keep
 * the standard full range, so samples stay comparable and dim populations stay on the plot.
 */
export const fitsAxis = (d: Dim): boolean => d.transform.type === 'linear'

/**
 * Axis range (scale units) fitted to the events of a population over every loaded sample of the
 * group (see `fitToSpread`). Null when the default range is as good.
 */
export async function popFittedRange(r: PopFitRequest): Promise<[number, number] | null> {
  if (!fitsAxis(r.dim)) return null
  const samples =
    r.samples ??
    (r.engineId
      ? [{ engineId: r.engineId, compVersion: r.compVersion ?? 0, chain: r.chain ?? [] }]
      : [])
  const [spreads, info] = await Promise.all([
    Promise.all(
      samples.map(async (s): Promise<AxisSpread | null> => {
        const res = await r.engine.stats({
          sample: s.engineId,
          gates: s.chain,
          populations: [r.pop],
          params: [r.dim],
          stats: ['min', 'p5', 'p99', 'max'],
          space: 'scale',
        })
        const st = res.results[r.pop]
        if (!st || st.count < 20) return null
        const v = st.params[r.dim.param] ?? {}
        return { min: v.min ?? null, p5: v.p5 ?? null, p99: v.p99 ?? null, max: v.max ?? null }
      }),
    ),
    r.engine.axisInfo(r.dim.transform, r.paramRange),
  ])
  const spread = mergeSpreads(spreads)
  if (!spread) return null
  return r.derived ? fitToSpread(spread, r.derived, true) : fitToSpread(spread, info.default_range)
}

/** The loaded samples of a group, each with its own chain of gates for `pop`. */
export function fitSamplesOf(
  doc: WorkspaceDoc,
  group: GroupDoc,
  pop: string | null,
  engineIds: Record<string, string | undefined>,
  compVersions: Record<string, number | undefined>,
): FitSample[] {
  if (pop === null) return []
  return doc.sampleOrder.flatMap((sid) => {
    const eid = engineIds[sid]
    if (doc.samples[sid]?.groupId !== group.id || !eid) return []
    const chain = chainGates(toEngineGates(gatesForSample(doc, sid)), pop)
    return [{ engineId: eid, compVersion: compVersions[sid] ?? 0, chain }]
  })
}

/** `fitSamplesOf`, kept current with the runtime. */
export function useFitSamples(doc: WorkspaceDoc, group: GroupDoc, pop: string | null): FitSample[] {
  const engineIds = useRuntime((s) => s.engineIds)
  const comp = useRuntime((s) => s.compVersion)
  return useMemo(
    () => fitSamplesOf(doc, group, pop, engineIds, comp),
    [doc, group, pop, engineIds, comp],
  )
}

// The fit a plot opened with stays for the session (per population and axis), so editing a gate
// upstream does not make the plot jump; Fit (F) refits on demand.
const sticky = new Map<string, Promise<[number, number] | null>>()
const stickyKey = (r: PopFitRequest) =>
  JSON.stringify([
    // Not the gate chains: editing a gate upstream does not make the plot jump.
    (r.samples ?? [{ engineId: r.engineId, compVersion: r.compVersion }]).map((s) => [
      s.engineId,
      s.compVersion,
    ]),
    r.pop,
    r.dim,
    r.paramRange,
    r.derived ?? null,
  ])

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
