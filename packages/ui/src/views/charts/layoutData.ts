import {
  type ChartDoc,
  gatesForSample,
  mappedParam,
  type SampleDoc,
  scopeSamples,
  type TableDoc,
  toEngineGates,
  type WorkspaceDoc,
} from '@flowstate/state'
import type { ChartData } from '../../export/charts'
import type { RenderEnv } from '../../export/data'
import { ensureLoaded } from '../../runtime'
import {
  buildRows,
  groupViews,
  neededStats,
  paramLabelsOf,
  type SampleStats,
  SCALE_SUFFIX,
  type TableRow,
} from '../tables/compute'
import { applyAlias, engineDims } from '../tables/useTableStats'
import { groupLabel } from '../workspace/samples'
import { buildChartData } from './data'

const cache = new Map<string, SampleStats>()

/**
 * The numbers of a saved chart for a layout page: the same assembly as the Charts tab (table
 * engine statistics -> `buildRows` -> `buildChartData`), computed on demand from the render
 * environment. Null when the chart or its table no longer exists. Samples that are not in the
 * engine yet are requested and left out until they load (the item re-renders then).
 */
export async function loadChartData(env: RenderEnv, chart: ChartDoc): Promise<ChartData | null> {
  const { doc } = env
  const table = doc.tables[chart.tableId]
  if (!table) return null
  const { rows, samples } = await loadTableRows(env, table)
  const home = doc.groups[table.groupId]
  const groupName = (id: string) => groupLabel(doc.groups[id]?.name ?? id)
  return buildChartData(chart, table, rows, home?.gates ?? {}, paramLabelsOf(samples), groupName)
}

/** The rows of a table, one per sample that its groups hold, computed on demand. */
export async function loadTableRows(
  env: RenderEnv,
  table: TableDoc,
): Promise<{ rows: TableRow[]; samples: SampleDoc[] }> {
  const { doc } = env
  const ids = scopeSamples(doc, table.groupId, table.scope)
  const samples = ids.flatMap((id) => (doc.samples[id] ? [doc.samples[id]] : []))
  const views = groupViews(doc, table)
  const home = doc.groups[table.groupId]
  const data: Record<string, SampleStats | undefined> = {}
  for (const s of samples) {
    const eid = env.engineIdOf(s.id)
    if (!eid) {
      void ensureLoaded(s.id)
      continue
    }
    const v = views[s.groupId]
    const n = neededStats(v?.columns ?? table.columns, v?.gates ?? home?.gates ?? {})
    if (n.populations.length === 0 && n.params.length === 0) continue
    const gates = toEngineGates(gatesForSample(doc, s.id))
    const alias: Record<string, string> = {}
    const dims = (ps: string[]) => engineDims(doc, s.id, s, ps, alias)
    // a parameter the sample lacks leaves its cells empty, as in the Tables tab, instead of
    // failing the chart (whichever sample the page shows)
    const have = new Set(s.params.map((p) => p.name))
    const known = (ps: string[]) =>
      ps.filter((p) => have.size === 0 || have.has(p) || mappedParam(s, p) !== undefined)
    const params = dims(known(n.params))
    const scaleParams = dims(known(n.scaleParams))
    const key = JSON.stringify([
      eid,
      env.compVersionOf(s.id),
      gates,
      params,
      n.populations,
      n.stats,
      scaleParams,
      n.scaleStats,
      alias,
    ])
    // a sample whose statistics fail is left out of the chart, not the whole chart
    const r =
      cache.get(key) ??
      (await sampleStats(env, eid, gates, n, params, scaleParams, alias).catch(() => undefined))
    if (!r) continue
    cache.set(key, r)
    if (cache.size > 500) cache.delete(cache.keys().next().value as string)
    data[s.id] = r
  }
  const rows = buildRows(table, samples, data, home?.gates ?? {}, home?.tailored, views)
  return { rows, samples }
}

/** One sample's engine statistics for a chart (raw, plus the columns on the displayed scale). */
async function sampleStats(
  env: RenderEnv,
  eid: string,
  gates: ReturnType<typeof toEngineGates>,
  n: ReturnType<typeof neededStats>,
  params: ReturnType<typeof engineDims>,
  scaleParams: ReturnType<typeof engineDims>,
  alias: Record<string, string>,
): Promise<SampleStats> {
  const r = await env.engine.stats({
    sample: eid,
    gates,
    populations: n.populations,
    params,
    stats: n.stats,
    space: 'raw',
  })
  if (scaleParams.length > 0) {
    const sc = await env.engine.stats({
      sample: eid,
      gates,
      populations: n.populations,
      params: scaleParams,
      stats: n.scaleStats,
      space: 'scale',
    })
    for (const [pop, val] of Object.entries(sc.results)) {
      const into = r.results[pop]
      if (!into) continue
      for (const [p, m] of Object.entries(val.params)) into.params[p + SCALE_SUFFIX] = m
    }
  }
  if (Object.keys(alias).length > 0) applyAlias(r, alias)
  return r
}

/** What a chart item's drawing depends on beyond its own fields (for the render cache key). */
export function chartDeps(env: RenderEnv, doc: WorkspaceDoc, chartId: string): unknown {
  const chart = doc.charts?.[chartId]
  const table = chart && doc.tables[chart.tableId]
  if (!chart || !table) return [chart ?? null]
  const ids = scopeSamples(doc, table.groupId, table.scope)
  const groups = new Set<string>([table.groupId])
  const samples = ids.map((id) => {
    const s = doc.samples[id]
    if (s) groups.add(s.groupId)
    return [
      id,
      s?.name,
      s?.groupId,
      s?.keywords,
      s?.tags,
      s?.transforms,
      s?.params,
      env.engineIdOf(id),
      env.compVersionOf(id),
    ]
  })
  return [
    chart,
    table,
    samples,
    [...groups].map((g) => [g, doc.groups[g]?.name, doc.groups[g]?.gates, doc.groups[g]?.tailored]),
    doc.transformDefaults,
  ]
}
