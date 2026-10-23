import type { Engine } from '@flowstate/engine'
import { type Dim, type ParamInfo, Shape, TransformSpec } from '@flowstate/schemas'
import {
  descendants,
  type GateDoc,
  type GroupDoc,
  gatesForSample,
  type PlotKind,
  type PlotView,
  type SampleDoc,
  toEngineGates,
  transformFor,
  useWorkspace,
  type WorkspaceDoc,
} from '@flowstate/state'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { safeStorage } from '../../shell/settings'
import { reexpressShape } from './convert'
import { popKey, ROOT_KEY, sameTransform } from './lib'

/**
 * Gating presets: a gating strategy saved by marker ("CD3", "Live/Dead") rather than by channel, kept
 * in the app (not the project) so it can be applied to any experiment. Applying maps each marker to a
 * channel of the current data and can move the gates to follow voltage or brightness differences.
 */
export const PRESET_FORMAT = 'flowstate-gating-preset'

export interface PresetChannel {
  /** Channel in the experiment the preset was saved from ("BV510-A"). */
  param: string
  stain: string | null
  kind: ParamInfo['kind']
  /** What the channel measures, as named when saving ("Live/Dead", "CD3", "FSC-A"). */
  marker: string
  /** Scale the preset's gate coordinates on this channel are in. */
  transform: TransformSpec
  /**
   * Histogram of the population this channel is first gated in, of asinh(raw / c) over the fixed
   * window `ASINH_LO`..`ASINH_HI` (so it does not depend on the scale the gates are drawn on), used to
   * match brightness on new data. Absent when the sample was not loaded.
   */
  ref?: { c: number; bins: number[] }
  /** Whether the channel was compensated where the preset was saved (fluorescence channels only). */
  comp?: { on: boolean; name: string | null }
}

export interface PresetGate {
  id: string
  name: string
  /** Another preset gate, or null for the population the preset is applied under. */
  parent: string | null
  dims: Dim[]
  shape: Shape
  color?: string
  quadId?: string
}

export interface PresetView {
  x: Dim
  y: Dim | null
  kind: PlotKind
}

export interface GatingPreset {
  format: typeof PRESET_FORMAT
  version: 1
  id: string
  name: string
  created: string
  channels: PresetChannel[]
  /** Parents before children. */
  gates: PresetGate[]
  /** Plot axes per gate id, and `ROOT_KEY` for the population the preset is applied under. */
  views: Record<string, PresetView>
}

// ---------- library ----------

interface PresetStore {
  presets: GatingPreset[]
  /** The preset saved or applied last (preselected in the apply dialog). */
  lastId: string | null
  /** Adds the preset, replacing one with the same name. */
  save: (p: GatingPreset) => void
  remove: (id: string) => void
  rename: (id: string, name: string) => void
  markUsed: (id: string) => void
}

/** Remember in the open project that this preset was saved or applied in it (it travels with the file). */
function track(id: string) {
  // bookkeeping: no undo step of its own
  useWorkspace.getState().dispatch({ type: 'trackPresets', ids: [id] }, 'preset-track', {
    amend: true,
  })
}

export const usePresets = create<PresetStore>()(
  persist(
    (set) => ({
      presets: [],
      lastId: null,
      save: (p) => {
        track(p.id)
        set((s) => ({
          lastId: p.id,
          presets: [...s.presets.filter((q) => q.id !== p.id && !sameName(q.name, p.name)), p].sort(
            (a, b) => a.name.localeCompare(b.name),
          ),
        }))
      },
      remove: (id) =>
        set((s) => ({
          presets: s.presets.filter((p) => p.id !== id),
          lastId: s.lastId === id ? null : s.lastId,
        })),
      rename: (id, name) =>
        set((s) => ({
          presets: s.presets
            .filter((p) => p.id === id || !sameName(p.name, name))
            .map((p) => (p.id === id ? { ...p, name: name.trim() } : p))
            .sort((a, b) => a.name.localeCompare(b.name)),
        })),
      markUsed: (id) => {
        track(id)
        set({ lastId: id })
      },
    }),
    {
      name: 'flowstate.gatingPresets',
      storage: safeStorage,
      version: 1,
      partialize: ({ presets, lastId }) => ({ presets, lastId }),
    },
  ),
)

export const sameName = (a: string, b: string): boolean =>
  a.trim().toLowerCase() === b.trim().toLowerCase()

const isPreset = (x: unknown): x is GatingPreset => {
  const p = x as Partial<GatingPreset> | null
  return (
    !!p &&
    p.format === PRESET_FORMAT &&
    typeof p.id === 'string' &&
    typeof p.name === 'string' &&
    Array.isArray(p.channels) &&
    Array.isArray(p.gates) &&
    typeof p.views === 'object'
  )
}

/**
 * The library with a project's embedded presets merged in: a preset whose id is already there is
 * skipped; one whose name is taken by a different preset comes in as "<name> (from <project>)".
 */
