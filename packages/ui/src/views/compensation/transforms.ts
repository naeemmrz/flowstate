import type { ParamInfo, TransformSpec } from '@flowstate/schemas'

export type TransformType = TransformSpec['type']
export const TRANSFORM_TYPES: { type: TransformType; label: string }[] = [
  { type: 'linear', label: 'Linear' },
  { type: 'log', label: 'Log' },
  { type: 'logicle', label: 'Logicle' },
  { type: 'biex', label: 'Biexponential (FlowJo)' },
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

export function defaultSpecFor(type: TransformType, range: number): TransformSpec {
  switch (type) {
    case 'linear':
      return { type }
    case 'log':
      return { type, decades: 4.5, top: range }
    case 'logicle':
      return { type, t: range, w: 0.5, m: 4.5, a: 0 }
    case 'biex':
      return { type, max_range: range, positive: 4.41854, negative: 0, width: -10 }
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
    label: 'FlowJo default biex',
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

export function setField(spec: TransformSpec, key: string, value: number): TransformSpec {
  return { ...spec, [key]: value } as TransformSpec
}

export const describeSpec = (s: TransformSpec) => s.type
