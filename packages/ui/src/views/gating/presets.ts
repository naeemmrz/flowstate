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
   * Smoothed histogram (on `transform`'s scale, `lo`..`hi`) of the population this channel is first
   * gated in, used to match brightness on new data. Absent when the sample was not loaded.
   */
  ref?: { lo: number; hi: number; bins: number[] }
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
  /** Adds the preset, replacing one with the same name. */
  save: (p: GatingPreset) => void
  remove: (id: string) => void
}

export const usePresets = create<PresetStore>()(
  persist(
    (set) => ({
      presets: [],
      save: (p) =>
        set((s) => ({
          presets: [...s.presets.filter((q) => q.id !== p.id && !sameName(q.name, p.name)), p].sort(
            (a, b) => a.name.localeCompare(b.name),
          ),
        })),
      remove: (id) => set((s) => ({ presets: s.presets.filter((p) => p.id !== id) })),
    }),
    {
      name: 'flowstate.gatingPresets',
      storage: safeStorage,
      version: 1,
      partialize: ({ presets }) => ({ presets }),
    },
  ),
)

export const sameName = (a: string, b: string): boolean =>
  a.trim().toLowerCase() === b.trim().toLowerCase()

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

/** Channels the gates are drawn on, in first-use order. */
export function presetChannelsOf(gates: GateDoc[], sample: SampleDoc | undefined): PresetChannel[] {
  const out: PresetChannel[] = []
  for (const g of gates)
    for (const d of g.dims) {
      if (out.some((c) => c.param === d.param)) continue
      const p = sample?.params.find((q) => q.name === d.param)
      out.push({
        param: d.param,
        stain: p?.stain ?? null,
        kind: p?.kind ?? 'fluor',
        marker: (p?.stain?.trim() || d.param).trim(),
        transform: d.transform,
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

const BINS = 128

/** Gaussian smoothing over histogram bins (σ = 1.5 bins). */
function smooth(h: number[]): number[] {
  const k = [-4, -3, -2, -1, 0, 1, 2, 3, 4].map((i) => Math.exp(-(i * i) / (2 * 1.5 * 1.5)))
  const sum = k.reduce((a, b) => a + b, 0)
  return h.map((_, i) => {
    let v = 0
    for (let j = -4; j <= 4; j++) v += (h[i + j] ?? 0) * (k[j + 4] as number)
    return v / sum
  })
}

/** Reference histogram of scale values: the central 99% plus a quarter of its span either side. */
export function referenceHist(values: number[]): PresetChannel['ref'] | undefined {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (v.length < 200) return undefined
  const q = (f: number) => v[Math.min(v.length - 1, Math.floor(f * v.length))] as number
  const a = q(0.005)
  const b = q(0.995)
  const span = b - a || Math.abs(a) || 1
  const lo = a - span * 0.25
  const hi = b + span * 0.25
  const h = new Array<number>(BINS).fill(0)
  for (const x of v) {
    const i = Math.floor(((x - lo) / (hi - lo)) * BINS)
    if (i >= 0 && i < BINS) h[i] = (h[i] as number) + 1 / v.length
  }
  return { lo, hi, bins: smooth(h).map((x) => Math.round(x * 1e6) / 1e6) }
}

/** Every x value of an interleaved x,y point buffer. */
const xs = (data: Float32Array): number[] => {
  const out: number[] = []
  for (let i = 0; i < data.length; i += 2) out.push(data[i] as number)
  return out
}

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
  makeId: () => string
}): Promise<GatingPreset> {
  const { engine, engineId, doc, sample, group } = opts
  const { gates } = presetGates(group, sample, opts.top)
  const channels = presetChannelsOf(gates, sample).map((c) => ({
    ...c,
    marker: opts.markers[c.param]?.trim() || c.marker,
  }))
  const pgates: PresetGate[] = gates.map((g) => ({
    id: g.id,
    name: g.name,
    parent: g.id === opts.top ? null : g.parent,
    dims: g.dims,
    shape: g.shape,
    ...(g.color ? { color: g.color } : {}),
    ...(g.quadId ? { quadId: g.quadId } : {}),
  }))
  if (engine && engineId) {
    const engineGates = toEngineGates(gatesForSample(doc, sample.id))
    const topParent = opts.top ? (group.gates[opts.top]?.parent ?? null) : null
    const refs = refPopulations(pgates)
    for (const c of channels) {
      const pop = refs.get(c.param)
      const dim = pgates.flatMap((g) => g.dims).find((d) => d.param === c.param)
      if (pop === undefined || !dim) continue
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
        const ref = referenceHist(xs(res.data))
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

/**
 * Histogram, on the reference bins, of `rawSorted / k` taken through the transform: the transform is
 * monotonic, so bin i holds the raw values in `k·[edges[i], edges[i+1])`.
 */
function histAt(rawSorted: number[], rawEdges: number[], k: number): number[] {
  const lower = (x: number) => {
    let a = 0
    let b = rawSorted.length
    while (a < b) {
      const mid = (a + b) >> 1
      if ((rawSorted[mid] as number) < x) a = mid + 1
      else b = mid
    }
    return a
  }
  const n = rawSorted.length
  const at = rawEdges.map((e) => lower(e * k))
  const h: number[] = []
  for (let i = 0; i + 1 < at.length; i++) h.push(((at[i + 1] as number) - (at[i] as number)) / n)
  return smooth(h)
}

function correlation(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length)
  let ma = 0
  let mb = 0
  for (let i = 0; i < n; i++) {
    ma += a[i] as number
    mb += b[i] as number
  }
  ma /= n
  mb /= n
  let sab = 0
  let saa = 0
  let sbb = 0
  for (let i = 0; i < n; i++) {
    const x = (a[i] as number) - ma
    const y = (b[i] as number) - mb
    sab += x * y
    saa += x * x
    sbb += y * y
  }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0
}

export interface FactorEstimate {
  /** Raw values here ≈ factor × raw values in the saved experiment. */
  factor: number
  /** Similarity of the shapes at that factor (correlation, -1..1). */
  quality: number
}

/** Factors between ×1/4 and ×4; a slight preference for no change when two fit equally well. */
const LN_MAX = Math.log(4)
const STEPS = 240

/**
 * The multiplicative factor (voltage / brightness) that best lines up this population's values with
 * the reference: `rawEdges` are the reference bin edges taken back to raw values.
 */
export function bestFactor(raw: number[], rawEdges: number[], refBins: number[]): FactorEstimate {
  const sorted = raw.filter(Number.isFinite).sort((a, b) => a - b)
  let best = { factor: 1, quality: -1, score: Number.NEGATIVE_INFINITY }
  for (let i = 0; i <= STEPS; i++) {
    const t = -LN_MAX + (2 * LN_MAX * i) / STEPS
    const q = correlation(histAt(sorted, rawEdges, Math.exp(t)), refBins)
    const score = q - 0.003 * Math.abs(t)
    if (score > best.score) best = { factor: Math.exp(t), quality: q, score }
  }
  return { factor: best.factor, quality: best.quality }
}

// ---------- applying ----------

export interface ChannelReport {
  marker: string
  target: string
  factor: number
  /** Null when there was nothing to compare (no reference or too few events). */
  quality: number | null
  status: 'moved' | 'unchanged' | 'no-match' | 'not-checked'
}

export interface AppliedPreset {
  gates: GateDoc[]
  views: Record<string, PlotView>
  channels: ChannelReport[]
  /** Gate names left out because one of their markers was left out. */
  dropped: string[]
}

/** Below this similarity the shapes do not line up well enough to trust a factor. */
export const MIN_QUALITY = 0.7
/** Factors closer to 1 than this are treated as no change (3%). */
const NEGLIGIBLE = Math.log(1.03)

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
  const out = new Set<string>()
  for (const g of topoOrder(preset.gates)) {
    const off =
      g.dims.some((d) => !mapping[d.param]) ||
      (g.parent !== null && out.has(g.parent)) ||
      (g.shape.kind === 'boolean' && g.shape.operands.some((o) => out.has(o)))
    if (off) out.add(g.id)
  }
  const kept = topoOrder(preset.gates).filter((g) => !out.has(g.id))
  const ids = new Map(kept.map((g) => [g.id, opts.makeId()]))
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
  const factors = new Map<string, FactorEstimate | null>()
  const refs = refPopulations(topoOrder(preset.gates))

  const estimate = async (param: string, pop: string | null): Promise<FactorEstimate | null> => {
    const c = channel.get(param)
    if (!c?.ref || !engine || !engineId) return null
    const d = targetDim({ param, transform: c.transform })
    const res = await engine.points({
      sample: engineId,
      x: d,
      y: d,
      gates: engineGates,
      population: pop,
      max_points: 20_000,
      seed: 7,
    })
    const values = xs(res.data).filter(Number.isFinite)
    if (values.length < 200) return null
    const raw = await engine.convert(d.transform, values, true)
    const { lo, hi, bins } = c.ref
    const edges = Array.from(
      { length: bins.length + 1 },
      (_, i) => lo + ((hi - lo) * i) / bins.length,
    )
    const rawEdges = await engine.convert(c.transform, edges, true)
    if (!rawEdges.every(Number.isFinite)) return null
    for (let i = 1; i < rawEdges.length; i++)
      if ((rawEdges[i] as number) < (rawEdges[i - 1] as number)) return null
    return bestFactor(raw, rawEdges, bins)
  }
  const factorOf = (param: string): number => {
    const f = factors.get(param)
    return f && f.quality >= MIN_QUALITY && Math.abs(Math.log(f.factor)) >= NEGLIGIBLE
      ? f.factor
      : 1
  }

  const gates: GateDoc[] = []
  for (const g of kept) {
    const id = ids.get(g.id) as string
    const parent = g.parent === null ? opts.parent : (ids.get(g.parent) ?? opts.parent)
    if (opts.adjust)
      for (const d of g.dims)
        if (!factors.has(d.param) && refs.get(d.param) === g.parent) {
          factors.set(d.param, await estimate(d.param, parent).catch(() => null))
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

  const channels: ChannelReport[] = preset.channels.flatMap((c) => {
    const t = mapping[c.param]
    if (!t || !kept.some((g) => g.dims.some((d) => d.param === c.param))) return []
    const f = factors.get(c.param)
    const k = factorOf(c.param)
    const status: ChannelReport['status'] =
      !opts.adjust || f === undefined || f === null
        ? 'not-checked'
        : f.quality < MIN_QUALITY
          ? 'no-match'
          : k === 1
            ? 'unchanged'
            : 'moved'
    return [{ marker: c.marker, target: t, factor: k, quality: f?.quality ?? null, status }]
  })
  return {
    gates,
    views,
    channels,
    dropped: preset.gates.filter((g) => out.has(g.id)).map((g) => g.name),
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
  const bad = () => new Error('This gating preset is damaged and cannot be used.')
  if (
    typeof r.name !== 'string' ||
    !r.name.trim() ||
    !Array.isArray(r.channels) ||
    !Array.isArray(r.gates)
  )
    throw bad()
  const channels: PresetChannel[] = r.channels.map((c) => {
    if (
      !c ||
      typeof c.param !== 'string' ||
      typeof c.marker !== 'string' ||
      !TransformSpec.safeParse(c.transform).success
    )
      throw bad()
    const ref =
      c.ref &&
      Number.isFinite(c.ref.lo) &&
      Number.isFinite(c.ref.hi) &&
      c.ref.hi > c.ref.lo &&
      Array.isArray(c.ref.bins) &&
      c.ref.bins.length > 8 &&
      c.ref.bins.every(Number.isFinite)
        ? { lo: c.ref.lo, hi: c.ref.hi, bins: c.ref.bins }
        : undefined
    return {
      param: c.param,
      stain: typeof c.stain === 'string' ? c.stain : null,
      kind: ['scatter', 'fluor', 'time', 'mass', 'other'].includes(c.kind) ? c.kind : 'fluor',
      marker: c.marker,
      transform: c.transform,
      ...(ref ? { ref } : {}),
    }
  })
  const known = new Set(channels.map((c) => c.param))
  const gids = new Set<string>()
  const gates: PresetGate[] = r.gates.map((g) => {
    if (
      !g ||
      typeof g.id !== 'string' ||
      typeof g.name !== 'string' ||
      !(g.parent === null || typeof g.parent === 'string') ||
      !Array.isArray(g.dims) ||
      !g.dims.every(
        (d) => d && known.has(d.param) && TransformSpec.safeParse(d.transform).success,
      ) ||
      !Shape.safeParse(g.shape).success
    )
      throw bad()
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
    if (g.parent !== null && !gids.has(g.parent)) throw bad()
    if (g.shape.kind === 'boolean' && !g.shape.operands.every((o) => gids.has(o))) throw bad()
  }
  if (gates.length === 0) throw new Error('This gating preset has no gates.')
  const views: Record<string, PresetView> = {}
  for (const [k, v] of Object.entries(r.views ?? {})) {
    const ok = (d: Dim | null) =>
      d && known.has(d.param) && TransformSpec.safeParse(d.transform).success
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
