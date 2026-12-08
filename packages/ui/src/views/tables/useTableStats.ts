import {
  gatesForSample,
  mappedParam,
  type SampleDoc,
  type TableDoc,
  toEngineGates,
  transformFor,
  useWorkspace,
} from '@flowstate/state'
import { useEffect, useMemo, useState } from 'react'
import {
  ensureLoaded,
  useRuntime,
  useWaitingGates,
  type WaitingRun,
  waitingSignature,
  waitingText,
} from '../../runtime'
import {
  type GroupView,
  type MissingCell,
  missingCells,
  type Needed,
  neededStats,
  type SampleStats,
  SCALE_SUFFIX,
} from './compute'

const cache = new Map<string, SampleStats>()
/** Jobs being computed now: a re-planned queue waits for them instead of skipping or repeating them. */
const running = new Map<string, Promise<SampleStats>>()
const ATTEMPTS = 3

export interface TableStatsState {
  data: Record<string, SampleStats | undefined>
  /** Samples with a result or a reported failure. */
  done: number
  total: number
  errors: Record<string, string>
  /** Cells that have no value because their sample has no statistics (yet), with the reason. */
  missing: MissingCell[]
  /** Names of the runs whose populations have no numbers yet (their cells are empty). */
  waitingRuns: string[]
  /** Why a cell has no value although its sample has statistics: its population waits for a run. */
  waitingFor: (sampleId: string, columnId: string) => string | undefined
  /** Run the failed samples again. */
  retry: () => void
}

export interface Job {
  id: string
  eid: string
  gates: ReturnType<typeof toEngineGates>
  params: { param: string; transform: ReturnType<typeof transformFor> }[]
  key: string
  populations: Needed['populations']
  stats: Needed['stats']
  scaleParams: { param: string; transform: ReturnType<typeof transformFor> }[]
  scaleStats: Needed['scaleStats']
  /** Mapped channels: the sample's parameter name -> the gate parameter name the columns use. */
  alias?: Record<string, string> | undefined
  /** Parameters asked for but absent from the sample: left out of the request, reported per cell. */
  unavailable?: Record<string, string> | undefined
}

type Eng = NonNullable<ReturnType<typeof useRuntime.getState>['engine']>

/**
 * Also give a mapped channel's result under the gate parameter name the table columns use. The
 * channel's own name stays, so a native column on the same channel still finds its values.
 */
export function applyAlias(r: SampleStats, alias: Record<string, string>): void {
  for (const v of Object.values(r.results))
    for (const [from, to] of Object.entries(alias))
      for (const sfx of ['', SCALE_SUFFIX])
        if (v.params[from + sfx] !== undefined)
          v.params[to + sfx] = v.params[from + sfx] as Record<string, number | null>
}

/**
 * Engine requests for the table's parameters on one sample: gate parameter names go through the
 * sample's channel map (`alias` records engine name -> gate name), and a channel asked for both
 * natively and through the map is requested once (the native column's scale wins).
 */
export function engineDims(
  doc: Parameters<typeof transformFor>[0],
  sampleId: string,
  smp: SampleDoc | undefined,
  ps: string[],
  alias: Record<string, string>,
): { param: string; transform: ReturnType<typeof transformFor> }[] {
  const out = new Map<string, { param: string; transform: ReturnType<typeof transformFor> }>()
  const target = (p: string) => (smp ? (mappedParam(smp, p) ?? p) : p)
  for (const p of ps)
    if (target(p) === p && !out.has(p))
      out.set(p, { param: p, transform: transformFor(doc, sampleId, p) })
  for (const p of ps) {
    const m = target(p)
    if (m === p) continue
    alias[m] = p
    if (!out.has(m)) out.set(m, { param: m, transform: transformFor(doc, sampleId, p) })
  }
  return [...out.values()]
}

/** One sample's statistics: cached, shared with a run already under way, or computed now. */
export function compute(engine: Eng, j: Job): Promise<SampleStats> {
  const hit = cache.get(j.key)
  if (hit) return Promise.resolve(hit)
  const going = running.get(j.key)
  if (going) return going
  const p = (async () => {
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
    if (j.stats.includes('mode')) await modeOnScale(engine, j, r)
    if (j.alias) applyAlias(r, j.alias)
    if (j.unavailable && Object.keys(j.unavailable).length > 0)
      (r as SampleStats).unavailable = j.unavailable
    cache.set(j.key, r)
    if (cache.size > 500) cache.delete(cache.keys().next().value as string)
    return r
  })().finally(() => running.delete(j.key))
  running.set(j.key, p)
  return p
}