export function mergeProjectPresets(
  library: GatingPreset[],
  incoming: unknown,
  project: string,
): { presets: GatingPreset[]; added: number } {
  const out = [...library]
  let added = 0
  for (const p of Array.isArray(incoming) ? incoming : []) {
    if (!isPreset(p) || out.some((q) => q.id === p.id)) continue
    let name = p.name
    if (out.some((q) => sameName(q.name, name))) {
      const base = `${p.name} (from ${project.trim() || 'project'})`
      name = base
      for (let i = 2; out.some((q) => sameName(q.name, name)); i++) name = `${base} ${i}`
    }
    out.push({ ...p, name })
    added++
  }
  return { presets: out.sort((a, b) => a.name.localeCompare(b.name)), added }
}

/** Presets this project used (saved or applied), for project.json. */
export function projectPresets(doc: Pick<WorkspaceDoc, 'presetIds'>): GatingPreset[] {
  const ids = new Set(doc.presetIds ?? [])
  return usePresets.getState().presets.filter((p) => ids.has(p.id))
}

// ---------- saving ----------

/** Gates made by an analysis run (clusters, embeddings) depend on that run and are not saved. */
function analysisGate(g: GateDoc, sample: SampleDoc | undefined): boolean {
  if (g.stepId) return true
  return g.dims.some((d) => sample?.params.find((p) => p.name === d.param)?.kind === 'other')
}

/** Order gates so every parent precedes its children (stored order may not, after a move). */
function topoOrder<T extends { id: string; parent: string | null }>(gates: T[]): T[] {
  const ids = new Set(gates.map((g) => g.id))
  const byParent = new Map<string | null, T[]>()
  for (const g of gates) {
    const p = g.parent !== null && ids.has(g.parent) ? g.parent : null
    byParent.set(p, [...(byParent.get(p) ?? []), g])
  }
  const out: T[] = []
  const walk = (p: string | null) => {
    for (const g of byParent.get(p) ?? []) {
      out.push(g)
      walk(g.id)
    }
  }
  walk(null)
  return out
}

/**
 * The gates a preset saves: the whole tree, or `top` and everything inside it. Analysis gates, and
 * gates inside them or combining them, are left out (`dropped` names them).
 */
export function presetGates(
  group: GroupDoc,
  sample: SampleDoc | undefined,
  top: string | null,
): { gates: GateDoc[]; dropped: string[] } {
  const within = top ? new Set([top, ...descendants(group.gates, top)]) : null
  const ordered = topoOrder(
    group.gateOrder.flatMap((id) => {
      const g = group.gates[id]
      return g && (!within || within.has(id)) ? [g] : []
    }),
  )
  const kept = new Set<string>()
  const gates: GateDoc[] = []
  const dropped: string[] = []
  for (const g of ordered) {
    const parentOk = g.id === top || g.parent === null || kept.has(g.parent)
    const operandsOk =
      g.shape.kind !== 'boolean' || g.shape.operands.every((o) => kept.has(o) || o === g.parent)
    if (parentOk && operandsOk && !analysisGate(g, sample)) {
      kept.add(g.id)
      gates.push(g)
    } else dropped.push(g.name)
  }
  return { gates, dropped }
}

/** Whether the channel of this sample is compensated, and by which matrix. */
export function compState(
  doc: WorkspaceDoc | undefined,
  sample: SampleDoc | undefined,
  param: string,
): { on: boolean; name: string | null } | undefined {
  const p = sample?.params.find((q) => q.name === param)
  if (!doc || !sample || !p || p.kind !== 'fluor') return undefined
  const m = sample.compensationId ? doc.compensations[sample.compensationId] : undefined
  return m?.spec.detectors.includes(param) ? { on: true, name: m.name } : { on: false, name: null }
}

/** Channels the gates are drawn on, in first-use order. */
export function presetChannelsOf(
  gates: GateDoc[],
  sample: SampleDoc | undefined,
  doc?: WorkspaceDoc,
): PresetChannel[] {
  const out: PresetChannel[] = []
  for (const g of gates)
    for (const d of g.dims) {
      if (out.some((c) => c.param === d.param)) continue
      const p = sample?.params.find((q) => q.name === d.param)
      const comp = compState(doc, sample, d.param)
      out.push({
        param: d.param,
        stain: p?.stain ?? null,
        kind: p?.kind ?? 'fluor',
        marker: (p?.stain?.trim() || d.param).trim(),
        transform: d.transform,
        ...(comp ? { comp } : {}),
      })
    }
  return out
}

/** For each channel, the population (a gate id, or null for the top) it is first gated in. */
export function refPopulations(
  gates: { parent: string | null; dims: Dim[] }[],
): Map<string, string | null> {
  const out = new Map<string, string | null>()
  for (const g of gates) for (const d of g.dims) if (!out.has(d.param)) out.set(d.param, g.parent)
  return out
}

// ---------- brightness reference ----------

/** Window of asinh(raw / c) the reference and the data are binned over: wide enough to clip nothing. */
export const ASINH_LO = -6
export const ASINH_HI = 14
export const REF_BINS = 400
const STEP = (ASINH_HI - ASINH_LO) / REF_BINS
const binCentre = (i: number): number => ASINH_LO + (i + 0.5) * STEP

/** Cofactor of a channel from its range (a fixed fraction of it), so it does not depend on the data. */
export const cofactorOf = (range: number): number => Math.max(range, 1) / 2000

