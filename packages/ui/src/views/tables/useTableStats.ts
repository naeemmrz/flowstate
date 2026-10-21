import {
  gatesForSample,
  type TableDoc,
  toEngineGates,
  transformFor,
  useWorkspace,
} from '@flowstate/state'
import { useEffect, useMemo, useState } from 'react'
import { ensureLoaded, useRuntime } from '../../runtime'
import { neededStats, type SampleStats } from './compute'

const cache = new Map<string, SampleStats>()

export interface TableStatsState {
  data: Record<string, SampleStats | undefined>
  done: number
  total: number
  errors: Record<string, string>
}

/**
 * Engine statistics for every sample of a table's group. Results are cached by (sample, comp version,
 * gates, requested columns), computed one sample at a time so the UI stays responsive.
 */
export function useTableStats(table: TableDoc | undefined, sampleIds: string[]): TableStatsState {
  const doc = useWorkspace((s) => s.doc)
  const engine = useRuntime((s) => s.engine)
  const engineIds = useRuntime((s) => s.engineIds)
  const compVersion = useRuntime((s) => s.compVersion)
  const status = useRuntime((s) => s.status)
  const runtimeErrors = useRuntime((s) => s.errors)
  const [state, setState] = useState<TableStatsState>({ data: {}, done: 0, total: 0, errors: {} })

  const group = table ? doc.groups[table.groupId] : undefined
  const needed = useMemo(
    () => (table && group ? neededStats(table.columns, group.gates) : null),
    [table, group],
  )

  const jobs = useMemo(() => {
    if (!table || !needed) return []
    return sampleIds.flatMap((id) => {
      const eid = engineIds[id]
      if (!eid) return []
      const gates = toEngineGates(gatesForSample(doc, id))
      const params = needed.params.map((p) => ({ param: p, transform: transformFor(doc, id, p) }))
      const key = JSON.stringify([
        eid,
        compVersion[id] ?? 0,
        gates,
        params,
        needed.populations,
        needed.stats,
      ])
      return [{ id, eid, gates, params, key }]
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
            populations: needed.populations,
            params: j.params,
            stats: needed.stats,
            space: 'raw',
          })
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