/**
 * Data-space modes taken on the displayed scale: the scale request's mode (256 bins of the
 * transformed values), mapped back to data units with the parameter's transform. A linear 256-bin
 * mode of log-distributed fluorescence would only find the lowest bin.
 */
export async function modeOnScale(engine: Eng, j: Job, r: SampleStats): Promise<void> {
  const tf = new Map(j.scaleParams.map((d) => [d.param, d.transform]))
  for (const d of j.params) {
    const t = tf.get(d.param)
    if (!t) continue
    const at: Record<string, number | null>[] = []
    const vals: number[] = []
    for (const v of Object.values(r.results)) {
      const m = v.params[d.param + SCALE_SUFFIX]?.mode
      const into = v.params[d.param]
      if (typeof m !== 'number' || !into || !('mode' in into)) continue
      at.push(into)
      vals.push(m)
    }
    if (vals.length === 0) continue
    const back = await engine.convert(t, vals, true)
    at.forEach((into, i) => {
      const b = back[i]
      into.mode = typeof b === 'number' && Number.isFinite(b) ? b : null
    })
  }
}

/** `compute` with a few attempts (a failure is reported only when they all fail). */
export async function computeRetrying(
  engine: Eng,
  j: Job,
  live: () => boolean,
): Promise<SampleStats> {
  let last: unknown
  for (let k = 0; k < ATTEMPTS && live(); k++) {
    try {
      return await compute(engine, j)
    } catch (e) {
      last = e
      await new Promise((r) => setTimeout(r, 50 * (k + 1)))
    }
  }
  throw last ?? new Error('Cancelled')
}

