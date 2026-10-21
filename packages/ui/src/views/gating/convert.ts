import type { Engine } from '@flowstate/engine'
import { toPolygon } from '@flowstate/plot-engine'
import type { Dim, Shape, TransformSpec } from '@flowstate/schemas'
import { axisValues, FAR, isFar, withAxisValues } from './lib'

/**
 * Re-express one axis of a shape from one transform to another through raw values, so the gate keeps
 * selecting (approximately, for polygon edges) the same events. Ellipses become polygons because an
 * ellipse is not closed under a non-affine change of scale. `factor` scales the raw values on the way
 * (a gate moved to data acquired at a different voltage or brightness).
 */
export async function reexpressShape(
  engine: Engine,
  shape: Shape,
  axis: 0 | 1,
  from: TransformSpec,
  to: TransformSpec,
  factor = 1,
): Promise<Shape> {
  const base = shape.kind === 'ellipse' ? (toPolygon(shape) ?? shape) : shape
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