/** Gaussian smoothing over histogram bins. */
function smooth(h: number[], sigma: number): number[] {
  const r = Math.ceil(3 * sigma)
  const k: number[] = []
  for (let i = -r; i <= r; i++) k.push(Math.exp(-(i * i) / (2 * sigma * sigma)))
  const sum = k.reduce((a, b) => a + b, 0)
  return h.map((_, i) => {
    let v = 0
    for (let j = -r; j <= r; j++) v += (h[i + j] ?? 0) * (k[j + r] as number)
    return v / sum
  })
}

/** Normalised histogram of asinh(raw / (k·c)) over the window (k = 1: the values as they are). */
function asinhHist(raw: number[], c: number, k = 1): number[] {
  const h = new Array<number>(REF_BINS).fill(0)
  const d = k * c
  let n = 0
  for (const v of raw) {
    const i = Math.floor((Math.asinh(v / d) - ASINH_LO) / STEP)
    if (i >= 0 && i < REF_BINS) h[i] = (h[i] as number) + 1
    n++
  }
  return n ? h.map((x) => x / n) : h
}

/** Reference histogram of raw values (see `PresetChannel.ref`); undefined with < 200 events. */
export function referenceHist(raw: number[], c: number): PresetChannel['ref'] | undefined {
  const v = raw.filter(Number.isFinite)
  if (v.length < 200 || !(c > 0)) return undefined
  return { c, bins: asinhHist(v, c).map((x) => Math.round(x * 1e7) / 1e7) }
}

/** Every x value of an interleaved x,y point buffer. */
const xs = (data: Float32Array): number[] => {
  const out: number[] = []
  for (let i = 0; i < data.length; i += 2) out.push(data[i] as number)
  return out
}

const LINEAR: TransformSpec = { type: 'linear' }

/**
 * Build a preset from a group's gates. With an engine and the sample loaded, each channel gets a
 * reference histogram for matching brightness when the preset is applied.
 */
export async function capturePreset(opts: {
  engine: Engine | null
  engineId: string | null
  doc: WorkspaceDoc
  sample: SampleDoc
  group: GroupDoc
  name: string
  top: string | null
  markers: Record<string, string>
  /** Save this sample's edited (tailored) shapes instead of the group's gates. */
  tailored?: boolean
  makeId: () => string
}): Promise<GatingPreset> {
  const { engine, engineId, doc, sample, group } = opts
  const own = opts.tailored ? (group.tailored[sample.id] ?? {}) : {}
  const { gates } = presetGates(group, sample, opts.top)
  const channels = presetChannelsOf(gates, sample, doc).map((c) => ({
    ...c,
    marker: opts.markers[c.param]?.trim() || c.marker,
  }))
  const pgates: PresetGate[] = gates.map((g) => ({
    id: g.id,
    name: g.name,
    parent: g.id === opts.top ? null : g.parent,
    dims: g.dims,
    shape: own[g.id] ?? g.shape,
    ...(g.color ? { color: g.color } : {}),
    ...(g.quadId ? { quadId: g.quadId } : {}),
  }))
  if (engine && engineId) {
    const engineGates = toEngineGates(
      opts.tailored
        ? gatesForSample(doc, sample.id)
        : group.gateOrder.flatMap((id) => (group.gates[id] ? [group.gates[id]] : [])),
    )
    const topParent = opts.top ? (group.gates[opts.top]?.parent ?? null) : null
    const refs = refPopulations(pgates)
    for (const c of channels) {
      const pop = refs.get(c.param)
      const info = sample.params.find((q) => q.name === c.param)
      if (pop === undefined || !info) continue
      const dim: Dim = { param: c.param, transform: LINEAR }
      try {
        const res = await engine.points({
          sample: engineId,
          x: dim,
          y: dim,
          gates: engineGates,
          population: pop ?? topParent,
          max_points: 20_000,
          seed: 7,
        })
        const ref = referenceHist(xs(res.data), cofactorOf(info.range))
        if (ref) c.ref = ref
      } catch {
        // No reference: the preset still applies, without brightness matching on this channel.
      }
    }
  }
  const views: Record<string, PresetView> = {}
  const keep = (v: PlotView | undefined): PresetView | undefined =>
    v ? { x: v.x, y: v.y, kind: v.kind } : undefined
  const topView = keep(
    group.views[popKey(opts.top ? (group.gates[opts.top]?.parent ?? null) : null)],
  )
  if (topView) views[ROOT_KEY] = topView
  for (const g of pgates) {
    const v = keep(group.views[g.id])
    if (v) views[g.id] = v
  }
  return {
    format: PRESET_FORMAT,
    version: 1,
    id: opts.makeId(),
    name: opts.name.trim(),
    created: new Date().toISOString(),
    channels,
    gates: pgates,
    views,
  }
}

// ---------- matching markers to channels ----------

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '')
const tokens = (s: string | null): string[] =>
  s
    ? s
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean)
    : []

/** Names that mean the same marker on different panels. */
const SYNONYMS: string[][] = [
  [
    'livedead',
    'ld',
    'live',
    'dead',
    'viability',
    'viab',
    'zombie',
    'aqua',
    'fvs',
    '7aad',
    'dapi',
    'pi',
    'sytox',
    'ghost',
    'efluor780',
    'ef780',
    'efluor506',
    'ef506',
    'nearir',
    'nir',
    'lived',
    'viakrome',
    'livedeadfixable',
  ],
  ['cd127', 'il7r', 'il7ra'],
  ['cd25', 'il2ra'],
  ['foxp3', 'fox3'],
  ['cd45ra', '45ra'],
  ['ki67', 'mki67'],
  ['ccr7', 'cd197'],
]
const synonymsOf = (m: string): string[] => SYNONYMS.find((s) => s.includes(m)) ?? [m]

