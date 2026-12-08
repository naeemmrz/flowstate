import type { ParamInfo, TransformSpec } from '@flowstate/schemas'

export type TransformType = TransformSpec['type']
export const TRANSFORM_TYPES: { type: TransformType; label: string }[] = [
  { type: 'linear', label: 'Linear' },
  { type: 'log', label: 'Log' },
  { type: 'logicle', label: 'Logicle' },
  { type: 'biex', label: 'Biexponential' },
  { type: 'asinh', label: 'Arcsinh' },
]

export interface FieldDef {
  key: string
  label: string
  step: number
}
export const FIELDS: Record<TransformType, FieldDef[]> = {
  linear: [],
  log: [
    { key: 'decades', label: 'Decades', step: 0.1 },
    { key: 'top', label: 'Top', step: 1000 },
  ],
  logicle: [
    { key: 't', label: 'T', step: 1000 },
    { key: 'w', label: 'W', step: 0.05 },
    { key: 'm', label: 'M', step: 0.1 },
    { key: 'a', label: 'A', step: 0.1 },
  ],
  biex: [
    { key: 'max_range', label: 'Max', step: 1000 },
    { key: 'positive', label: 'Pos', step: 0.1 },
    { key: 'negative', label: 'Neg', step: 0.1 },
    { key: 'width', label: 'Width', step: 1 },
  ],
  asinh: [{ key: 'cofactor', label: 'Cofactor', step: 1 }],
}

export const paramRange = (p: Pick<ParamInfo, 'range'>) => (p.range > 0 ? p.range : 262144)

/** FlowJo's biexponential defaults (4.418540 positive decades, width basis -10, no negative decades): the one source. */
export const BIEX_DEFAULTS = { positive: 4.41854, negative: 0, width: -10 } as const

export function defaultSpecFor(type: TransformType, range: number): TransformSpec {
  switch (type) {
    case 'linear':
      return { type }
    case 'log':
      return { type, decades: 4.5, top: range }
    case 'logicle':
      return { type, t: range, w: 0.5, m: 4.5, a: 0 }
    case 'biex':
      return { type, max_range: range, ...BIEX_DEFAULTS }
    case 'asinh':
      return { type, cofactor: 5 }
  }
}

/** Parks et al. rule for the logicle linearisation width from a negative reference value r. */
export function autoLogicleW(t: number, m: number, r: number): number {
  if (!(r < 0) || !(t > 0)) return 0.5
  const w = (m - Math.log10(t / Math.abs(r))) / 2
  return Math.min(2, Math.max(0.1, Number.isFinite(w) ? w : 0.5))
}

export interface Preset {
  id: string
  label: string
  /** Spec for one parameter, or null to leave it alone. */
  make: (p: ParamInfo) => TransformSpec | null
}

const isColour = (p: ParamInfo) => p.kind === 'fluor' || p.kind === 'mass'

export const PRESETS: Preset[] = [
  {
    id: 'biex',
    label: 'Biexponential (standard)',
    make: (p) => (isColour(p) ? defaultSpecFor('biex', paramRange(p)) : null),
  },
  {
    id: 'logicle',
    label: 'Logicle auto-W',
    make: (p) => {
      if (!isColour(p)) return null
      const t = paramRange(p)
      return { type: 'logicle', t, w: autoLogicleW(t, 4.5, p.p01), m: 4.5, a: 0 }
    },
  },
  {
    id: 'cytof',
    label: 'CyTOF asinh 5',
    make: (p) => (isColour(p) ? { type: 'asinh', cofactor: 5 } : null),
  },
  {
    id: 'log',
    label: 'Log 4.5 decades',
    make: (p) => (isColour(p) ? defaultSpecFor('log', paramRange(p)) : null),
  },
]

/** Same type and all numeric fields finite; used to refuse half-typed values. */
export function specIsValid(spec: TransformSpec): boolean {
  return Object.values(spec).every((v) => typeof v === 'string' || Number.isFinite(v))
}

const BIG = 1e8

/** Why a transform's settings cannot be used, or null when they are fine. */
export function specError(spec: TransformSpec): string | null {
  if (!specIsValid(spec)) return 'Enter a number'
  switch (spec.type) {
    case 'linear':
      return null
    case 'log':
      if (!(spec.decades > 0 && spec.decades <= 10)) return 'Decades must be between 0 and 10'
      if (!(spec.top > 0 && spec.top <= BIG)) return 'Top must be positive and at most 1e8'
      return null
    case 'logicle':
      if (!(spec.t > 0 && spec.t <= BIG)) return 'T must be positive and at most 1e8'
      if (!(spec.m > 0 && spec.m <= 10)) return 'M must be between 0 and 10 decades'
      if (!(spec.w >= 0 && spec.w <= spec.m / 2)) return 'W must be between 0 and M/2'
      if (!(spec.a >= -spec.w && spec.a + 2 * spec.w <= spec.m))
        return 'A must be between −W and M − 2W'
      return null
    case 'biex':
      if (!(spec.max_range > 0 && spec.max_range <= BIG))
        return 'Max must be positive and at most 1e8'
      if (!(spec.positive > 0 && spec.positive <= 10)) return 'Pos must be between 0 and 10 decades'
      if (!(spec.negative >= 0 && spec.negative <= spec.positive))
        return 'Neg must be between 0 and Pos'
      if (!(spec.width < 0 && spec.width >= -1000)) return 'Width must be negative (e.g. −10)'
      return null
    case 'asinh':
      if (!(spec.cofactor > 0 && spec.cofactor <= 1e6)) return 'Cofactor must be positive'
      return null
  }
}

export function setField(spec: TransformSpec, key: string, value: number): TransformSpec {
  return { ...spec, [key]: value } as TransformSpec
}

export const describeSpec = (s: TransformSpec) => s.type

/** A transform setting as its box shows it: up to 6 significant digits, rounded (FlowJo's M
 *  4.418539 reads 4.41854, not a box-cut "4.41853"); whole numbers in full (T 1048576). */
export const fieldText = (v: number): string =>
  Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(6)))
