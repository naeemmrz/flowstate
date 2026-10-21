import type { Engine } from '@flowstate/engine'
import type { Dim, Gate, Hist1D, Hist2D, PointsResult, Tick } from '@flowstate/schemas'
import { gatesForSample, toEngineGates, type WorkspaceDoc } from '@flowstate/state'
import type { Rasterizer } from './raster'

/** Everything the renderer needs from the running app; injected so tests can fake it. */
export interface RenderEnv {
  engine: Engine
  doc: WorkspaceDoc
  engineIdOf(sampleId: string): string | undefined
  compVersionOf(sampleId: string): number
  /** Raster pixels per point: about 2 on screen, 3 to 4 for files. */
  scale: number
  raster: Rasterizer
}

const MAX_CACHE = 400
const cache = new Map<string, Promise<unknown>>()

/** Memoise an async engine call by key; failures are not cached. */
function memo<T>(key: string, make: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit) return hit as Promise<T>
  const p = make().catch((e) => {
    cache.delete(key)
    throw e
  })
  cache.set(key, p)
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value as string)
  return p
}

export function clearRenderCache(): void {
  cache.clear()
  frags.clear()
  fragBytes = 0
}

// Screen-resolution item fragments by render key, so a duplicated page, a page seen before or an
// item that only moved draws at once. Bounded by size (fragments carry PNG data URLs).
const FRAG_BUDGET = 48 * 1024 * 1024
const frags = new Map<string, string>()
let fragBytes = 0

export function cachedFragment(key: string): string | undefined {
  const hit = frags.get(key)
  if (hit !== undefined) {
    frags.delete(key)
    frags.set(key, hit)
  }
  return hit
}

export function rememberFragment(key: string, svg: string): void {
  const old = frags.get(key)
  if (old !== undefined) fragBytes -= key.length + old.length
  frags.delete(key)
  frags.set(key, svg)
  fragBytes += key.length + svg.length
  for (const [k, v] of frags) {
    if (fragBytes <= FRAG_BUDGET) break
    frags.delete(k)
    fragBytes -= k.length + v.length
  }
}

export interface SampleCtx {
  sampleId: string
  engineId: string
  compVersion: number
  gates: Gate[]
}

export function sampleCtx(env: RenderEnv, sampleId: string): SampleCtx | null {
  const engineId = env.engineIdOf(sampleId)
  if (!engineId || !env.doc.samples[sampleId]) return null
  return {
    sampleId,
    engineId,
    compVersion: env.compVersionOf(sampleId),
    gates: toEngineGates(gatesForSample(env.doc, sampleId)),
  }
}

const gatesKey = (g: Gate[]) => JSON.stringify(g)

export interface AxisInfoLite {
  range: [number, number]
  ticks: Tick[]
}

export function loadAxis(
  env: RenderEnv,
  dim: Dim,
  paramRange: number,
  override: [number, number] | null,
): Promise<AxisInfoLite> {
  return memo(`axis|${JSON.stringify([dim.transform, paramRange, override])}`, async () => {
    if (override) {
      const ticks = await env.engine.axisTicks(dim.transform, override)
      return { range: override, ticks }
    }
    const i = await env.engine.axisInfo(dim.transform, paramRange)
    return { range: i.default_range, ticks: i.ticks }
  })
}

/**
 * The axis range (scale units) for limits given in data units: ends left null keep `auto`. Falls
 * back to `auto` when the limits are reversed or cannot be converted.
 */
export function loadLimits(
  env: RenderEnv,
  dim: Dim,
  lim: [number | null, number | null] | null | undefined,
  auto: [number, number],
): Promise<[number, number]> {
  if (!lim || (lim[0] === null && lim[1] === null)) return Promise.resolve(auto)
  return memo(`lim|${JSON.stringify([dim.transform, lim, auto])}`, async () => {
    const vals = lim.filter((v): v is number => v !== null)
    const conv = await env.engine.convert(dim.transform, vals, false)
    let k = 0
    const lo = lim[0] === null ? auto[0] : (conv[k++] ?? Number.NaN)
    const hi = lim[1] === null ? auto[1] : (conv[k++] ?? Number.NaN)
    return Number.isFinite(lo) && Number.isFinite(hi) && hi > lo ? [lo, hi] : auto
  })
}

export function loadCounts(
  env: RenderEnv,
  c: SampleCtx,
): Promise<{ total: number; counts: Record<string, number> }> {
  return memo(`cnt|${c.engineId}|${c.compVersion}|${gatesKey(c.gates)}`, () =>
    env.engine.evaluate(c.engineId, c.gates),
  )
}

export function loadHist2d(
  env: RenderEnv,
  c: SampleCtx,
  x: Dim,
  y: Dim,
  xr: [number, number],
  yr: [number, number],
  bins: [number, number],
  chain: Gate[],
  population: string | null,
): Promise<Hist2D> {
  return memo(
    `h2|${c.engineId}|${c.compVersion}|${JSON.stringify([x, y, xr, yr, bins, population])}|${gatesKey(chain)}`,
    () =>
      env.engine.hist2d({
        sample: c.engineId,
        x,
        y,
        x_range: xr,
        y_range: yr,
        bins,
        gates: chain,
        population,
      }),
  )
}

export function loadHist1d(
  env: RenderEnv,
  c: SampleCtx,
  x: Dim,
  range: [number, number],
  bins: number,
  chain: Gate[],
  population: string | null,
): Promise<Hist1D> {
  return memo(
    `h1|${c.engineId}|${c.compVersion}|${JSON.stringify([x, range, bins, population])}|${gatesKey(chain)}`,
    () =>
      env.engine.hist1d({
        sample: c.engineId,
        x,
        range,
        bins,
        gates: chain,
        population,
      }),
  )
}

export function loadPoints(
  env: RenderEnv,
  c: SampleCtx,
  x: Dim,
  y: Dim,
  chain: Gate[],
  population: string | null,
  max: number,
): Promise<PointsResult> {
  return memo(
    `pt|${c.engineId}|${c.compVersion}|${JSON.stringify([x, y, population, max])}|${gatesKey(chain)}`,
    () =>
      env.engine.points({
        sample: c.engineId,
        x,
        y,
        gates: chain,
        population,
        max_points: max,
        seed: 42,
      }),
  )
}

export function loadStats(
  env: RenderEnv,
  c: SampleCtx,
  populations: (string | null)[],
  param: Dim,
  stats: string[],
): Promise<
  Record<string, { count: number; params: Record<string, Record<string, number | null>> }>
> {
  return memo(
    `st|${c.engineId}|${c.compVersion}|${JSON.stringify([populations, param, stats])}|${gatesKey(c.gates)}`,
    async () =>
      (
        await env.engine.stats({
          sample: c.engineId,
          gates: c.gates,
          populations,
          params: [param],
          stats: stats as never,
          space: 'raw',
        })
      ).results,
  )
}

/** Scale values a transform clamps to below / above (null where it does not clamp). */
export function loadClamp(env: RenderEnv, dim: Dim): Promise<[number | null, number | null]> {
  return memo(`clamp|${JSON.stringify(dim.transform)}`, async () => {
    try {
      const [a, b, c, d] = await env.engine.convert(
        dim.transform,
        [-1e12, -1e15, 1e12, 1e15],
        false,
      )
      const same = (u: number | undefined, v: number | undefined) =>
        u !== undefined && v !== undefined && Number.isFinite(u) && u === v ? u : null
      return [same(a, b), same(c, d)] as [number | null, number | null]
    } catch {
      return [null, null] as [number | null, number | null]
    }
  })
}
