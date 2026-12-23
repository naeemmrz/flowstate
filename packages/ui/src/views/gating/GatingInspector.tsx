import type { Engine } from '@flowstate/engine'
import { gateColor, OKABE_ITO, quadSplit } from '@flowstate/plot-engine'
import type { Dim, Shape } from '@flowstate/schemas'
import {
  CONTOUR_LIMITS,
  type ColorMapName,
  type ContourOptions,
  descendants,
  type GateDoc,
  gatesForSample,
  populationPath,
  resolveContour,
  type SampleDoc,
  toEngineGates,
  useWorkspace,
} from '@flowstate/state'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { Trash2, Undo2, Users } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { commands } from '../../commands/registry'
import { COLOR_MAP_LABELS, normalizeColorMap } from '../../export/colormaps'
import { useGateCounts, useRuntime } from '../../runtime'
import { selectedGateAtom, selectedPopAtom, selectedSampleAtom, toastAtom } from '../../shell/atoms'
import { useEngine } from '../../shell/EngineProvider'
import { useSettings } from '../../shell/settings'
import {
  DOT_SIZE_RANGE,
  dotSizeAtom,
  editForSampleAtom,
  gateSelAtom,
  maxPointsAtom,
  pointShapeAtom,
  renamingGateAtom,
} from './atoms'
import { ChannelMapActions, SharedGateNote } from './ChannelMap'
import { confirmGateDelete } from './confirmGate'
import {
  ARM_GAP,
  armAngle,
  checkName,
  clampArm,
  closePolygon,
  derivedRange,
  ellipseCrossesAxis,
  type FullExtent,
  firstPasted,
  fmtCount,
  fmtPct,
  fmtSpanValue,
  type GateSide,
  gatesMissingParams,
  isFar,
  lackText,
  NAME_MAX,
  numberChanges,
  numberProblem,
  openAtAxis,
  parseNumber,
  popKey,
  type QuadEnd,
  type QuadGeom,
  quadSetUpdates,
  quadTilted,
  resolveView,
  sidesAtAxis,
  sig4,
  TRANSFORM_LABELS,
  unmapCommand,
  withArm,
} from './lib'
import { SignedName } from './SignedName'
import { MaxPointsInput } from './Toolbar'

/** Human names of gate shapes. */
const SHAPE_NAMES: Record<string, string> = {
  rect: 'Rectangle',
  range: 'Range',
  ellipse: 'Ellipse',
  polygon: 'Polygon',
  quadrant: 'Quadrant',
  boolean: 'Boolean (AND/OR/NOT)',
}

/** Scale-space numbers of a shape per axis, in a fixed order (nulls are open bounds). */
function scaleValues(shape: Shape): { x: (number | null)[]; y: (number | null)[] } {
  switch (shape.kind) {
    case 'rect':
      return { x: [...shape.x], y: [...shape.y] }
    case 'range':
      return { x: [...shape.x], y: [] }
    case 'ellipse':
      return { x: [shape.cx], y: [shape.cy] }
    case 'polygon':
      // Vertices pushed beyond the axis (open stretches) have no data value to show.
      return {
        x: shape.points.map((p) => (isFar(p[0]) ? null : p[0])),
        y: shape.points.map((p) => (isFar(p[1]) ? null : p[1])),
      }
    case 'boolean':
      return { x: [], y: [] }
  }
}

const geomKey = (shape: Shape, dims: Dim[]) => JSON.stringify([shape, dims])

