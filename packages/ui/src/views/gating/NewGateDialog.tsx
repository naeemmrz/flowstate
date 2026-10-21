import type { Engine } from '@flowstate/engine'
import { ellipseFromDrag, rangeFromDrag, rectFromDrag } from '@flowstate/plot-engine'
import type { Dim, Shape } from '@flowstate/schemas'
import { useRef, useState } from 'react'
import { Modal } from '../../design-system/components'
import { parseNumber } from './lib'

type Kind = 'rect' | 'ellipse' | 'range'

/** "New gate from coordinates…": shape and bounds typed in data units. */
export function NewGateDialog({
  engine,
  x,
  y,
  onCreate,
  onClose,
}: {
  engine: Engine | null
  x: Dim
  /** null on histograms (range gates only). */
  y: Dim | null
  onCreate: (shape: Shape) => void
  onClose: () => void
}) {
  const [kind, setKind] = useState<Kind>(y ? 'rect' : 'range')
  const [v, setV] = useState({ x0: '', x1: '', y0: '', y1: '' })
  const [err, setErr] = useState<string | null>(null)
  const needY = kind !== 'range'
  // Enter pressed again while the values are converted must not create a second gate.
  const busy = useRef(false)

  const submit = async () => {
    if (busy.current) return
    busy.current = true
    try {
      await create()
    } finally {
      busy.current = false
    }
  }
  const create = async () => {
    const n = (s: string) => parseNumber(s) ?? Number.NaN
    const raw = [n(v.x0), n(v.x1), n(v.y0), n(v.y1)]
    if (!raw.slice(0, needY ? 4 : 2).every(Number.isFinite))
      return setErr('Enter a number in every field.')
    if (raw[0] === raw[1] || (needY && raw[2] === raw[3]))
      return setErr('Minimum and maximum must differ.')
    const conv = async (d: Dim, vals: number[]) =>
      engine ? await engine.convert(d.transform, vals, false) : vals
    const sx = await conv(x, raw.slice(0, 2) as number[])
    const sy = needY && y ? await conv(y, raw.slice(2, 4) as number[]) : [0, 0]
    if (![...sx, ...sy].every(Number.isFinite))
      return setErr('A value cannot be shown on this axis scale.')
    const p0: [number, number] = [sx[0] ?? 0, sy[0] ?? 0]
    const p1: [number, number] = [sx[1] ?? 0, sy[1] ?? 0]
    onCreate(
      kind === 'rect'
        ? rectFromDrag(p0, p1)
        : kind === 'ellipse'
          ? ellipseFromDrag(p0, p1)
          : rangeFromDrag(p0, p1),
    )
  }

  const field = (k: keyof typeof v, label: string) => (
    <label className="fs-g-field">
      <span>{label}</span>
      <input
        type="text"
        inputMode="decimal"
        value={v[k]}
        data-testid={`newgate-${k}`}
        onChange={(e) => setV({ ...v, [k]: e.target.value })}
        onKeyDown={(e) => e.stopPropagation()}
      />
    </label>
  )

  return (
    <Modal title="New gate from coordinates" onClose={onClose}>
      <form
        className="fs-newgate"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <label className="fs-g-field">
          <span>Shape</span>
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as Kind)}
            data-testid="newgate-kind"
          >
            {y && <option value="rect">Rectangle</option>}
            {y && <option value="ellipse">Ellipse</option>}
            <option value="range">Range</option>
          </select>
        </label>
        <p className="fs-hint">Values are in data units (before the axis transform).</p>
        {field('x0', `${x.param} min`)}
        {field('x1', `${x.param} max`)}
        {needY && y && field('y0', `${y.param} min`)}
        {needY && y && field('y1', `${y.param} max`)}
        {err && (
          <p className="fs-g-error" role="alert">
            {err}
          </p>
        )}
        <div className="fs-modal-actions">
          <button type="button" className="fsx-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="fsx-btn fsx-btn-primary" data-testid="newgate-create">
            Create gate
          </button>
        </div>
      </form>
    </Modal>
  )
}
