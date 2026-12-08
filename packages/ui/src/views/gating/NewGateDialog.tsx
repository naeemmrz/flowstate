import type { Engine } from '@flowstate/engine'
import { ellipseFromDrag, rangeFromDrag, rectFromDrag } from '@flowstate/plot-engine'
import type { Dim, Shape } from '@flowstate/schemas'
import { useRef, useState } from 'react'
import { Modal } from '../../design-system/components'
import { parseNumber } from './lib'

type Kind = 'rect' | 'ellipse' | 'range' | 'polygon'

/** Vertex pairs typed one per line ("x, y", tab or space separated); null when one is unreadable. */
export function parseVertices(text: string): [number, number][] | null {
  const out: [number, number][] = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const parts = line.trim().split(/\s*[,;\t]\s*|\s+/)
    if (parts.length !== 2) return null
    const a = parseNumber(parts[0] ?? '')
    const b = parseNumber(parts[1] ?? '')
    if (a === null || b === null || !Number.isFinite(a) || !Number.isFinite(b)) return null
    out.push([a, b])
  }
  return out
}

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
  const [verts, setVerts] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const needY = kind !== 'range' && kind !== 'polygon'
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
  const conv = async (d: Dim, vals: number[]) =>
    engine ? await engine.convert(d.transform, vals, false) : vals
  const createPolygon = async () => {
    if (!y) return
    const pts = parseVertices(verts)
    if (!pts) return setErr('Type one vertex per line as two numbers, e.g. 50000, 20000.')
    if (pts.length < 3) return setErr('A polygon needs at least 3 vertices.')
    const sx = await conv(
      x,
      pts.map((p) => p[0]),
    )
    const sy = await conv(
      y,
      pts.map((p) => p[1]),
    )
    if (![...sx, ...sy].every(Number.isFinite))
      return setErr('A value cannot be shown on this axis scale.')
    onCreate({ kind: 'polygon', points: pts.map((_, i) => [sx[i] ?? 0, sy[i] ?? 0]) })
  }
  const create = async () => {
    if (kind === 'polygon') return createPolygon()
    const n = (s: string) => parseNumber(s) ?? Number.NaN
    const raw = [n(v.x0), n(v.x1), n(v.y0), n(v.y1)]
    if (!raw.slice(0, needY ? 4 : 2).every(Number.isFinite))
      return setErr('Enter a number in every field.')
    if (raw[0] === raw[1] || (needY && raw[2] === raw[3]))
      return setErr('Minimum and maximum must differ.')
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
            {y && <option value="polygon">Polygon</option>}
            <option value="range">Range</option>
          </select>
        </label>
        <p className="fs-hint">Values are in data units (before the axis transform).</p>
        {kind === 'polygon' && y ? (
          <label className="fs-g-field fs-newgate-verts">
            <span>
              Vertices, one per line: {x.param}, {y.param}
            </span>
            <textarea
              rows={6}
              value={verts}
              placeholder={'50000, 20000\n150000, 20000\n150000, 120000\n50000, 120000'}
              data-testid="newgate-vertices"
              onChange={(e) => setVerts(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
            />
          </label>
        ) : (
          <>
            {field('x0', `${x.param} min`)}
            {field('x1', `${x.param} max`)}
          </>
        )}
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