const scatterLike = (c: Pick<PresetChannel, 'kind' | 'stain'>): boolean =>
  c.kind === 'scatter' || c.kind === 'time'

/** How well a channel of the current data fits a preset marker (0 = not at all, 100 = certain). */
export function matchScore(c: PresetChannel, p: ParamInfo): number {
  if (p.kind === 'other') return 0
  const m = norm(c.marker)
  if (scatterLike(c)) {
    if (p.kind !== c.kind) return 0
    return norm(p.name) === norm(c.param) || norm(p.name) === m ? 100 : 0
  }
  if (p.kind === 'scatter' || p.kind === 'time') return 0
  const st = p.stain ? norm(p.stain) : ''
  const toks = tokens(p.stain)
  if (st && (st === m || (c.stain && st === norm(c.stain)))) return 100
  if (m && toks.includes(m)) return 90
  if (synonymsOf(m).some((s) => toks.includes(s) || st === s)) return 80
  if (m && norm(p.name) === m) return 75
  if (norm(p.name) === norm(c.param)) {
    // Same detector but another marker on it now: only a weak hint.
    const stainsDiffer = !!p.stain && !!c.stain && st !== norm(c.stain)
    return stainsDiffer ? 20 : 60
  }
  return 0
}

/** Best one-to-one assignment of preset channels to channels here (greedy by score, ≥ 50). */
export function matchChannels(
  channels: PresetChannel[],
  params: ParamInfo[],
): Record<string, string | null> {
  const pairs: { c: string; p: string; s: number }[] = []
  for (const c of channels)
    for (const p of params) {
      const s = matchScore(c, p)
      if (s >= 50) pairs.push({ c: c.param, p: p.name, s })
    }
  pairs.sort((a, b) => b.s - a.s)
  const out: Record<string, string | null> = Object.fromEntries(
    channels.map((c) => [c.param, null]),
  )
  const used = new Set<string>()
  for (const { c, p } of pairs)
    if (out[c] === null && !used.has(p)) {
      out[c] = p
      used.add(p)
    }
  return out
}

// ---------- brightness matching ----------

/** Weighted correlation of two histograms over the bins where either has mass. */
function correlation(a: number[], b: number[], w: number[]): number {
  const top = Math.max(...a, ...b) * 1e-3
  const idx: number[] = []
  for (let i = 0; i < a.length; i++)
    if ((a[i] as number) > top || (b[i] as number) > top) idx.push(i)
  let sw = 0
  let ma = 0
  let mb = 0
  for (const i of idx) {
    const x = w[i] as number
    sw += x
    ma += x * (a[i] as number)
    mb += x * (b[i] as number)
  }
  if (sw === 0) return 0
  ma /= sw
  mb /= sw
  let sab = 0
  let saa = 0
  let sbb = 0
  for (const i of idx) {
    const x = w[i] as number
    const u = (a[i] as number) - ma
    const v = (b[i] as number) - mb
    sab += x * u * v
    saa += x * u * u
    sbb += x * v * v
  }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0
}

/** x of the highest prominent peak of a smoothed histogram (parabolic refinement), or null. */
function topPeak(h: number[]): number | null {
  const max = Math.max(...h)
  if (max <= 0) return null
  for (let i = h.length - 2; i >= 1; i--) {
    const m = h[i] as number
    if (m >= 0.05 * max && m > (h[i - 1] as number) && m >= (h[i + 1] as number)) {
      const l = h[i - 1] as number
      const r = h[i + 1] as number
      const d = l - 2 * m + r
      const off = d < 0 ? (0.5 * (l - r)) / d : 0
      return binCentre(i + off)
    }
  }
  return null
}

/**
 * Where the bright population of a marker channel starts: the valley between its main peak and a
 * bright peak at least one asinh unit above it. Null for a channel with a single population.
 */
function valleyOf(h: number[]): number | null {
  const top = topPeak(h)
  let main = 0
  for (let i = 1; i < h.length; i++) if ((h[i] as number) > (h[main] as number)) main = i
  if (top === null || top - binCentre(main) < 1) return null
  const topBin = Math.round((top - ASINH_LO) / STEP - 0.5)
  let v = main
  for (let i = main; i <= topBin && i < h.length; i++)
    if ((h[i] as number) < (h[v] as number)) v = i
  return binCentre(v)
}

export interface FactorEstimate {
  /** Raw values here ≈ factor × raw values in the saved experiment (correlation fit). */
  factor: number
  /** Match of the histogram shapes at that factor (weighted correlation, -1..1). */
  quality: number
  /** The same shapes with no change, for comparison. */
  quality1: number
  /** Ratio of the highest peaks (positive population), or null when it could not be told. */
  peakRatio: number | null
  /** The fit ran into the limit of the search. */
  atLimit: boolean
  /** The reference has a bright population but the data show none to line up. */
  noBright?: boolean
}

