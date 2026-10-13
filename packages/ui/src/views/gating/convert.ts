import type { Engine } from '@flowstate/engine'
import { toPolygon } from '@flowstate/plot-engine'
import type { Dim, Shape, TransformSpec } from '@flowstate/schemas'
import { axisValues, withAxisValues } from './lib'

/**
 * Re-express one axis of a shape from one transform to another through raw values, so the gate keeps
 * selecting (approximately, for polygon edges) the same events. Ellipses become polygons because an
 * ellipse is not closed under a non-affine change of scale.
 */
export async function reexpressShape(
  engine: Engine,
  shape: Shape,
  axis: 0 | 1,
  from: TransformSpec,
  to: TransformSpec,
): Promise<Shape> {
  const base = shape.kind === 'ellipse' ? (toPolygon(shape) ?? shape) : shape
  const values = axisValues(base, axis)
  if (values.length === 0) return base
  const raw = await engine.convert(from, values, true)
  const next = await engine.convert(to, raw, false)
  if (next.some((v) => !Number.isFinite(v))) {
    throw new Error('Some gate coordinates cannot be expressed on the new scale')
  }
  return withAxisValues(base, axis, next)
}

export const axisIndexOf = (dims: Dim[], param: string, from: TransformSpec): 0 | 1 | null => {
  const i = dims.findIndex(
    (d) => d.param === param && JSON.stringify(d.transform) === JSON.stringify(from),
  )
  return i === 0 ? 0 : i === 1 ? 1 : null
}
