import { gateColor, OKABE_ITO } from '@flowstate/plot-engine'
import type { Shape } from '@flowstate/schemas'
import { descendants, populationPath, useWorkspace } from '@flowstate/state'
import { useAtom } from 'jotai'
import { Trash2, Undo2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useGateCounts } from '../../runtime'
import { selectedGateAtom, selectedPopAtom, selectedSampleAtom } from '../../shell/atoms'
import { confirmDelete } from '../../shell/settings'
import {
  DOT_SIZE_RANGE,
  dotSizeAtom,
  editForSampleAtom,
  pointShapeAtom,
  renamingGateAtom,
} from './atoms'
import { fmtCount, fmtPct, TRANSFORM_LABELS } from './lib'

function Num({
  label,
  value,
  onCommit,
}: {
  label: string
  value: number | null
  onCommit: (v: number | null) => void
}) {
  const [t, setT] = useState(value === null ? '' : String(value))
  useEffect(() => setT(value === null ? '' : String(value)), [value])
  const commit = () => {
    if (t.trim() === '') return onCommit(null)
    const n = Number(t)
    if (Number.isFinite(n) && n !== value) onCommit(n)
    else setT(value === null ? '' : String(value))
  }
  return (
    <label className="fs-g-field">
      <span>{label}</span>
      <input
        type="text"
        inputMode="decimal"
        value={t}
        placeholder={value === null ? 'open' : ''}
        onChange={(e) => setT(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
      />
    </label>
  )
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
  const sampleId = selSample && doc.samples[selSample] ? selSample : (doc.sampleOrder[0] ?? null)
  const sample = sampleId ? doc.samples[sampleId] : undefined
  const group = sample ? doc.groups[sample.groupId] : undefined
  const counts = useGateCounts(sampleId)
  const gate = group && selGate ? group.gates[selGate] : undefined

  if (!sample || !group) return <p className="fs-hint">Import a sample to start gating.</p>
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
  const parentCount = gate.parent ? counts.data?.counts[gate.parent] : counts.data?.total
  const count = counts.data?.counts[gate.id]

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

  const fields = () => {
    switch (shape.kind) {
      case 'rect':
        return (
          <>
            <Num
              label="X min"
              value={shape.x[0]}
              onCommit={(v) => setShape({ ...shape, x: [v, shape.x[1]] })}
            />
            <Num
              label="X max"
              value={shape.x[1]}
              onCommit={(v) => setShape({ ...shape, x: [shape.x[0], v] })}
            />
            <Num
              label="Y min"
              value={shape.y[0]}
              onCommit={(v) => setShape({ ...shape, y: [v, shape.y[1]] })}
            />
            <Num
              label="Y max"
              value={shape.y[1]}
              onCommit={(v) => setShape({ ...shape, y: [shape.y[0], v] })}
            />
          </>
        )
      case 'range':
        return (
          <>
            <Num
              label="Min"
              value={shape.x[0]}
              onCommit={(v) => setShape({ ...shape, x: [v, shape.x[1]] })}
            />
            <Num
              label="Max"
              value={shape.x[1]}
              onCommit={(v) => setShape({ ...shape, x: [shape.x[0], v] })}
            />
          </>
        )
      case 'ellipse':
        return (
          <>
            <Num
              label="Centre X"
              value={shape.cx}
              onCommit={(v) => v !== null && setShape({ ...shape, cx: v })}
            />
            <Num
              label="Centre Y"
              value={shape.cy}
              onCommit={(v) => v !== null && setShape({ ...shape, cy: v })}
            />
            <Num
              label="Radius A"
              value={shape.a}
              onCommit={(v) => v !== null && v > 0 && setShape({ ...shape, a: v })}
            />
            <Num
              label="Radius B"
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
            {shape.points.map((p, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: vertices are positional
              <div className="fs-g-vert" key={i}>
                <Num
                  label={`#${i + 1} x`}
                  value={p[0]}
                  onCommit={(v) =>
                    v !== null &&
                    setShape({
                      kind: 'polygon',
                      points: shape.points.map((q, j) => (j === i ? [v, q[1]] : q)),
                    })
                  }
                />
                <Num
                  label="y"
                  value={p[1]}
                  onCommit={(v) =>
                    v !== null &&
                    setShape({
                      kind: 'polygon',
                      points: shape.points.map((q, j) => (j === i ? [q[0], v] : q)),
                    })
                  }
                />
              </div>
            ))}
          </details>
        )
      case 'boolean':
        return (
          <p className="fs-hint">
            {shape.op.toUpperCase()} of {shape.operands.length} populations
          </p>
        )
    }
  }

  return (
    <div className="fs-g-insp">
      <label className="fs-g-field">
        <span>Name</span>
        <input
          defaultValue={gate.name}
          key={gate.id + gate.name}
          onBlur={(e) =>
            e.currentTarget.value.trim() &&
            e.currentTarget.value !== gate.name &&
            patch({ name: e.currentTarget.value.trim() })
          }
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
        />
      </label>
      <div className="fs-g-field">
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
        <dd title={populationPath(group.gates, gate.id)}>{populationPath(group.gates, gate.id)}</dd>
        <dt>Events</dt>
        <dd className="fs-num">{fmtCount(count)}</dd>
        <dt>% parent</dt>
        <dd className="fs-num">{fmtPct(count, parentCount)}</dd>
        <dt>% total</dt>
        <dd className="fs-num">{fmtPct(count, counts.data?.total)}</dd>
        <dt>Shape</dt>
        <dd>{shape.kind}</dd>
        {gate.dims.map((d, i) => (
          <div key={i === 0 ? 'x' : 'y'} className="fs-g-dimrow">
            <dt>{i === 0 ? 'X axis' : 'Y axis'}</dt>
            <dd>
              {d.param} <span className="fs-g-dim">{TRANSFORM_LABELS[d.transform.type]}</span>
            </dd>
          </div>
        ))}
      </dl>
      <div className="fs-panel-subheader">Geometry (scale units)</div>
      <div className="fs-g-fields">{fields()}</div>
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
          onClick={() => {
            if (!confirmDelete(`gate "${gate.name}"`)) return
            const gone = new Set([gate.id, ...descendants(group.gates, gate.id)])
            dispatch({ type: 'removeGate', groupId: group.id, gateId: gate.id })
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
  return (
    <section className="fs-g-insp" aria-label="Plot style">
      <h4 className="fs-g-insp-h">Plot style</h4>
      <div className="fs-g-field">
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
      <label className="fs-g-field">
        <span>Point size</span>
        <input
          type="range"
          aria-label="Point size"
          title="Size of points in dot and density plots"
          min={DOT_SIZE_RANGE.min}
          max={DOT_SIZE_RANGE.max}
          step={0.1}
          value={size}
          onChange={(e) => setSize(Number(e.target.value))}
        />
        <span className="fs-num">{size.toFixed(1)}</span>
      </label>
    </section>
  )
}

export function GatingInspector() {
  return (
    <>
      <GateProps />
      <PlotStyle />
    </>
  )
}
