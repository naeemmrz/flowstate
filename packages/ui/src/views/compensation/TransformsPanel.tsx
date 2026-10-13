import type { ParamInfo, TransformSpec } from '@flowstate/schemas'
import { transformFor, useWorkspace } from '@flowstate/state'
import { useAtomValue } from 'jotai'
import { useEffect, useRef, useState } from 'react'
import { useRuntime } from '../../runtime'
import { selectedSampleAtom } from '../../shell/atoms'
import {
  defaultSpecFor,
  FIELDS,
  PRESETS,
  paramRange,
  setField,
  specIsValid,
  TRANSFORM_TYPES,
  type TransformType,
} from './transforms'

function Sparkline({
  sampleId,
  param,
  range,
  spec,
}: {
  sampleId: string
  param: string
  range: number
  spec: TransformSpec
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const engine = useRuntime((s) => s.engine)
  const eid = useRuntime((s) => s.engineIds[sampleId])
  const compV = useRuntime((s) => s.compVersion[sampleId] ?? 0)
  const key = JSON.stringify(spec)
  const [failed, setFailed] = useState(false)

  // biome-ignore lint/correctness/useExhaustiveDependencies: key encodes spec; compV re-runs on compensation changes
  useEffect(() => {
    const canvas = ref.current
    if (!engine || !eid || !canvas || !specIsValid(spec)) return
    let live = true
    const t = setTimeout(async () => {
      try {
        const ax = await engine.axisInfo(spec, range)
        const h = await engine.hist1d({
          sample: eid,
          x: { param, transform: spec },
          range: ax.default_range,
          bins: 96,
          gates: [],
          population: null,
        })
        if (!live) return
        const dpr = window.devicePixelRatio || 1
        const w = 140
        const hgt = 30
        canvas.width = w * dpr
        canvas.height = hgt * dpr
        const ctx = canvas.getContext('2d')
        if (!ctx) return
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx.clearRect(0, 0, w, hgt)
        ctx.fillStyle = getComputedStyle(canvas).getPropertyValue('--fs-accent').trim() || '#2563eb'
        const bw = w / h.bins
        for (let i = 0; i < h.bins; i++) {
          const v = Math.sqrt((h.data[i] ?? 0) / Math.max(1, h.max))
          ctx.fillRect(i * bw, hgt - v * (hgt - 2), Math.max(1, bw - 0.3), v * (hgt - 2))
        }
        setFailed(false)
      } catch {
        if (live) setFailed(true)
      }
    }, 120)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [engine, eid, param, range, key, compV])

  return failed ? (
    <span className="fsx-error">no preview</span>
  ) : (
    <canvas
      ref={ref}
      className="fsx-spark"
      style={{ width: 140, height: 30 }}
      aria-label={`${param} histogram`}
      role="img"
    />
  )
}

function NumField(props: {
  label: string
  value: number
  step: number
  onCommit: (n: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <label>
      {props.label}
      <input
        className="fsx-input fsx-input-num"
        style={{ width: 66 }}
        type="text"
        inputMode="decimal"
        aria-label={props.label}
        value={draft ?? String(props.value)}
        onChange={(e) => {
          setDraft(e.target.value)
          const n = Number.parseFloat(e.target.value)
          if (Number.isFinite(n)) props.onCommit(n)
        }}
        onBlur={() => setDraft(null)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            props.onCommit(
              Math.round((props.value + (e.key === 'ArrowUp' ? 1 : -1) * props.step) * 1e6) / 1e6,
            )
          }
        }}
      />
    </label>
  )
}

type Scope = 'workspace' | 'sample'

export function TransformsPanel() {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const selected = useAtomValue(selectedSampleAtom)
  const sampleId = selected && doc.samples[selected] ? selected : (doc.sampleOrder[0] ?? null)
  const sample = sampleId ? doc.samples[sampleId] : undefined
  const [scope, setScope] = useState<Scope>('workspace')

  if (!sample || !sampleId) {
    return (
      <div className="fs-empty">
        <h2>No samples yet</h2>
        <p>Import FCS files in the Workspace view to set transforms per parameter.</p>
      </div>
    )
  }

  const write = (p: ParamInfo, spec: TransformSpec | null, coalesce = true) => {
    const key = coalesce ? `tf:${scope}:${sampleId}:${p.name}` : undefined
    if (scope === 'workspace') dispatch({ type: 'setTransformDefault', param: p.name, spec }, key)
    else dispatch({ type: 'setSampleTransform', sampleId, param: p.name, spec }, key)
  }

  const applyPreset = (id: string) => {
    const preset = PRESETS.find((p) => p.id === id)
    if (!preset) return
    for (const p of sample.params) {
      const spec = preset.make(p)
      if (spec) write(p, spec, false)
    }
  }

  const applyToGroup = () => {
    for (const other of Object.values(doc.samples)) {
      if (other.id === sampleId || other.groupId !== sample.groupId) continue
      for (const p of sample.params) {
        const spec = sample.transforms[p.name]
        if (spec && other.params.some((q) => q.name === p.name)) {
          dispatch({ type: 'setSampleTransform', sampleId: other.id, param: p.name, spec })
        }
      }
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div className="fsx-toolbar" role="toolbar" aria-label="Transform actions">
        <span className="fsx-muted">Editing</span>
        <div className="fsx-tabs" role="tablist" aria-label="Transform scope">
          {(['workspace', 'sample'] as const).map((s) => (
            <button
              key={s}
              type="button"
              role="tab"
              className="fsx-tab"
              aria-selected={scope === s}
              onClick={() => setScope(s)}
            >
              {s === 'workspace' ? 'Workspace default' : `${sample.name} only`}
            </button>
          ))}
        </div>
        <select
          className="fsx-select"
          aria-label="Apply preset"
          value=""
          onChange={(e) => e.target.value && applyPreset(e.target.value)}
        >
          <option value="">Preset…</option>
          {PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="fsx-btn"
          onClick={applyToGroup}
          title="Copy this sample's overrides to every sample in its group"
        >
          Apply overrides to group
        </button>
        <span className="fsx-spacer" />
        <span className="fsx-faint">
          Resolution: sample override, then workspace default, then parameter-type default. Gate
          geometry is stored in scale space.
        </span>
      </div>
      <div className="fsx-scroll" style={{ flex: 1 }}>
        <table className="fsx-tf-table" aria-label="Parameter transforms">
          <thead>
            <tr>
              <th>Parameter</th>
              <th>Transform</th>
              <th>Settings</th>
              <th>Distribution</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {sample.params.map((p) => {
              const spec = transformFor(doc, sampleId, p.name)
              const overridden = sample.transforms[p.name] !== undefined
              const range = paramRange(p)
              return (
                <tr key={p.name}>
                  <td>
                    <strong>{p.name}</strong> <span className="fsx-faint">{p.stain ?? ''}</span>
                  </td>
                  <td>
                    <select
                      className="fsx-select"
                      aria-label={`Transform of ${p.name}`}
                      value={spec.type}
                      onChange={(e) =>
                        write(p, defaultSpecFor(e.target.value as TransformType, range), false)
                      }
                    >
                      {TRANSFORM_TYPES.map((t) => (
                        <option key={t.type} value={t.type}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <div className="fsx-tf-fields">
                      {FIELDS[spec.type].map((f) => (
                        <NumField
                          key={f.key}
                          label={f.label}
                          step={f.step}
                          value={(spec as unknown as Record<string, number>)[f.key] ?? 0}
                          onCommit={(n) => {
                            const next = setField(spec, f.key, n)
                            if (specIsValid(next)) write(p, next)
                          }}
                        />
                      ))}
                    </div>
                  </td>
                  <td>
                    <Sparkline sampleId={sampleId} param={p.name} range={range} spec={spec} />
                  </td>
                  <td>
                    {overridden && <span className="fsx-chip fsx-chip-accent">override</span>}{' '}
                    {(overridden || doc.transformDefaults[p.name]) && (
                      <button
                        type="button"
                        className="fsx-btn fsx-btn-ghost"
                        onClick={() =>
                          dispatch(
                            overridden
                              ? { type: 'setSampleTransform', sampleId, param: p.name, spec: null }
                              : { type: 'setTransformDefault', param: p.name, spec: null },
                          )
                        }
                      >
                        Reset
                      </button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