/** Factors between ×1/8 and ×8. */
export const FACTOR_MAX = 8
const LN_MAX = Math.log(FACTOR_MAX)
/** The factors must agree this closely (ratio) between the two estimates. */
export const AGREE = 1.2
/** Below this match the shapes do not line up well enough to trust a factor. */
export const MIN_QUALITY = 0.8
/** Factors closer to 1 than this (5%) are treated as no change. */
export const NEGLIGIBLE = Math.log(1.05)
/** A move must beat no move by this much correlation. */
const MARGIN = 0.03
const SMOOTH_FIT = 3
const SMOOTH_PEAK = 4

/**
 * Estimate the multiplicative factor (voltage / brightness) between this population's raw values and
 * the reference. Both are binned as asinh(raw / c) over a fixed window, so the estimate does not
 * depend on the scale the gates use. The factor is the shift of the positive part (ln k) that
 * maximises the smoothed correlation, weighting bins by |x| so the positive population drives it;
 * it is cross-checked against the ratio of the highest peaks.
 */
export function estimateFactor(raw: number[], ref: { c: number; bins: number[] }): FactorEstimate {
  const { c } = ref
  const refSm = smooth(ref.bins, SMOOTH_FIT)
  const refPeaks = smooth(ref.bins, SMOOTH_PEAK)
  const here = topPeak(smooth(asinhHist(raw, c), SMOOTH_PEAK))
  const there = topPeak(refPeaks)
  // Peaks near zero tell nothing about a factor (asinh is linear there).
  const peakRatio =
    here !== null && there !== null && Math.min(here, there) > 1
      ? Math.sinh(here) / Math.sinh(there)
      : null
  // A marker channel (negative and bright populations): line up the bright populations only, since
  // the negative one is mostly noise and spill that does not scale, and could be mistaken for it.
  const xvRef = valleyOf(refPeaks)
  const xvHere = xvRef === null ? null : valleyOf(smooth(asinhHist(raw, c), SMOOTH_PEAK))
  const used =
    xvRef !== null && xvHere !== null ? raw.filter((v) => Math.asinh(v / c) >= xvHere) : raw
  const w = refSm.map((_, i) =>
    xvRef === null
      ? Math.abs(binCentre(i)) + 0.1
      : binCentre(i) >= xvRef + 0.3
        ? binCentre(i) - xvRef
        : 0,
  )
  const corr = (t: number) =>
    correlation(smooth(asinhHist(used, c, Math.exp(t)), SMOOTH_FIT), refSm, w)
  const at = (t: number) => corr(t) - 0.001 * Math.abs(t)
  let bestT = 0
  let best = at(0)
  for (let t = -LN_MAX; t <= LN_MAX + 1e-9; t += 0.02) {
    const q = at(t)
    if (q > best) {
      best = q
      bestT = t
    }
  }
  const mid = bestT
  for (let t = mid - 0.02; t <= mid + 0.02 + 1e-9; t += 0.002) {
    const q = at(t)
    if (q > best) {
      best = q
      bestT = t
    }
  }
  return {
    factor: Math.exp(bestT),
    quality: corr(bestT),
    quality1: corr(0),
    peakRatio,
    atLimit: Math.abs(bestT) >= LN_MAX - 0.03,
    ...(xvRef !== null && xvHere === null ? { noBright: true } : {}),
  }
}

export interface Decision {
  status: 'moved' | 'unchanged' | 'unclear'
  /** The factor to apply (1 unless moved). */
  factor: number
  /** Why it is unclear, with the numbers. */
  why?: string
}

const x2 = (v: number) => `×${v.toFixed(2)}`

/** Whether to trust the estimate: move, leave alone, or ask the user to check the gate. */
export function decide(e: FactorEstimate): Decision {
  const lnk = Math.log(e.factor)
  const nums = `fit ${x2(e.factor)}${e.peakRatio ? `, peaks ${x2(e.peakRatio)}` : ''}, match ${e.quality.toFixed(2)}`
  const unclear = (why: string): Decision => ({
    status: 'unclear',
    factor: 1,
    why: `${why} (${nums})`,
  })
  if (e.noBright) return unclear('no bright population found to line up')
  if (e.quality < MIN_QUALITY) return unclear('the shapes do not match well enough')
  if (e.peakRatio !== null && Math.abs(Math.log(e.peakRatio) - lnk) > Math.log(AGREE))
    return unclear('two estimates disagree')
  if (Math.abs(lnk) < NEGLIGIBLE) return { status: 'unchanged', factor: 1 }
  if (e.atLimit) return unclear('the factor is at the limit of what is checked')
  if (e.quality - e.quality1 < MARGIN) {
    // A small factor that fits no better than none: the data are consistent with no change.
    if (Math.abs(lnk) < Math.log(1.15)) return { status: 'unchanged', factor: 1 }
    return unclear('moving does not fit clearly better')
  }
  return { status: 'moved', factor: e.factor }
}

// ---------- applying ----------

export interface ChannelReport {
  marker: string
  target: string
  factor: number
  /** Match of the shapes at the chosen factor; null when there was nothing to compare. */
  quality: number | null
  status: 'moved' | 'unchanged' | 'unclear' | 'not-checked' | 'left-out'
  /** Why it was not checked / is unclear (shown after the status). */
  note?: string
  /** Compensation differs from where the preset was saved. */
  comp?: string
}