/**
 * Engine statistics for every sample of a table. Each sample's group gives its own gates and
 * columns re-bound by path (`views`; else the home group's). Results are cached by (sample, comp
 * version, gates, requested columns), computed one sample at a time so the UI stays responsive.
 * Every sample of the rows is computed, whichever view was visited: samples still loading are
 * requested, a failed job is tried again, and what still has no value is listed in `missing`
 * (with the reason) and in `errors` (with `retry`).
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
  const [state, setState] = useState<{
    data: Record<string, SampleStats | undefined>
    errors: Record<string, string>
  }>({ data: {}, errors: {} })
  const [round, setRound] = useState(0)
  const waiting = useWaitingGates()
  const waitSig = waitingSignature(waiting)

  const group = table ? doc.groups[table.groupId] : undefined
  const needed = useMemo(() => {
    if (!table) return null
    const byGroup: Record<string, Needed> = {}
    for (const [g, v] of Object.entries(views ?? {})) byGroup[g] = neededStats(v.columns, v.gates)
    const home = group ? neededStats(table.columns, group.gates) : null
    return { home, byGroup }
  }, [table, group, views])

  const jobs = useMemo((): Job[] => {
    if (!table || !needed) return []
    return sampleIds.flatMap((id) => {
      const eid = engineIds[id]
      const n = needed.byGroup[doc.samples[id]?.groupId ?? ''] ?? needed.home
      if (!eid || !n) return []
      const gates = toEngineGates(gatesForSample(doc, id))
      const smp = doc.samples[id]
      const alias: Record<string, string> = {}
      const dims = (ps: string[]) => engineDims(doc, id, smp, ps, alias)
      // a parameter the sample lacks must not fail the whole sample: only its cells stay empty
      const have = new Set(smp?.params.map((p) => p.name))
      const unavailable: Record<string, string> = {}
      const known = (ps: string[]) =>
        ps.filter((p) => {
          if (have.size === 0 || have.has(p) || (smp && mappedParam(smp, p))) return true
          unavailable[p] = `This sample has no parameter '${p}'`
          return false
        })
      const params = dims(known(n.params))
      const scaleParams = dims(known(n.scaleParams))
      const key = JSON.stringify([
        eid,
        compVersion[id] ?? 0,
        gates,
        params,
        n.populations,
        n.stats,
        scaleParams,
        n.scaleStats,
        waitSig,
        unavailable,
        alias,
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
          unavailable,
          alias: Object.keys(alias).length > 0 ? alias : undefined,
        },
      ]
    })
  }, [table, needed, sampleIds, engineIds, compVersion, doc, waitSig])

  const sig = jobs.map((j) => j.key).join('#')
  // Samples whose data is not in the engine yet are loaded here; they count towards the total.
  const unloaded = sampleIds.filter((id) => !engineIds[id])
  const failed = unloaded.filter((id) => status[id] === 'missing' || status[id] === 'error')
  const pending = unloaded.length - failed.length
  const unloadedKey = unloaded.map((id) => `${id}:${status[id] ?? ''}`).join(',')
  // biome-ignore lint/correctness/useExhaustiveDependencies: unloadedKey lists the samples to load
  useEffect(() => {
    if (!engine) return
    // a sample whose load ended without a result (status back to idle) is requested again
    for (const id of unloaded) if (status[id] !== 'loading') void ensureLoaded(id)
  }, [engine, unloadedKey])

  // biome-ignore lint/correctness/useExhaustiveDependencies: sig and round encode everything the jobs depend on
  useEffect(() => {
    if (!engine || !needed) return
    let live = true
    const data: Record<string, SampleStats | undefined> = {}
    for (const j of jobs) data[j.id] = cache.get(j.key)
    setState({ data, errors: {} })
    void (async () => {
      for (const j of jobs) {
        if (!live) return
        if (data[j.id]) continue
        try {
          // a job another run is computing is awaited, so its result always lands in this run
          const r = await computeRetrying(engine, j, () => live)
          data[j.id] = r
          if (live) setState((s) => ({ ...s, data: { ...s.data, [j.id]: r } }))
        } catch (e) {
          if (live) {
            const m = e instanceof Error ? e.message : String(e)
            setState((s) => ({ ...s, errors: { ...s.errors, [j.id]: m } }))
          }
        }
        await new Promise((r) => setTimeout(r, 0))
      }
    })()
    return () => {
      live = false
    }
  }, [engine, sig, round])

  const retry = () => {
    for (const id of failed) void ensureLoaded(id)
    setRound((n) => n + 1)
  }
  const loadErrors: Record<string, string> = {}
  for (const id of failed)
    loadErrors[id] = runtimeErrors[id] ?? 'The sample data could not be loaded'
  const errors = failed.length ? { ...loadErrors, ...state.errors } : state.errors
  // a sample counts as done once it has a result or a reported failure
  const doneJobs = jobs.filter((j) => state.data[j.id] || state.errors[j.id]).length
  const total = jobs.length + pending + failed.length
  const reasons: Record<string, string> = { ...errors }
  for (const id of sampleIds) {
    if (state.data[id] || reasons[id]) continue
    reasons[id] = engineIds[id] ? 'Not computed yet' : 'The sample is still loading'
  }
  const missing = missingCells(
    table,
    sampleIds,
    state.data,
    views,
    doc.samples,
    reasons,
    group?.gates,
  )
  // populations waiting for a run count 0 events in the engine: their cells stay empty, not 0
  const data = useMemo(() => {
    if (waiting.size === 0) return state.data
    const out: Record<string, SampleStats | undefined> = {}
    for (const [id, r] of Object.entries(state.data)) {
      if (!r) continue
      const results = { ...r.results }
      for (const g of waiting.keys()) delete results[g]
      out[id] = { ...r, results }
    }
    return out
  }, [state.data, waiting])
  const waitingFor = (sampleId: string, columnId: string): string | undefined => {
    const s = doc.samples[sampleId]
    const cols = (s && views?.[s.groupId]?.columns) || table?.columns || []
    const c = cols.find((x) => x.id === columnId)
    const w: WaitingRun | undefined =
      c &&
      [
        c.population,
        c.stat === 'percent_ancestor' || c.stat === 'absolute_count' ? c.ancestor : undefined,
      ]
        .map((p) => (p ? waiting.get(p) : undefined))
        .find(Boolean)
    return w ? waitingText(w) : undefined
  }
  return {
    data,
    waitingRuns: [...new Set([...waiting.values()].filter((w) => !w.failed).map((w) => w.run))],
    waitingFor,
    done: doneJobs + failed.length,
    total,
    errors,
    missing,
    retry,
  }
}