/** The shape's coordinates in data values (inverse of each axis transform). */
function useRawGeometry(
  engine: Engine | null,
  shape: Shape | null,
  dims: Dim[],
): { key: string; x: (number | null)[]; y: (number | null)[] } | null {
  const [state, setState] = useState<{
    key: string
    x: (number | null)[]
    y: (number | null)[]
  } | null>(null)
  const key = shape ? geomKey(shape, dims) : ''
  // biome-ignore lint/correctness/useExhaustiveDependencies: key encodes shape and dims
  useEffect(() => {
    if (!engine || !shape) return
    let live = true
    const v = scaleValues(shape)
    const conv = async (vals: (number | null)[], d: Dim | undefined) => {
      const nums = vals.filter((x): x is number => x !== null)
      if (!d || nums.length === 0) return vals
      const out = await engine.convert(d.transform, nums, true)
      let i = 0
      return vals.map((x) => (x === null ? null : (out[i++] ?? null)))
    }
    void Promise.all([conv(v.x, dims[0]), conv(v.y, dims[1])])
      .then(([x, y]) => live && setState({ key, x, y }))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [engine, key])
  return state
}

const shown = (v: number | null | undefined) => (v === null || v === undefined ? '' : sig4(v))
/** A value for display, in the style of the other end of its span (min beside max). */
const grouped = (v: number | null | undefined, other?: number | null) => fmtSpanValue(v, other)

type Span = [number, number]

/**
 * How close to an end of the axis (share of its span) a value counts as on it. The extent comes
 * back through the inverse transform, a little off the exact limit, and a side snapped to the top
 * sits one float step above it: 1e-4 of the span absorbs both and is far below a visible pixel.
 */
const AXIS_TOL = 1e-4

/** The end of `range` (data values) that `v` sits on (a hair above it at the top), else null. */
function axisEnd(v: number, range: Span): number | null {
  const [lo, hi] = range[0] <= range[1] ? range : [range[1], range[0]]
  const tiny = (hi - lo) * AXIS_TOL
  if (Math.abs(v - hi) <= tiny) return hi
  if (Math.abs(v - lo) <= tiny) return lo
  return null
}

/** Note for a value accepted beyond the parameter's extent (`range`, data values), else null. */
function beyondAxis(v: number, range: Span): string | null {
  const [lo, hi] = range[0] <= range[1] ? range : [range[1], range[0]]
  // a side at the top of the scale sits a hair above it (axisTop): that is on the axis
  const tiny = (hi - lo) * AXIS_TOL
  if (v >= lo - tiny && v <= hi + tiny) return null
  return `Beyond the axis (${fmtSpanValue(lo, hi, 6)} to ${fmtSpanValue(hi, lo, 6)}): drawn on its edge`
}

const BOUNDARY_NOTE =
  'Min is included, max is excluded (Gating-ML 2.0); polygons and ellipses include their outline.'
const PASTE_NOTE = 'Used the first value of the pasted text'

/**
 * Number field showing 4 significant digits (with thousands separators while not being edited).
 * Focus shows the plain number, all selected, so typing replaces it. Typed values are read with
 * or without separators and checked against the parameter's range: Enter commits, Escape reverts.
 */
function Num({
  label,
  value,
  onCommit,
  range,
  other,
  compact,
}: {
  label: string
  value: number | null | undefined
  onCommit: (v: number | null) => void
  /** The parameter's full extent in data values (typed values outside it are refused). */
  range?: Span | null | undefined
  /** The opposite bound (data value) of a min / max field: min must stay below max. */
  other?: number | null | undefined
  /** Grid cell of a table (vertex editor): no visible label, `label` is the accessible name. */
  compact?: boolean
}) {
  /** A value at the end of the scale reads as that end in full (262,144), not 4 digits (262,100). */
  const end = value != null && range ? axisEnd(value, range) : null
  const plainOf = (v: number | null | undefined) =>
    v === value && end !== null ? String(Number(end.toPrecision(7))) : shown(v)
  const [t, setT] = useState(plainOf(value))
  const text = useRef(t)
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  /** Typed into since focus: an untouched field never commits (focus + blur must not round the gate). */
  const touched = useRef(false)
  const errId = useId()
  const setToast = useSetAtom(toastAtom)
  const bound = / (max|min)$/.test(label)
  // Accepted but off the scale (the typed margin): said, so it is not mistaken for kept silently.
  const beyond =
    !error && !editing && value != null && range && !label.startsWith('Centre ')
      ? beyondAxis(value, range)
      : null
  const plainNow = plainOf(value)
  useEffect(() => {
    if (!editing) setT(plainNow)
  }, [plainNow, editing])
  const edit = (v: string) => {
    text.current = v
    setT(v)
  }
  /** Commit the typed text; false (with the reason shown) when it is not a usable value. */
  const commit = (): boolean => {
    const cur = text.current
    if (!touched.current) {
      setError(null)
      return true
    }
    const n = parseNumber(cur)
    const isMin = / min$/.test(label)
    const crossed =
      n === null || !Number.isFinite(n) || other === null || other === undefined || !bound
        ? null
        : isMin && n >= other
          ? `Must be below the maximum (${grouped(other)})`
          : !isMin && n <= other
            ? `Must be above the minimum (${grouped(other)})`
            : null
    const problem = numberProblem(cur, range, bound) ?? crossed
    if (problem) {
      setError(`${problem}; kept ${value === null ? 'no limit' : grouped(value)}`)
      return false
    }
    setError(null)
    // Compared with the stored value, not the 4-digit text: retyping what is displayed still snaps it.
    if (numberChanges(true, n, value)) onCommit(n)
    return true
  }
  return (
    <label className={compact ? 'fs-g-field fs-g-cell' : 'fs-g-field'}>
      {compact ? null : <span>{label}</span>}
      <input
        type="text"
        inputMode="decimal"
        className="fs-num"
        value={editing ? t : end !== null ? fmtSpanValue(end, other, 6) : grouped(value, other)}
        aria-label={compact ? label : undefined}
        aria-invalid={error ? true : undefined}
        data-beyond={beyond ? true : undefined}
        data-tip={compact && beyond ? beyond : undefined}
        aria-describedby={error ? errId : note ? `${errId}n` : beyond ? `${errId}b` : undefined}
        placeholder={
          value === null
            ? / max$/.test(label)
              ? '+∞ (no maximum)'
              : / min$/.test(label)
                ? '−∞ (no minimum)'
                : 'beyond the axis'
            : value === undefined
              ? '…'
              : ''
        }
        onFocus={(e) => {
          // The plain number goes in before React re-renders, so the selection survives.
          const plain = plainOf(value)
          e.currentTarget.value = plain
          edit(plain)
          touched.current = false
          setNote(null)
          setEditing(true)
          e.currentTarget.select()
        }}
        onDoubleClick={(e) => e.currentTarget.select()}
        onChange={(e) => {
          touched.current = true
          setNote(null)
          setEditing(true)
          edit(e.target.value)
        }}
        onPaste={(e) => {
          // A pasted spreadsheet row or column: the first cell only, never the cells glued together.
          const { text: first, multi } = firstPasted(e.clipboardData.getData('text'))
          if (!multi) return
          e.preventDefault()
          touched.current = true
          setEditing(true)
          edit(first)
          e.currentTarget.value = first
          setNote(PASTE_NOTE)
          setToast({ id: Date.now(), text: PASTE_NOTE })
        }}
        onBlur={() => {
          // Leaving with an unusable value keeps the old one (the reason stays shown).
          commit()
          touched.current = false
          edit(plainOf(value))
          setEditing(false)
          setNote(null)
        }}
        onKeyDown={(e) => {
          // Chords (Ctrl+S, Ctrl+Z, Ctrl+K...) belong to the app, even while the field shows an error.
          if (e.ctrlKey || e.metaKey) return
          e.stopPropagation()
          if (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete')
            touched.current = true
          if (e.key === 'Enter') {
            e.preventDefault()
            if (commit()) {
              touched.current = false
              edit(plainOf(value))
              e.currentTarget.blur()
            } else e.currentTarget.select()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            touched.current = false
            setError(null)
            setNote(null)
            edit(plainOf(value))
            e.currentTarget.value = plainOf(value)
            e.currentTarget.blur()
          }
        }}
      />
      {error && (
        <span className="fs-g-fielderr" id={errId} role="alert">
          {error}
        </span>
      )}
      {!error && note && (
        <span className="fs-g-fieldnote" id={`${errId}n`} role="status">
          {note}
        </span>
      )}
      {!error && !note && beyond && (
        // in a vertex cell the box itself shows it (dashed, tooltip); the words go to screen readers
        <span
          className={compact ? 'fs-g-srnote' : 'fs-g-fieldnote'}
          id={`${errId}b`}
          data-testid="field-beyond-axis"
        >
          {beyond}
        </span>
      )}
    </label>
  )
}

/**
 * The full extent of each gate axis (the axis default range, or a derived parameter's span), in
 * scale units and in data values.
 */
function useExtents(
  engine: Engine | null,
  sample: SampleDoc | undefined,
  dims: Dim[],
): { scale: (Span | null)[]; raw: (Span | null)[] } | null {
  const [state, setState] = useState<{
    key: string
    v: { scale: (Span | null)[]; raw: (Span | null)[] }
  } | null>(null)
  const key = sample ? JSON.stringify([sample.id, dims]) : ''
  const latest = useRef({ sample, dims })
  latest.current = { sample, dims }
  useEffect(() => {
    const { sample: sm, dims: ds } = latest.current
    if (!engine || !sm || key === '') return
    let live = true
    void Promise.all(
      ds.map(async (d): Promise<[Span | null, Span | null]> => {
        const p = sm.params.find((q) => q.name === d.param)
        const scale =
          derivedRange(sm, d) ??
          (await engine.axisInfo(d.transform, p?.range ?? 262144)).default_range
        const raw = await engine.convert(d.transform, scale, true)
        const [a, b] = raw
        const ok = a !== undefined && b !== undefined && Number.isFinite(a) && Number.isFinite(b)
        return [scale, ok ? [a, b] : null]
      }),
    )
      .then(
        (rs) =>
          live && setState({ key, v: { scale: rs.map((r) => r[0]), raw: rs.map((r) => r[1]) } }),
      )
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [engine, key])
  return state && state.key === key ? state.v : null
}

/** Properties of the selected gate: name, colour, geometry, axes, per-sample override, statistics. */
function GateProps() {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const [selSample] = useAtom(selectedSampleAtom)
  const [selGate, setSelGate] = useAtom(selectedGateAtom)
  const [selPop, setSelPop] = useAtom(selectedPopAtom)
  const [editSample, setEditSample] = useAtom(editForSampleAtom)
  const [, setRenaming] = useAtom(renamingGateAtom)
  const gateSelRaw = useAtomValue(gateSelAtom)
  const sampleId = selSample && doc.samples[selSample] ? selSample : (doc.sampleOrder[0] ?? null)
  const sample = sampleId ? doc.samples[sampleId] : undefined
  const group = sample ? doc.groups[sample.groupId] : undefined
  const counts = useGateCounts(sampleId)
  const gate = group && selGate ? group.gates[selGate] : undefined
  const engine = useEngine()
  const setToast = useSetAtom(toastAtom)
  const effShape =
    gate && sample && group ? (group.tailored[sample.id]?.[gate.id] ?? gate.shape) : null
  const rawGeom = useRawGeometry(engine, effShape, gate?.dims ?? [])
  const ext = useExtents(engine, sample, gate?.dims ?? [])
  // Typed edits run one after another, each on the shape as it is by then (none is lost to a stale copy).
  const queue = useRef<Promise<void>>(Promise.resolve())

  if (!sample || !group) return <p className="fs-hint">Import a sample to start gating.</p>
  const picked =
    selGate && gateSelRaw.includes(selGate) ? gateSelRaw.filter((id) => group.gates[id]) : []
  if (picked.length > 1) {
    return (
      <div className="fs-g-insp" data-testid="gate-multi">
        <p className="fs-g-multi-title">{picked.length} gates selected</p>
        <ul className="fs-g-multi-list">
          {picked.slice(0, 12).map((id) => (
            <li key={id}>{group.gates[id]?.name}</li>
          ))}
          {picked.length > 12 && <li className="fs-hint">{picked.length - 12} more</li>}
        </ul>
        <p className="fs-hint">
          Arrow keys move the selected gates on the plot; Delete removes them. Click one gate to
          edit it.
        </p>
        <div className="fs-g-actions">
          <button
            type="button"
            className="fs-g-textbtn fs-g-danger"
            onClick={() => void commands.run('gating.delete')}
          >
            <Trash2 size={12} /> Delete {picked.length} gates
          </button>
        </div>
      </div>
    )
  }
  if (!gate) {
    const n = group.gateOrder.length
    return (
      <div className="fs-g-insp">
        <dl className="fs-props">
          <dt>Sample</dt>
          <dd>{sample.name}</dd>
          <dt>Events</dt>
          <dd className="fs-num">{fmtCount(counts.data?.total ?? sample.nEvents)}</dd>
          <dt>Group</dt>
          <dd>{group.name}</dd>
          <dt>Gates</dt>
          <dd className="fs-num">{n}</dd>
        </dl>
        <p className="fs-hint">Select a gate on the plot or in the tree to edit its properties.</p>
      </div>
    )
  }

  const tailoredShape = group.tailored[sample.id]?.[gate.id]
  const shape: Shape = tailoredShape ?? gate.shape
  const raw = rawGeom && rawGeom.key === geomKey(shape, gate.dims) ? rawGeom : null
  /** Data value typed for one axis -> scale value stored in the shape (null bounds stay open). */
  const toScale = async (axis: 0 | 1, v: number | null): Promise<number | null> => {
    const d = gate.dims[axis]
    if (v === null || !d || !engine) return v
    const [s0] = await engine.convert(d.transform, [v], false)
    if (s0 === undefined || !Number.isFinite(s0)) {
      setToast({ id: Date.now(), text: `${sig4(v)} cannot be shown on the ${d.param} scale` })
      return null
    }
    return s0
  }
  const parentCount = gate.parent ? counts.data?.counts[gate.parent] : counts.data?.total
  const count = counts.data?.counts[gate.id]

  const run = (f: () => Promise<void>): Promise<void> => {
    queue.current = queue.current.then(f, f)
    return queue.current
  }
  /** The gate's shape right now (the render's copy may predate an edit still being applied). */
  const liveShape = (): Shape => {
    const g = useWorkspace.getState().doc.groups[group.id]
    return g?.tailored[sample.id]?.[gate.id] ?? g?.gates[gate.id]?.shape ?? shape
  }
  const setShape = (next: Shape) => {
    if (editSample || tailoredShape) {
      dispatch({
        type: 'tailorGate',
        groupId: group.id,
        sampleId: sample.id,
        gateId: gate.id,
        shape: next,
      })
    } else {
      dispatch({ type: 'updateGate', groupId: group.id, gateId: gate.id, patch: { shape: next } })
    }
  }
  const patch = (p: { name?: string; color?: string }) =>
    dispatch({ type: 'updateGate', groupId: group.id, gateId: gate.id, patch: p })
  const xName = gate.dims[0]?.param ?? 'X'
  const yName = gate.dims[1]?.param ?? 'Y'
  const lacking = gatesMissingParams(gatesForSample(doc, sample.id), sample).get(gate.id)

  const quadOn = shape.kind === 'rect' && !!gate.quadId && quadSplit(shape) !== null
  /** Move the shared centre of a quadrant: all four gates change in one undo step. */
  const setQuadCentre = (axis: 0 | 1, sc: number) => {
    const key = `quadc-${gate.quadId}-${Date.now()}`
    const tailorOn = !!editSample || !!tailoredShape
    for (const g of Object.values(group.gates)) {
      if (g.quadId !== gate.quadId) continue
      const cur = (tailorOn ? group.tailored[sample.id]?.[g.id] : undefined) ?? g.shape
      if (cur.kind !== 'rect') continue
      const mv = (b: [number | null, number | null]): [number | null, number | null] => [
        b[0] === null ? null : sc,
        b[1] === null ? null : sc,
      ]
      const next: Shape = {
        ...cur,
        ...(axis === 0 ? { x: mv(cur.x) } : { y: mv(cur.y) }),
      }
      dispatch(
        tailorOn
          ? {
              type: 'tailorGate',
              groupId: group.id,
              sampleId: sample.id,
              gateId: g.id,
              shape: next,
            }
          : { type: 'updateGate', groupId: group.id, gateId: g.id, patch: { shape: next } },
        key,
      )
    }
  }
  const fields = () => {
    switch (shape.kind) {
      case 'rect':
        if (quadOn) {
          const qs = quadSplit(shape)
          const side = shape.x[0] === null ? 1 : 0
          const vside = shape.y[0] === null ? 1 : 0
          return (
            <>
              <Num
                label={`Quadrant centre ${xName}`}
                range={ext?.raw[0]}
                value={raw?.x[side]}
                onCommit={async (v) => {
                  const c = await toScale(0, v)
                  if (c !== null && qs) setQuadCentre(0, c)
                }}
              />
              <Num
                label={`Quadrant centre ${yName}`}
                range={ext?.raw[1]}
                value={raw?.y[vside]}
                onCommit={async (v) => {
                  const c = await toScale(1, v)
                  if (c !== null && qs) setQuadCentre(1, c)
                }}
              />
            </>
          )
        }
        return (
          <>
            <Num
              label={`${xName} min`}
              other={raw?.x[1]}
              range={ext?.raw[0]}
              value={raw?.x[0]}
              onCommit={(v) =>
                run(async () => {
                  const c = await toScale(0, v)
                  const cur = liveShape() as typeof shape
                  setShape({ ...cur, x: [c, cur.x[1]] } as typeof shape)
                })
              }
            />
            <Num
              label={`${xName} max`}
              other={raw?.x[0]}
              range={ext?.raw[0]}
              value={raw?.x[1]}
              onCommit={(v) =>
                run(async () => {
                  const c = await toScale(0, v)
                  const cur = liveShape() as typeof shape
                  setShape({ ...cur, x: [cur.x[0], c] } as typeof shape)
                })
              }
            />
            <Num
              label={`${yName} min`}
              other={raw?.y[1]}
              range={ext?.raw[1]}
              value={raw?.y[0]}
              onCommit={(v) =>
                run(async () => {
                  const c = await toScale(1, v)
                  const cur = liveShape() as typeof shape
                  setShape({ ...cur, y: [c, cur.y[1]] } as typeof shape)
                })
              }
            />
            <Num
              label={`${yName} max`}
              other={raw?.y[0]}
              range={ext?.raw[1]}
              value={raw?.y[1]}
              onCommit={(v) =>
                run(async () => {
                  const c = await toScale(1, v)
                  const cur = liveShape() as typeof shape
                  setShape({ ...cur, y: [cur.y[0], c] } as typeof shape)
                })
              }
            />
          </>
        )
      case 'range':
        return (
          <>
            <Num
              label={`${xName} min`}
              other={raw?.x[1]}
              range={ext?.raw[0]}
              value={raw?.x[0]}
              onCommit={(v) =>
                run(async () => {
                  const c = await toScale(0, v)
                  const cur = liveShape() as typeof shape
                  setShape({ ...cur, x: [c, cur.x[1]] } as typeof shape)
                })
              }
            />
            <Num
              label={`${xName} max`}
              other={raw?.x[0]}
              range={ext?.raw[0]}
              value={raw?.x[1]}
              onCommit={(v) =>
                run(async () => {
                  const c = await toScale(0, v)
                  const cur = liveShape() as typeof shape
                  setShape({ ...cur, x: [cur.x[0], c] } as typeof shape)
                })
              }
            />
          </>
        )
      case 'ellipse':
        return (
          <>
            <Num
              label={`Centre ${xName}`}
              range={ext?.raw[0]}
              value={raw?.x[0]}
              onCommit={(v) =>
                run(async () => {
                  const c = await toScale(0, v)
                  if (c !== null) setShape({ ...(liveShape() as typeof shape), cx: c })
                })
              }
            />
            <Num
              label={`Centre ${yName}`}
              range={ext?.raw[1]}
              value={raw?.y[0]}
              onCommit={(v) =>
                run(async () => {
                  const c = await toScale(1, v)
                  if (c !== null) setShape({ ...(liveShape() as typeof shape), cy: c })
                })
              }
            />
            <Num
              label="Radius A (scale)"
              value={shape.a}
              onCommit={(v) => v !== null && v > 0 && setShape({ ...shape, a: v })}
            />
            <Num
              label="Radius B (scale)"
              value={shape.b}
              onCommit={(v) => v !== null && v > 0 && setShape({ ...shape, b: v })}
            />
            <Num
              label="Angle (°)"
              value={Math.round(((shape.angle * 180) / Math.PI) * 100) / 100}
              onCommit={(v) => v !== null && setShape({ ...shape, angle: (v * Math.PI) / 180 })}
            />
          </>
        )
      case 'polygon':
        return (
          <details className="fs-g-verts">
            <summary>{shape.points.length} vertices</summary>
            <div className="fs-g-vertgrid">
              <span aria-hidden="true" />
              <span className="fs-g-vhead" title={xName}>
                {xName}
              </span>
              <span className="fs-g-vhead" title={yName}>
                {yName}
              </span>
              {shape.points.map((_, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: vertices are positional
                <div className="fs-g-vert" key={i}>
                  <span className="fs-g-vidx">{i + 1}</span>
                  <Num
                    compact
                    label={`Vertex ${i + 1} X`}
                    range={ext?.raw[0]}
                    value={raw?.x[i]}
                    onCommit={(v) =>
                      run(async () => {
                        const c = await toScale(0, v)
                        const cur = liveShape()
                        if (c !== null && cur.kind === 'polygon')
                          setShape({
                            kind: 'polygon',
                            points: cur.points.map((q, j) => (j === i ? [c, q[1]] : q)),
                          })
                      })
                    }
                  />
                  <Num
                    compact
                    label={`Vertex ${i + 1} Y`}
                    range={ext?.raw[1]}
                    value={raw?.y[i]}
                    onCommit={(v) =>
                      run(async () => {
                        const c = await toScale(1, v)
                        const cur = liveShape()
                        if (c !== null && cur.kind === 'polygon')
                          setShape({
                            kind: 'polygon',
                            points: cur.points.map((q, j) => (j === i ? [q[0], c] : q)),
                          })
                      })
                    }
                  />
                </div>
              ))}
            </div>
          </details>
        )
      case 'boolean':
        return (
          // population paths have no break opportunity: wrap anywhere rather than run off the panel
          <p className="fs-hint" data-testid="bool-expr" style={{ overflowWrap: 'anywhere' }}>
            {shape.operands
              .map((o, i) => {
                const n = group.gates[o] ? populationPath(group.gates, o) : 'missing'
                return shape.op === 'not' || shape.negate?.[i] ? `NOT ${n}` : n
              })
              .join(shape.op === 'or' ? ' OR ' : ' AND ')}
          </p>
        )
    }
  }

  return (
    <div className="fs-g-insp">
      {/* the box takes the row's width, so a long name shows whole (it scrolls past 64 chars) */}
      <label className="fs-g-field fs-g-field-wide">
        <span>Name</span>
        <input
          defaultValue={gate.name}
          key={gate.id + gate.name}
          title={gate.name}
          maxLength={NAME_MAX}
          onBlur={(e) => {
            if (e.currentTarget.value === gate.name) return
            const r = checkName(group.gates, gate.id, e.currentTarget.value)
            if (r.message) setToast({ id: Date.now(), text: r.message })
            if (r.name === null) e.currentTarget.value = gate.name
            else if (r.name !== gate.name) patch({ name: r.name })
          }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
        />
      </label>
      <div className="fs-g-field fs-g-field-wide">
        <span>Colour</span>
        <fieldset className="fs-g-swatches" aria-label="Gate colour">
          {OKABE_ITO.map((c, i) => (
            <button
              type="button"
              key={c}
              aria-pressed={(gate.color ?? gateColor(i)) === c}
              aria-label={`Colour ${i + 1}`}
              className="fs-g-swatch"
              style={{ background: c }}
              onClick={() => patch({ color: c })}
            />
          ))}
        </fieldset>
      </div>
      <dl className="fs-props fs-g-statsdl">
        <dt>Path</dt>
        <dd title={populationPath(group.gates, gate.id)}>
          <SignedName name={populationPath(group.gates, gate.id)} />
        </dd>
        <dt>Events</dt>
        <dd className="fs-num">{fmtCount(count)}</dd>
        <dt>% parent</dt>
        <dd className="fs-num">{fmtPct(count, parentCount)}</dd>
        <dt>% total</dt>
        <dd className="fs-num">{fmtPct(count, counts.data?.total)}</dd>
        <dt>Shape</dt>
        <dd>{quadOn ? SHAPE_NAMES.quadrant : (SHAPE_NAMES[shape.kind] ?? shape.kind)}</dd>
        {gate.dims.map((d, i) => (
          <div key={i === 0 ? 'x' : 'y'} className="fs-g-dimrow">
            <dt>{i === 0 ? 'X axis' : 'Y axis'}</dt>
            <dd>
              {d.param} <span className="fs-g-dim">{TRANSFORM_LABELS[d.transform.type]}</span>
            </dd>
          </div>
        ))}
      </dl>
      <div className="fs-panel-subheader">Geometry</div>
      <p className="fs-g-hint">In data values (the parameters' own units).</p>
      <div className="fs-g-fields">{fields()}</div>
      {shape.kind !== 'boolean' && (
        <p className="fs-g-hint" data-testid="boundary-note">
          {BOUNDARY_NOTE}
        </p>
      )}
      {quadOn && (
        <p className="fs-g-hint" data-testid="quad-note">
          The centre is shared by all four quadrant gates; changing it moves them together.
        </p>
      )}
      {gate.quadId && (quadOn || gate.quadTilt) && !editSample && (
        <QuadTilt
          gate={gate}
          members={group.gateOrder
            .map((id) => group.gates[id])
            .filter((g): g is GateDoc => !!g && g.quadId === gate.quadId)}
          groupId={group.id}
          units={{
            x: ext?.scale[0] ? Math.abs(ext.scale[0][1] - ext.scale[0][0]) : 0,
            y: ext?.scale[1] ? Math.abs(ext.scale[1][1] - ext.scale[1][0]) : 0,
          }}
          dispatch={dispatch}
        />
      )}
      {shape.kind === 'polygon' && shape.points.some((p) => isFar(p[0]) || isFar(p[1])) && (
        <p className="fs-g-hint" data-testid="poly-open-note">
          Drawn to the axis limit: the dashed stretches run on beyond the axis, so events off the
          scale there are inside the gate.{' '}
          {ext?.scale[0] && (
            <button
              type="button"
              className="fs-g-linkbtn"
              onClick={() =>
                setShape({
                  kind: 'polygon',
                  points: closePolygon(shape.points, {
                    x: ext.scale[0] as [number, number],
                    y: ext.scale[1] ?? null,
                  }),
                })
              }
            >
              Close at the axis
            </button>
          )}
        </p>
      )}
      {ext?.scale[0] && (
        <AxisLimitNote
          shape={shape}
          full={{ x: ext.scale[0], y: ext.scale[1] ?? null }}
          sampleId={sample.id}
          gateId={gate.id}
          count={count}
          onOpen={setShape}
        />
      )}
      {ext?.scale[0] && ellipseCrossesAxis(shape, { x: ext.scale[0], y: ext.scale[1] ?? null }) && (
        <p className="fs-g-hint fs-g-warnhint" data-testid="ellipse-axis-note">
          Part of this ellipse lies beyond the axis limit: events off the scale there are not
          included. Draw a rectangle or polygon to the axis to include them.
        </p>
      )}
      {lacking && (
        <p className="fs-g-hint fs-g-warnhint" data-testid="gate-lacks-param">
          {lackText(lacking)} so this gate counts 0 events on {sample.name}.
          <ChannelMapActions sampleId={sample.id} names={lacking} />
        </p>
      )}
      <SharedGateNote sampleId={sample.id} params={gate.dims.map((d) => d.param)} />
      <label className="fs-g-check">
        <input
          type="checkbox"
          checked={editSample}
          onChange={(e) => setEditSample(e.target.checked)}
        />
        <span>Edit for this sample only</span>
      </label>
      {tailoredShape && (
        <div className="fs-g-tailorbox">
          <span>
            <span className="fs-g-tailored" /> Tailored for {sample.name}
          </span>
          <button
            type="button"
            className="fs-g-textbtn"
            title="Every sample in the group uses this sample’s version of the gate"
            onClick={() => {
              const key = `promote-${gate.id}-${Date.now()}`
              dispatch(
                { type: 'updateGate', groupId: group.id, gateId: gate.id, patch: { shape } },
                key,
              )
              dispatch(
                {
                  type: 'tailorGate',
                  groupId: group.id,
                  sampleId: sample.id,
                  gateId: gate.id,
                  shape: null,
                },
                key,
              )
              setToast({
                id: Date.now(),
                text: `Every sample in ${group.name} now uses this version of ${gate.name}`,
              })
            }}
          >
            <Users size={12} /> Apply this version to group
          </button>
          <button
            type="button"
            className="fs-g-textbtn"
            onClick={() =>
              dispatch({
                type: 'tailorGate',
                groupId: group.id,
                sampleId: sample.id,
                gateId: gate.id,
                shape: null,
              })
            }
          >
            <Undo2 size={12} /> Revert to group
          </button>
        </div>
      )}
      <div className="fs-g-actions">
        <button type="button" className="fs-g-textbtn" onClick={() => setRenaming(gate.id)}>
          Rename on plot
        </button>
        <button
          type="button"
          className="fs-g-textbtn fs-g-danger"
          onClick={async () => {
            if (!(await confirmGateDelete(group.gates, gate.id))) return
            const gone = new Set([gate.id, ...descendants(group.gates, gate.id)])
            dispatch({ type: 'removeGate', groupId: group.id, gateId: gate.id })
            const n = gone.size - 1
            setToast({
              id: Date.now(),
              text: `Deleted ${gate.name}${n > 0 ? ` and ${n} child gate${n === 1 ? '' : 's'}` : ''} · Ctrl+Z to undo`,
            })
            setSelGate(null)
            if (selPop && gone.has(selPop)) setSelPop(gate.parent)
          }}
        >
          <Trash2 size={12} /> Delete
        </button>
      </div>
    </div>
  )
}

/** Appearance of the points in dot and density plots: shape and size. */
function PlotStyle() {
  const [shape, setShape] = useAtom(pointShapeAtom)
  const [size, setSize] = useAtom(dotSizeAtom)
  const [maxPoints, setMaxPoints] = useAtom(maxPointsAtom)
  const setToast = useSetAtom(toastAtom)
  const cmap = useSettings((st) => st.colorMap)
  const setCmap = useSettings((st) => st.set)
  return (
    <section className="fs-g-insp" aria-label="Plot style">
      <h3 className="fs-g-insp-h">Plot style</h3>
      <div className="fs-g-field fs-g-field-wide">
        <span>Point shape</span>
        <fieldset
          className="fs-g-seg"
          aria-label="Point shape"
          title="Shape of points in dot and density plots"
        >
          {(['circle', 'square'] as const).map((k) => (
            <button
              key={k}
              type="button"
              className="fs-g-toolbtn"
              aria-pressed={shape === k}
              title={k === 'circle' ? 'Round points' : 'Square points'}
              onClick={() => setShape(k)}
            >
              {k === 'circle' ? 'Circle' : 'Square'}
            </button>
          ))}
        </fieldset>
      </div>
      <label className="fs-g-field fs-g-field-wide">
        <span>Point size</span>
        <span className="fs-g-slider">
          <input
            type="range"
            aria-label="Point size"
            title="Size of points in dot and density plots"
            min={DOT_SIZE_RANGE.min}
            max={DOT_SIZE_RANGE.max}
            step={DOT_SIZE_RANGE.step}
            value={size}
            onChange={(e) => setSize(Number(e.target.value))}
          />
          <span className="fs-num">{size.toFixed(1)}</span>
        </span>
      </label>
      <label className="fs-g-field fs-g-field-wide">
        <span>Density colours</span>
        <select
          className="fsx-select"
          aria-label="Density colours"
          title="Colour scale of density plots, here and as the default in Settings"
          value={cmap === 'auto' ? 'auto' : normalizeColorMap(cmap)}
          onChange={(e) => setCmap({ colorMap: e.target.value as 'auto' | ColorMapName })}
        >
          <option value="auto">Automatic (theme)</option>
          {Object.entries(COLOR_MAP_LABELS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {/* biome-ignore lint/a11y/noLabelWithoutControl: MaxPointsInput renders the input */}
      <label className="fs-g-field">
        <span>Events per plot</span>
        <MaxPointsInput
          value={maxPoints}
          onChange={setMaxPoints}
          onMessage={(text) => setToast({ id: Date.now(), text })}
        />
      </label>
      <p className="fs-g-hint">
        Most events drawn in a dot or density plot. Densities and statistics always use every event.
      </p>
    </section>
  )
}

/** Options of contour plots: levels, smoothing, outlier dots, line width, colour, fill. */
function ContourStyle() {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const selPop = useAtomValue(selectedPopAtom)
  const selSample = useAtomValue(selectedSampleAtom)
  const sample = doc.samples[selSample ?? ''] ?? doc.samples[doc.sampleOrder[0] ?? '']
  const group = sample ? doc.groups[sample.groupId] : undefined
  if (!sample || !group) return null
  const view = resolveView(doc, sample, group, selPop)
  // only the active plot, and only when it is a contour plot
  if (view.kind !== 'contour' || !view.y) return null
  const o = resolveContour(view.contour)
  const set = (p: ContourOptions) =>
    dispatch(
      unmapCommand(sample, {
        type: 'setView',
        groupId: group.id,
        popKey: popKey(selPop),
        view: { ...view, contour: { ...view.contour, ...p } },
      }),
      `contour-${group.id}-${popKey(selPop)}`,
    )
  const slider = (
    label: string,
    title: string,
    key: 'contourLevels' | 'contourSmooth' | 'contourWidth',
    [min, max]: readonly [number, number],
    step: number,
    digits: number,
  ) => (
    <label className="fs-g-field fs-g-field-wide">
      <span>{label}</span>
      <span className="fs-g-slider">
        <input
          type="range"
          aria-label={label}
          title={title}
          min={min}
          max={max}
          step={step}
          value={o[key]}
          onChange={(e) => set({ [key]: Number(e.target.value) })}
        />
        <span className="fs-num">{o[key].toFixed(digits)}</span>
      </span>
    </label>
  )
  return (
    <section className="fs-g-insp" aria-label="Contour plots" data-testid="contour-options">
      <h3 className="fs-g-insp-h">Contour plots</h3>
      {slider('Levels', 'Number of contour levels', 'contourLevels', CONTOUR_LIMITS.levels, 1, 0)}
      {slider(
        'Smoothing',
        'Blur in density bins (0 = none)',
        'contourSmooth',
        CONTOUR_LIMITS.smooth,
        0.5,
        1,
      )}
      {slider('Line width', 'Contour line width', 'contourWidth', CONTOUR_LIMITS.width, 0.1, 1)}
      <label className="fs-g-field fs-g-field-wide">
        <span>Line colour</span>
        <select
          aria-label="Contour colour"
          value={o.contourColorBy}
          onChange={(e) => set({ contourColorBy: e.target.value as 'single' | 'level' })}
        >
          <option value="single">Single colour</option>
          <option value="level">By level</option>
        </select>
      </label>
      <label className="fs-g-field fs-g-field-wide">
        <span>Outliers as dots</span>
        <input
          type="checkbox"
          aria-label="Contour outliers"
          data-testid="contour-outliers"
          checked={o.contourOutliers}
          onChange={(e) => set({ contourOutliers: e.target.checked })}
        />
      </label>
      <label className="fs-g-field fs-g-field-wide">
        <span>Filled contours</span>
        <input
          type="checkbox"
          aria-label="Contour fill"
          data-testid="contour-fill"
          checked={o.contourFill}
          onChange={(e) => set({ contourFill: e.target.checked })}
        />
      </label>
    </section>
  )
}

export function GatingInspector() {
  return (
    <>
      <GateProps />
      <PlotStyle />
      <ContourStyle />
    </>
  )
}

const SIDE_WORDS: Record<GateSide, string> = {
  w: 'left',
  e: 'right',
  s: 'bottom',
  n: 'top',
}

/**
 * A closed gate that ends at the axis limit: events off the scale there (piled on the axis) are not
 * in it. The note says how many there are; one click runs those stretches on beyond the axis, the
 * FlowJo way.
 */
function AxisLimitNote({
  shape,
  full,
  sampleId,
  gateId,
  count,
  onOpen,
}: {
  shape: Shape
  full: FullExtent
  sampleId: string
  gateId: string
  count: number | undefined
  onOpen: (s: Shape) => void
}) {
  const sides = sidesAtAxis(shape, full)
  const opened = sides.length > 0 ? openAtAxis(shape, full) : null
  const engine = useRuntime((s) => s.engine)
  const eid = useRuntime((s) => s.engineIds[sampleId])
  const doc = useWorkspace((s) => s.doc)
  const setToast = useSetAtom(toastAtom)
  const [more, setMore] = useState<number | null>(null)
  const key = opened ? JSON.stringify(opened) : ''
  // biome-ignore lint/correctness/useExhaustiveDependencies: key stands for the opened shape
  useEffect(() => {
    setMore(null)
    if (!opened || !engine || !eid || count === undefined) return
    let live = true
    const gates = toEngineGates(gatesForSample(doc, sampleId)).map((g) =>
      g.id === gateId ? { ...g, shape: opened } : g,
    )
    const t = setTimeout(() => {
      void engine
        .evaluate(eid, gates)
        .then((r) => {
          if (live) setMore(Math.max(0, (r.counts[gateId] ?? count) - count))
        })
        .catch(() => undefined)
    }, 120)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [key, engine, eid, count, gateId, sampleId, doc.groups])
  if (!opened) return null
  const words = sides.map((s) => SIDE_WORDS[s])
  const where =
    words.length > 2 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words.join(' and ')
  const n = more
  // Nothing beyond the axis in this sample: the gate is shared by the group, whose other samples
  // may have some, so the choice stays, worded so it does not read as a contradiction.
  return (
    <p className="fs-g-hint" data-testid="gate-at-axis-note">
      Ends at the axis limit ({where}){n === 0 ? '; ' : ': '}
      {n === null
        ? 'events beyond the axis there are not in the gate.'
        : n === 0
          ? 'this sample has no events beyond it.'
          : `${fmtCount(n)} event${n === 1 ? ' lies' : 's lie'} beyond the axis here and ${n === 1 ? 'is' : 'are'} not in the gate.`}{' '}
      <button
        type="button"
        className="fs-g-linkbtn"
        data-testid="gate-open-at-axis"
        onClick={() => {
          onOpen(opened)
          setToast({
            id: Date.now(),
            text:
              n && n > 0
                ? `Gate now includes the ${fmtCount(n)} event${n === 1 ? '' : 's'} beyond the axis`
                : 'Gate now runs on beyond the axis',
          })
        }}
      >
        Include events beyond the axis
      </button>
    </p>
  )
}

/**
 * One tilt angle (degrees). Typing applies the angle as it goes, but the box keeps what is typed
 * (a box rebuilt on each change lost focus after the first digit, and the next digits reached the
 * global shortcuts); it takes the stored angle back when it is not being edited.
 */
function TiltField({
  label,
  value,
  testId,
  onSet,
  onHeld,
}: {
  label: string
  value: number
  testId: string
  onSet: (n: number) => void
  onHeld: (note: string | null) => void
}) {
  // a dragged angle is any fraction: one decimal is plenty to read
  const shownAngle = String(Math.round(value * 10) / 10)
  const [draft, setDraft] = useState(shownAngle)
  const editing = useRef(false)
  useEffect(() => {
    if (!editing.current) setDraft(shownAngle)
  }, [shownAngle])
  return (
    <label className="fs-g-field">
      <span>{label}</span>
      <input
        type="text"
        inputMode="decimal"
        value={draft}
        data-testid={testId}
        onFocus={() => {
          editing.current = true
        }}
        onBlur={() => {
          editing.current = false
          setDraft(shownAngle)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
          // arrow keys step by a degree, as the number box did
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            const n = Math.max(
              -75,
              Math.min(75, (Number(draft) || 0) + (e.key === 'ArrowUp' ? 1 : -1)),
            )
            setDraft(String(n))
            onHeld(null)
            onSet(n)
          }
        }}
        onChange={(e) => {
          const text = e.target.value
          setDraft(text)
          const n = Number(text.replace(/^\u2212/, '-'))
          // "", "-" and "1." are on the way to a number: wait for it
          if (text.trim() === '' || !Number.isFinite(n) || /[-.]$/.test(text.trim())) return
          // beyond the limit it holds at the limit, and the box and a note say so
          const c = Math.max(-75, Math.min(75, n))
          if (c !== n) setDraft(String(c))
          onHeld(c !== n ? `${n}° is beyond the limit: held at ${c}°` : null)
          onSet(c)
        }}
      />
    </label>
  )
}

/**
 * Tilt the two lines of a quadrant set (the four gates change together, in one undo step). Angles
 * are in the plot's scale units, so they read as drawn on the plot. 0 and 0 is a straight
 * quadrant again.
 */
function QuadTilt({
  gate,
  members,
  groupId,
  units,
  dispatch,
}: {
  gate: GateDoc
  members: GateDoc[]
  groupId: string
  units: { x: number; y: number }
  dispatch: ReturnType<typeof useWorkspace.getState>['dispatch']
}) {
  const straight = gate.shape.kind === 'rect' ? quadSplit(gate.shape) : null
  const cx = gate.quadTilt?.cx ?? straight?.x
  const cy = gate.quadTilt?.cy ?? straight?.y
  const t = gate.quadTilt
  // the angles read on the plot: each axis' full width counts as one unit
  const ux = t?.ux ?? (units.x > 0 ? units.x : 1)
  const uy = t?.uy ?? (units.y > 0 ? units.y : 1)
  const id = useId()
  /** A typed angle beyond the limit was held at it: said under the fields. */
  const [held, setHeld] = useState<string | null>(null)
  if (cx === undefined || cy === undefined) return null
  const geom: QuadGeom = {
    x: cx,
    y: cy,
    h: t?.h ?? 0,
    v: t?.v ?? 0,
    hl: t?.hl ?? t?.h ?? 0,
    vb: t?.vb ?? t?.v ?? 0,
    ux,
    uy,
  }
  const apply = (g: QuadGeom, fresh = false) => {
    const key = `quad-tilt-${gate.quadId}${fresh ? `-${Date.now()}` : ''}`
    for (const u of quadSetUpdates(members, g)) {
      dispatch(
        {
          type: 'updateGate',
          groupId,
          gateId: u.id,
          patch: { shape: u.shape, quadTilt: u.quadTilt },
        },
        key,
      )
    }
  }
  const setArm = (end: QuadEnd) => (n: number) => {
    const c = clampArm(end, n, geom)
    if (c !== Math.max(-75, Math.min(75, n)))
      setHeld(`${n}° would cross the next arm: held at ${c}°, ${ARM_GAP}° clear of it`)
    apply(withArm(geom, end, c))
  }
  const field = (label: string, end: QuadEnd, testId: string) => (
    <TiltField
      label={label}
      value={armAngle(end, geom)}
      testId={testId}
      onHeld={setHeld}
      onSet={setArm(end)}
    />
  )
  return (
    <fieldset className="fs-g-quadtilt" aria-labelledby={id} data-testid="quad-tilt">
      <div className="fs-panel-subheader" id={id}>
        Tilt the quadrant arms
      </div>
      <div className="fs-g-fields">
        {field('Left arm (°)', 'hl', 'quad-tilt-hl')}
        {field('Right arm (°)', 'hr', 'quad-tilt-h')}
        {field('Top arm (°)', 'vt', 'quad-tilt-v')}
        {field('Bottom arm (°)', 'vb', 'quad-tilt-vb')}
      </div>
      {held && (
        <p className="fs-g-hint fs-g-warnhint" role="status" data-testid="quad-tilt-held">
          {held}
        </p>
      )}
      <p className="fs-g-hint">
        Each arm turns on its own about the shared centre (−75 to 75°): drag the round handle where
        an arm meets the edge of the plot (Shift turns the whole line), or type its angle. Positive
        turns the left and right arms anticlockwise and leans the top and bottom arms to the right
        at the top. Drag the centre to move all four gates; Straighten sets every arm to 0.
      </p>
      {quadTilted(geom) && (
        <button
          type="button"
          className="fs-g-linkbtn"
          onClick={() => apply({ ...geom, h: 0, v: 0, hl: 0, vb: 0 }, true)}
        >
          Straighten
        </button>
      )}
    </fieldset>
  )
}