export interface AppliedPreset {
  gates: GateDoc[]
  views: Record<string, PlotView>
  channels: ChannelReport[]
  /** Gates left out, and why. */
  dropped: { name: string; why: string }[]
  /** Samples of the group that got none of these gates, or a new group for them (see `plan`). */
  samples: SampleReport[]
  /** Groups to make first (the gates then go to `group`, not the current one). */
  plan?: { group: { id: string; name: string }; move: string[] } | undefined
  /** Existing gates (with their subtrees) the new ones replace, removed in the same undo step. */
  replaces?: string[] | undefined
}

/**
 * Gates of the preset that already exist in `gates` under `parent` (same names down the same
 * path): their names, and the ids of the existing top-level ones.
 */
export function existingPresetGates<T extends { id: string; name: string; parent: string | null }>(
  preset: { gates: T[] },
  gates: Record<string, GateDoc>,
  parent: string | null,
): { names: string[]; roots: string[] } {
  const at = new Map<string, string>() // preset gate id -> existing gate id
  const names: string[] = []
  const roots: string[] = []
  for (const g of topoOrder(preset.gates)) {
    const under = g.parent === null ? parent : (at.get(g.parent) ?? undefined)
    if (under === undefined) continue
    const hit = Object.values(gates).find(
      (x) => x.parent === under && x.name.toLowerCase() === g.name.toLowerCase(),
    )
    if (!hit) continue
    at.set(g.id, hit.id)
    names.push(g.name)
    if (g.parent === null) roots.push(hit.id)
  }
  return { names, roots }
}

export interface SampleReport {
  id: string
  name: string
  status: 'ok' | 'lacks' | 'compensation' | 'left-out' | 'matched'
  detail?: string
}

/** Compensation of the channel here differs from where the preset was saved: a message, or null. */
export function compWarning(
  doc: WorkspaceDoc,
  sample: SampleDoc,
  c: PresetChannel,
  target: string,
): string | null {
  const here = compState(doc, sample, target)
  if (!c.comp || !here || c.comp.on === here.on) return null
  return c.comp.on
    ? `Saved on compensated data${c.comp.name ? ` (${c.comp.name})` : ''}; ${sample.name} is not compensated on this channel.`
    : `Saved on uncompensated data; ${sample.name} is compensated${here.name ? ` (${here.name})` : ''}.`
}

/** Channels (of the mapping) that a sample does not have. */
export const missingChannels = (sample: SampleDoc, mapping: Record<string, string | null>) =>
  [...new Set(Object.values(mapping).filter((t): t is string => !!t))].filter(
    (t) => !sample.params.some((p) => p.name === t),
  )

/**
 * Turn a preset into gates for `group`, under `parent`: markers mapped to channels by `mapping`
 * (null leaves the marker's gates out), coordinates re-expressed on this sample's transforms and,
 * with `adjust`, moved by each channel's brightness factor estimated on `sample`.
 */
