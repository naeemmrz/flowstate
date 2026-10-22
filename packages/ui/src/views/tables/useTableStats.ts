import {
  gatesForSample,
  type TableDoc,
  toEngineGates,
  transformFor,
  useWorkspace,
} from '@flowstate/state'
import { useEffect, useMemo, useState } from 'react'
import { ensureLoaded, useRuntime } from '../../runtime'
import { type GroupView, type Needed, neededStats, type SampleStats, SCALE_SUFFIX } from './compute'

const cache = new Map<string, SampleStats>()

export interface TableStatsState {
  data: Record<string, SampleStats | undefined>
  done: number
  total: number
  errors: Record<string, string>
}

/**
 * Engine statistics for every sample of a table. Each sample's group gives its own gates and
 * columns re-bound by path (`views`; else the home group's). Results are cached by (sample, comp
 * version, gates, requested columns), computed one sample at a time so the UI stays responsive.
 */
export function useTableStats(
  table: TableDoc | undefined,
  sampleIds: string[],
  views?: Record<string, GroupView>,
): TableStatsState {
  const doc = useWorkspace((s) => s.doc)
  const engine = useRuntime((s) => s.engine)
  const engineIds = useRuntime((s) => s.engineIds)
  const compVersion = useRuntime((s) => s.compVersion)
  const status = useRuntime((s) => s.status)
  const runtimeErrors = useRuntime((s) => s.errors)
  const [state, setState] = useState<TableStatsState>({ data: {}, done: 0, total: 0, errors: {} })

  const group = table ? doc.groups[table.groupId] : undefined
  const needed = useMemo(() => {
    if (!table) return null
    const byGroup: Record<string, Needed> = {}
    for (const [g, v] of Object.entries(views ?? {})) byGroup[g] = neededStats(v.columns, v.gates)
    const home = group ? neededStats(table.columns, group.gates) : null
    return { home, byGroup }
  }, [table, group, views])

  const jobs = useMemo(() => {
    if (!table || !needed) return []
    return sampleIds.flatMap((id) => {
      const eid = engineIds[id]
      const n = needed.byGroup[doc.samples[id]?.groupId ?? ''] ?? needed.home
      if (!eid || !n) return []
      const gates = toEngineGates(gatesForSample(doc, id))
      const dims = (ps: string[]) =>
        ps.map((p) => ({ param: p, transform: transformFor(doc, id, p) }))
      const params = dims(n.params)
      const scaleParams = dims(n.scaleParams)
      const key = JSON.stringify([
        eid,
        compVersion[id] ?? 0,
        gates,
        params,
        n.populations,
        n.stats,
        scaleParams,
        n.scaleStats,
      ])
      return [
        {
          id,
          eid,
          gates,
          params,
          key,
          populations: n.populations,
          stats: n.stats,
          scaleParams,
          scaleStats: n.scaleStats,
        },
      ]
    })
  }, [table, needed, sampleIds, engineIds, compVersion, doc])

  const sig = jobs.map((j) => j.key).join('#')
  // Samples whose data is not in the engine yet are loaded here; they count towards the total.
  const unloaded = sampleIds.filter((id) => !engineIds[id])
  const failed = unloaded.filter((id) => status[id] === 'missing' || status[id] === 'error')
  const pending = unloaded.length - failed.length
  const unloadedKey = unloaded.join(',')
  // biome-ignore lint/correctness/useExhaustiveDependencies: unloadedKey lists the samples to load
  useEffect(() => {
    if (!engine) return
    for (const id of unloaded) void ensureLoaded(id)
  }, [engine, unloadedKey])

  // biome-ignore lint/correctness/useExhaustiveDependencies: sig encodes everything the jobs depend on
  useEffect(() => {
    if (!engine || !needed) return
    let live = true
    const initial: Record<string, SampleStats | undefined> = {}
    for (const j of jobs) initial[j.id] = cache.get(j.key)
    setState({
      data: initial,
      done: jobs.filter((j) => cache.has(j.key)).length,
      total: jobs.length,
      errors: {},
    })
    void (async () => {
      let done = jobs.filter((j) => cache.has(j.key)).length
      for (const j of jobs) {
        if (!live) return
        if (cache.has(j.key)) continue
        try {
          const r = await engine.stats({
            sample: j.eid,
            gates: j.gates,
            populations: j.populations,
            params: j.params,
            stats: j.stats,
            space: 'raw',
          })
          if (j.scaleParams.length > 0) {
            // Columns on the displayed scale: the same populations, parameters as transformed values.
            const sc = await engine.stats({
              sample: j.eid,
              gates: j.gates,
              populations: j.populations,
              params: j.scaleParams,
              stats: j.scaleStats,
              space: 'scale',
            })
            for (const [pop, v] of Object.entries(sc.results)) {
              const into = r.results[pop]
              if (!into) continue
              for (const [p, m] of Object.entries(v.params)) into.params[p + SCALE_SUFFIX] = m
            }
          }
          cache.set(j.key, r)
          if (cache.size > 500) cache.delete(cache.keys().next().value as string)
          done++
          if (live) setState((s) => ({ ...s, data: { ...s.data, [j.id]: r }, done }))
        } catch (e) {
          done++
          if (live)
            setState((s) => ({
              ...s,
              done,
              errors: { ...s.errors, [j.id]: e instanceof Error ? e.message : String(e) },
            }))
        }
        await new Promise((r) => setTimeout(r, 0))
      }
    })()
    return () => {
      live = false
    }
  }, [engine, sig])

  const loadErrors: Record<string, string> = {}
  for (const id of failed)
    loadErrors[id] = runtimeErrors[id] ?? 'The sample data could not be loaded'
  return {
    ...state,
    total: state.total + pending,
    errors: failed.length ? { ...loadErrors, ...state.errors } : state.errors,
  }
}
