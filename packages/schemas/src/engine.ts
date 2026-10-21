/** Types for the engine RPC contract (docs/engineering/engine-api.md). Gate geometry lives in scale space. */
import { z } from 'zod'

export const TransformSpec = z.discriminatedUnion('type', [
  z.object({ type: z.literal('linear') }),
  z.object({ type: z.literal('log'), decades: z.number(), top: z.number() }),
  z.object({
    type: z.literal('logicle'),
    t: z.number(),
    w: z.number(),
    m: z.number(),
    a: z.number(),
  }),
  z.object({
    type: z.literal('biex'),
    max_range: z.number(),
    positive: z.number(),
    negative: z.number(),
    width: z.number(),
    length: z.number().optional(),
  }),
  z.object({ type: z.literal('asinh'), cofactor: z.number() }),
])
export type TransformSpec = z.infer<typeof TransformSpec>

export const Dim = z.object({ param: z.string(), transform: TransformSpec })
export type Dim = z.infer<typeof Dim>

const Bound = z.number().nullable()
export const Shape = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('rect'), x: z.tuple([Bound, Bound]), y: z.tuple([Bound, Bound]) }),
  z.object({ kind: z.literal('range'), x: z.tuple([Bound, Bound]) }),
  z.object({ kind: z.literal('polygon'), points: z.array(z.tuple([z.number(), z.number()])) }),
  z.object({
    kind: z.literal('ellipse'),
    cx: z.number(),
    cy: z.number(),
    a: z.number(),
    b: z.number(),
    angle: z.number(),
  }),
  z.object({
    kind: z.literal('boolean'),
    op: z.enum(['and', 'or', 'not']),
    operands: z.array(z.string()),
    /** Per-operand complement for 'and'/'or': `negate[i]` uses NOT operands[i]. */
    negate: z.array(z.boolean()).optional(),
  }),
])
export type Shape = z.infer<typeof Shape>

export const Gate = z.object({
  id: z.string(),
  name: z.string(),
  parent: z.string().nullable(),
  dims: z.array(Dim),
  shape: Shape,
})
export type Gate = z.infer<typeof Gate>

export const CompSpec = z.object({ detectors: z.array(z.string()), values: z.array(z.number()) })
export type CompSpec = z.infer<typeof CompSpec>

export const ParamInfo = z.object({
  index: z.number(),
  name: z.string(),
  stain: z.string().nullable(),
  range: z.number(),
  kind: z.enum(['scatter', 'fluor', 'time', 'mass', 'other']),
  min: z.number(),
  max: z.number(),
  p01: z.number(),
  p99: z.number(),
  log_decoded: z.boolean(),
})
export type ParamInfo = z.infer<typeof ParamInfo>

export const SampleInfo = z.object({
  id: z.string(),
  name: z.string(),
  n_events: z.number(),
  params: z.array(ParamInfo),
  keywords: z.record(z.string(), z.string()),
  spillover: CompSpec.nullable(),
  version: z.string(),
  /** Reader notes (NaN/Inf channels, renamed duplicates, keyword disagreements). */
  warnings: z.array(z.string()).optional(),
})
export type SampleInfo = z.infer<typeof SampleInfo>

export const STAT_NAMES = [
  'count',
  'mean',
  'median',
  'geomean',
  'sd',
  'cv',
  'rcv',
  'min',
  'max',
  'mode',
  'p5',
  'p10',
  'p25',
  'p75',
  'p90',
  'p95',
  'p99',
] as const
export type StatName = (typeof STAT_NAMES)[number]

export interface Tick {
  value: number
  label: string
  major: boolean
}
export interface AxisInfo {
  default_range: [number, number]
  ticks: Tick[]
}
export interface Hist2D {
  nx: number
  ny: number
  max: number
  count: number
  data: Float32Array
}
export interface Hist1D {
  bins: number
  max: number
  count: number
  data: Float32Array
}
export interface PointsResult {
  n: number
  total: number
  data: Float32Array
}
export interface StatsResult {
  results: Record<string, { count: number; params: Record<string, Record<string, number | null>> }>
}