export async function applyPreset(opts: {
  engine: Engine | null
  engineId: string | null
  doc: WorkspaceDoc
  sample: SampleDoc
  group: GroupDoc
  preset: GatingPreset
  mapping: Record<string, string | null>
  parent: string | null
  adjust: boolean
  makeId: () => string
}): Promise<AppliedPreset> {
  const { engine, engineId, doc, sample, group, preset, mapping } = opts
  const channel = new Map(preset.channels.map((c) => [c.param, c]))
  // Leave out gates on a left-out marker, gates inside them, and combinations of them.
  const out = new Map<string, string>()
  const markerOf = (param: string) => channel.get(param)?.marker ?? param
  for (const g of topoOrder(preset.gates)) {
    const gone = g.dims.find((d) => !mapping[d.param])
    const why = gone
      ? `no channel for ${markerOf(gone.param)}`
      : g.parent !== null && out.has(g.parent)
        ? `its parent ${preset.gates.find((q) => q.id === g.parent)?.name ?? ''} was left out`
        : g.shape.kind === 'boolean' && g.shape.operands.some((o) => out.has(o))
          ? 'it combines a gate that was left out'
          : null
    if (why) out.set(g.id, why)
  }
  const kept = topoOrder(preset.gates).filter((g) => !out.has(g.id))
  const ids = new Map(kept.map((g) => [g.id, opts.makeId()]))
  const names = new Map(preset.gates.map((g) => [g.id, g.name]))
  const quads = new Map<string, string>()
  const siblings = new Set(
    Object.values(group.gates)
      .filter((g) => g.parent === opts.parent)
      .map((g) => g.name.toLowerCase()),
  )
  const uniqueTop = (name: string) => {
    if (!siblings.has(name.toLowerCase())) return name
    let i = 2
    while (siblings.has(`${name} (${i})`.toLowerCase())) i++
    return `${name} (${i})`
  }

  const engineGates = toEngineGates(gatesForSample(doc, sample.id))
  const target = (param: string) => mapping[param] as string
  const targetDim = (d: Dim): Dim => ({
    param: target(d.param),
    transform: transformFor(doc, sample.id, target(d.param)),
  })
  type Result = { d: Decision; est?: FactorEstimate } | { skip: string }
  const results = new Map<string, Result>()
  const refs = refPopulations(topoOrder(preset.gates))

  const estimate = async (param: string, pop: string | null, popName: string): Promise<Result> => {
    const c = channel.get(param)
    if (
      !c?.ref ||
      !Number.isFinite(c.ref.c) ||
      !Array.isArray(c.ref.bins) ||
      c.ref.bins.length !== REF_BINS
    )
      return { skip: 'the preset has no saved data for this channel' }
    if (!engine || !engineId) return { skip: `${sample.name} is not loaded` }
    const d: Dim = { param: target(param), transform: LINEAR }
    const res = await engine.points({
      sample: engineId,
      x: d,
      y: d,
      gates: engineGates,
      population: pop,
      max_points: 20_000,
      seed: 7,
    })
    const raw = xs(res.data).filter(Number.isFinite)
    if (raw.length < 200)
      return {
        skip: `${popName} has ${raw.length} event${raw.length === 1 ? '' : 's'} here (fewer than 200)`,
      }
    const est = estimateFactor(raw, c.ref)
    return { d: decide(est), est }
  }
  const factorOf = (param: string): number => {
    const r = results.get(param)
    return r && 'd' in r ? r.d.factor : 1
  }

  const gates: GateDoc[] = []
  for (const g of kept) {
    const id = ids.get(g.id) as string
    const parent = g.parent === null ? opts.parent : (ids.get(g.parent) ?? opts.parent)
    if (opts.adjust)
      for (const d of g.dims)
        if (!results.has(d.param) && refs.get(d.param) === g.parent) {
          const popName =
            g.parent === null
              ? opts.parent
                ? (group.gates[opts.parent]?.name ?? 'The population')
                : 'All events'
              : (names.get(g.parent) ?? 'The population')
          results.set(
            d.param,
            await estimate(d.param, parent, popName).catch((e) => ({
              skip: `could not be checked (${e instanceof Error ? e.message : String(e)})`,
            })),
          )
        }
    let shape: Shape = g.shape
    if (shape.kind === 'boolean') {
      shape = { ...shape, operands: shape.operands.map((o) => ids.get(o) ?? o) }
    } else if (engine) {
      for (const [axis, d] of g.dims.entries()) {
        if (axis > 1) break
        const to = targetDim(d).transform
        const k = factorOf(d.param)
        if (k !== 1 || !sameTransform(d.transform, to))
          shape = await reexpressShape(engine, shape, axis as 0 | 1, d.transform, to, k)
      }
    }
    let quadId: string | undefined
    if (g.quadId) {
      quadId = quads.get(g.quadId) ?? opts.makeId()
      quads.set(g.quadId, quadId)
    }
    const gate: GateDoc = {
      id,
      name: g.parent === null ? uniqueTop(g.name) : g.name,
      parent,
      dims: g.dims.map(targetDim),
      shape,
      ...(g.color ? { color: g.color } : {}),
      ...(quadId ? { quadId } : {}),
    }
    if (g.parent === null) siblings.add(gate.name.toLowerCase())
    gates.push(gate)
    engineGates.push(...toEngineGates([gate]))
  }

  const views: Record<string, PlotView> = {}
  const mapView = (v: PresetView): PlotView | null => {
    if (!mapping[v.x.param] || (v.y && !mapping[v.y.param])) return null
    return {
      x: targetDim(v.x),
      y: v.y ? targetDim(v.y) : null,
      kind: v.kind,
      xRange: null,
      yRange: null,
    }
  }
  for (const [key, v] of Object.entries(preset.views)) {
    if (key === ROOT_KEY) {
      const at = popKey(opts.parent)
      const mv = mapView(v)
      if (mv && !group.views[at]) views[at] = mv
    } else {
      const id = ids.get(key)
      const mv = id ? mapView(v) : null
      if (id && mv) views[id] = mv
    }
  }

  const channels: ChannelReport[] = preset.channels.flatMap((c): ChannelReport[] => {
    const t = mapping[c.param]
    if (!t) return [{ marker: c.marker, target: '', factor: 1, quality: null, status: 'left-out' }]
    if (!kept.some((g) => g.dims.some((d) => d.param === c.param))) return []
    const comp = compWarning(doc, sample, c, t) ?? undefined
    const base = { marker: c.marker, target: t, ...(comp ? { comp } : {}) }
    const r = results.get(c.param)
    if (!opts.adjust)
      return [
        {
          ...base,
          factor: 1,
          quality: null,
          status: 'not-checked',
          note: 'moving gates is switched off',
        },
      ]
    if (!r)
      return [
        {
          ...base,
          factor: 1,
          quality: null,
          status: 'not-checked',
          note: 'the population it is checked in was left out',
        },
      ]
    if ('skip' in r)
      return [{ ...base, factor: 1, quality: null, status: 'not-checked', note: r.skip }]
    return [
      {
        ...base,
        factor: r.d.factor,
        quality: r.est?.quality ?? null,
        status: r.d.status,
        ...(r.d.why ? { note: r.d.why } : {}),
      },
    ]
  })
  return {
    gates,
    views,
    channels,
    dropped: preset.gates
      .filter((g) => out.has(g.id))
      .map((g) => ({ name: g.name, why: out.get(g.id) as string })),
    samples: [],
  }
}

// ---------- files ----------

export const presetFileName = (p: GatingPreset): string =>
  `${p.name.replace(/[\\/:*?"<>|]+/g, '_') || 'gating'}.flowstate-gating.json`

