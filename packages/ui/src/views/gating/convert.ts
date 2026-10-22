import type { Engine } from '@flowstate/engine'
import { toPolygon } from '@flowstate/plot-engine'
import type { Dim, Shape, TransformSpec } from '@flowstate/schemas'
import { axisValues, FAR, isFar, withAxisValues } from './lib'

/** Scale values a transform clamps very low / very high raw values to (log: its floor maps to 0). */
async function clampsOf(engine: Engine, t: TransformSpec): Promise<[number | null, number | null]> {
  try {
    const [a, b, c, d] = await engine.convert(t, [-1e12, -1e15, 1e12, 1e15], false)
    const same = (u: number | undefined, v: number | undefined) =>
      u !== undefined && v !== undefined && Number.isFinite(u) && u === v ? u : null
    return [same(a, b), same(c, d)]
  } catch {
    return [null, null]
  }
}

/**
 * Bounds that sit at or beyond where the scale clamps (log's floor and top) mean "everything below"
 * / "everything above", so they become open: a negative value is clamped to the floor, and another
 * scale has no such floor.
 */
function openClamped(shape: Shape, axis: 0 | 1, lo: number | null, hi: number | null): Shape {
  if (lo === null && hi === null) return shape
  const eps = 1e-9
  const side = (v: number): -1 | 0 | 1 =>
    lo !== null && v <= lo + eps ? -1 : hi !== null && v >= hi - eps ? 1 : 0
  const open = (b: number | null): number | null => (b === null || side(b) !== 0 ? null : b)
  switch (shape.kind) {
    case 'rect':
      return axis === 0
        ? { ...shape, x: [open(shape.x[0]), open(shape.x[1])] }
        : { ...shape, y: [open(shape.y[0]), open(shape.y[1])] }
    case 'range':
      return axis === 0 ? { ...shape, x: [open(shape.x[0]), open(shape.x[1])] } : shape
    case 'polygon':
      return {
        ...shape,
        points: shape.points.map((p) => {
          const sd = side(p[axis])
          if (sd === 0) return p
          return axis === 0 ? [sd * FAR, p[1]] : [p[0], sd * FAR]
        }),
      }
    default:
      return shape
  }
}

/**
 * Re-express one axis of a shape from one transform to another through raw values, so the gate keeps
 * selecting (approximately, for polygon edges) the same events. Ellipses become polygons because an
 * ellipse is not closed under a non-affine change of scale. `factor` scales the raw values on the way
 * (a gate moved to data acquired at a different voltage or brightness). Bounds at the scale's clamp
 * (log floor / top) become open, so no events are lost on a scale without that clamp.
 */
export async function reexpressShape(
  engine: Engine,
  shape: Shape,
  axis: 0 | 1,
  from: TransformSpec,
  to: TransformSpec,
  factor = 1,
): Promise<Shape> {
  const poly = shape.kind === 'ellipse' ? (toPolygon(shape) ?? shape) : shape
  const [lo, hi] = await clampsOf(engine, from)
  const base = openClamped(poly, axis, lo, hi)
  const values = axisValues(base, axis)
  if (values.length === 0) return base
  // Polygon vertices beyond the axis (±FAR) stay beyond it on any scale.
  const near = values.filter((v) => !isFar(v))
  const raw = await engine.convert(from, near, true)
  const conv = await engine.convert(to, factor === 1 ? raw : raw.map((v) => v * factor), false)
  if (conv.some((v) => !Number.isFinite(v))) {
    throw new Error('Some gate coordinates cannot be expressed on the new scale')
  }
  let i = 0
  const next = values.map((v) => (isFar(v) ? Math.sign(v) * FAR : (conv[i++] as number)))
  return withAxisValues(base, axis, next)
}

export const axisIndexOf = (dims: Dim[], param: string, from: TransformSpec): 0 | 1 | null => {
  const i = dims.findIndex(
    (d) => d.param === param && JSON.stringify(d.transform) === JSON.stringify(from),
  )
  return i === 0 ? 0 : i === 1 ? 1 : null
}