/** Read a preset file; throws an Error with a message for the user when it is not one. */
export function parsePreset(text: string, makeId: () => string): GatingPreset {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('This file is not a FlowState gating preset (it is not JSON).')
  }
  const r = raw as Partial<GatingPreset> | null
  if (!r || r.format !== PRESET_FORMAT)
    throw new Error('This file is not a FlowState gating preset.')
  if (typeof r.version !== 'number' || r.version > 1)
    throw new Error('This preset was made by a newer FlowState; update FlowState to use it.')
  const bad = (why: string) => new Error(`This gating preset is damaged: ${why}.`)
  if (typeof r.name !== 'string' || !r.name.trim()) throw bad('it has no name')
  if (!Array.isArray(r.channels) || !Array.isArray(r.gates))
    throw bad('channels or gates are missing')
  const allChannels: PresetChannel[] = r.channels.map((c, i) => {
    if (!c || typeof c.param !== 'string' || !c.param.trim())
      throw bad(`channel ${i + 1} has no name`)
    if (typeof c.marker !== 'string' || !c.marker.trim())
      throw bad(`channel '${c.param}' has no marker name`)
    if (!TransformSpec.safeParse(c.transform).success)
      throw bad(`channel '${c.param}' has an invalid scale`)
    const ref =
      c.ref &&
      Number.isFinite(c.ref.c) &&
      c.ref.c > 0 &&
      Array.isArray(c.ref.bins) &&
      c.ref.bins.length === REF_BINS &&
      c.ref.bins.every(Number.isFinite)
        ? { c: c.ref.c, bins: c.ref.bins }
        : undefined
    const comp =
      c.comp && typeof c.comp.on === 'boolean'
        ? { on: c.comp.on, name: typeof c.comp.name === 'string' ? c.comp.name : null }
        : undefined
    return {
      param: c.param,
      stain: typeof c.stain === 'string' ? c.stain : null,
      kind: ['scatter', 'fluor', 'time', 'mass', 'other'].includes(c.kind) ? c.kind : 'fluor',
      marker: c.marker.trim(),
      transform: c.transform,
      ...(ref ? { ref } : {}),
      ...(comp ? { comp } : {}),
    }
  })
  const known = new Set(allChannels.map((c) => c.param))
  const gids = new Set<string>()
  const gates: PresetGate[] = r.gates.map((g, i) => {
    if (!g || typeof g.name !== 'string' || !g.name.trim()) throw bad(`gate ${i + 1} has no name`)
    const at = `gate '${g.name}'`
    if (typeof g.id !== 'string' || !g.id) throw bad(`${at} has no id`)
    if (gids.has(g.id)) throw bad(`${at} has the same id as another gate`)
    if (!(g.parent === null || typeof g.parent === 'string'))
      throw bad(`${at} has an invalid parent`)
    if (!Array.isArray(g.dims)) throw bad(`${at} has no channels`)
    for (const d of g.dims) {
      if (!d || !known.has(d.param))
        throw bad(`${at} uses the channel '${d?.param}', which is not listed`)
      if (!TransformSpec.safeParse(d.transform).success)
        throw bad(`${at} has an invalid scale on '${d.param}'`)
    }
    if (!Shape.safeParse(g.shape).success) throw bad(`${at} has an invalid shape`)
    gids.add(g.id)
    return {
      id: g.id,
      name: g.name,
      parent: g.parent,
      dims: g.dims,
      shape: g.shape,
      ...(typeof g.color === 'string' ? { color: g.color } : {}),
      ...(typeof g.quadId === 'string' ? { quadId: g.quadId } : {}),
    }
  })
  for (const g of gates) {
    if (g.parent !== null && !gids.has(g.parent))
      throw bad(`gate '${g.name}' refers to a missing parent`)
    if (g.shape.kind === 'boolean' && !g.shape.operands.every((o) => gids.has(o)))
      throw bad(`gate '${g.name}' combines a gate that is missing`)
  }
  // Channels no gate uses are ignored; the rest need distinct markers.
  const usedParams = new Set(gates.flatMap((g) => g.dims.map((d) => d.param)))
  const channels = allChannels.filter((c) => usedParams.has(c.param))
  const seen = new Map<string, string>()
  for (const c of channels) {
    const k = c.marker.toLowerCase()
    const other = seen.get(k)
    if (other) throw bad(`channels '${other}' and '${c.param}' have the same marker '${c.marker}'`)
    seen.set(k, c.param)
  }
  if (gates.length === 0) throw new Error('This gating preset has no gates.')
  const views: Record<string, PresetView> = {}
  for (const [k, v] of Object.entries(r.views ?? {})) {
    const ok = (d: Dim | null) =>
      d && usedParams.has(d.param) && TransformSpec.safeParse(d.transform).success
    if (
      v &&
      ok(v.x) &&
      (v.y === null || ok(v.y)) &&
      ['density', 'contour', 'dot', 'histogram'].includes(v.kind)
    )
      views[k] = { x: v.x, y: v.y, kind: v.kind }
  }
  return {
    format: PRESET_FORMAT,
    version: 1,
    id: makeId(),
    name: r.name.trim(),
    created: typeof r.created === 'string' ? r.created : new Date().toISOString(),
    channels,
    gates: topoOrder(gates),
    views,
  }
}
