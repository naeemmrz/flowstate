import type { ParamInfo, TransformSpec } from '@flowstate/schemas'
import { defaultTransform, transformFor, useWorkspace } from '@flowstate/state'
import { useAtomValue, useSetAtom } from 'jotai'
import { Sigma } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { EmptyState } from '../../design-system/components'
import { useRuntime } from '../../runtime'
import { selectedSampleAtom, toastAtom, viewAtom } from '../../shell/atoms'
import { useClampedShare } from '../gating/clampFraction'
import { groupLabel } from '../workspace/samples'
import { parseNumber } from './spillover'
import {
  defaultSpecFor,
  FIELDS,
  fieldText,
  PRESETS,
  paramRange,
  setField,
  specError,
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
  const [failed, setFailed] = useState<string | null>(null)

  // biome-ignore lint/correctness/useExhaustiveDependencies: key encodes spec; compV re-runs on compensation changes
  useEffect(() => {
    const canvas = ref.current
    if (!engine || !eid || !canvas || specError(spec)) return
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
        setFailed(null)
      } catch (e) {
        if (live) setFailed(e instanceof Error ? e.message : String(e))
      }
    }, 120)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [engine, eid, param, range, key, compV])

  return failed ? (
    <span className="fsx-error" title={failed}>
      no preview: {failed}
    </span>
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

/** "6.0% of events below axis minimum" under a clamping (log) scale: the same share the plot marker shows. */
function ClampNote({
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
  const eid = useRuntime((s) => s.engineIds[sampleId])
  const compV = useRuntime((s) => s.compVersion[sampleId] ?? 0)
  const share = useClampedShare(eid, { name: param, range }, spec, compV)
  if (!share?.text) return null
  return (
    <div className="fsx-clampnote" data-testid={`tf-clamped-${param}`}>
      {share.text}
    </div>
  )
}

function NumField(props: {
  label: string
  value: number
  step: number
  /** Returns why the value cannot be used, or null once it is stored. */
  onCommit: (n: number) => string | null
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const commit = (text: string) => {
    const n = parseNumber(text)
    setError(n === null ? `"${text.trim()}" is not a number` : props.onCommit(n))
  }
  return (
    <label title={error ?? undefined}>
      {props.label}
      <input
        className="fsx-input fsx-input-num"
        // wide enough for six digits and a point: the value is never cut
        style={{ width: 84 }}
        type="text"
        inputMode="decimal"
        aria-label={props.label}
        aria-invalid={!!error || undefined}
        value={draft ?? fieldText(props.value)}
        onChange={(e) => {
          setDraft(e.target.value)
          commit(e.target.value)
        }}
        onBlur={() => {
          setDraft(null)
          setError(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            const next =
              Math.round((props.value + (e.key === 'ArrowUp' ? 1 : -1) * props.step) * 1e6) / 1e6
            setDraft(null)
            setError(props.onCommit(next))
          }
        }}
      />
      {error && (
        <span className="fsx-error" role="alert">
          {error}
        </span>
      )}
    </label>
  )
}

type Scope = 'workspace' | 'sample'

const TYPE_LABEL = Object.fromEntries(TRANSFORM_TYPES.map((t) => [t.type, t.label])) as Record<
  TransformType,
  string
>

export function TransformsPanel() {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const setToast = useSetAtom(toastAtom)
  const setView = useSetAtom(viewAtom)
  const selected = useAtomValue(selectedSampleAtom)
  const sampleId = selected && doc.samples[selected] ? selected : (doc.sampleOrder[0] ?? null)
  const sample = sampleId ? doc.samples[sampleId] : undefined
  const [scope, setScope] = useState<Scope>('workspace')

  if (!sample || !sampleId) {
    return (
      <EmptyState
        icon={Sigma}
        title="No samples yet"
        hint="Import FCS files in the Workspace to set transforms per parameter."
        action={{ label: 'Go to Workspace', onClick: () => setView('workspace') }}
      />
    )
  }

  const write = (p: ParamInfo, spec: TransformSpec | null, coalesce = true) => {
    const key = coalesce ? `tf:${scope}:${sampleId}:${p.name}` : undefined
    if (scope === 'workspace') dispatch({ type: 'setTransformDefault', param: p.name, spec }, key)
    else dispatch({ type: 'setSampleTransform', sampleId, param: p.name, spec }, key)
  }

  /** The value edited in the current scope: the workspace default, or what this sample uses. */
  const edited = (p: ParamInfo): TransformSpec =>
    scope === 'workspace'
      ? (doc.transformDefaults[p.name] ?? defaultTransform(p))
      : transformFor(doc, sampleId, p.name)

  const applyPreset = (id: string) => {
    const preset = PRESETS.find((p) => p.id === id)
    if (!preset) return
    let n = 0
    for (const p of sample.params) {
      const spec = preset.make(p)
      if (spec) {
        write(p, spec, false)
        n++
      }
    }
    const shadowed =
      scope === 'workspace'
        ? sample.params.filter((p) => preset.make(p) && sample.transforms[p.name]).length
        : 0
    setToast({
      id: Date.now(),
      text: `${preset.label}: ${n} parameter${n === 1 ? '' : 's'} set ${scope === 'workspace' ? 'as workspace defaults' : `for ${sample.name}`}${shadowed ? `; ${shadowed} still overridden in ${sample.name}` : ''}`,
    })
  }

  const applyToGroup = () => {
    const overrides = Object.entries(sample.transforms)
    const others = Object.values(doc.samples).filter(
      (o) => o.id !== sampleId && o.groupId === sample.groupId,
    )
    let touched = 0
    for (const other of others) {
      let any = false
      for (const [param, spec] of overrides) {
        if (other.params.some((q) => q.name === param)) {
          dispatch({ type: 'setSampleTransform', sampleId: other.id, param, spec })
          any = true
        }
      }
      if (any) touched++
    }
    const group = groupLabel(doc.groups[sample.groupId]?.name ?? 'the group')
    setToast({
      id: Date.now(),
      text:
        overrides.length === 0
          ? `${sample.name} has no overrides to copy`
          : others.length === 0
            ? `${sample.name} is the only sample in ${group}`
            : `Copied ${overrides.length} override${overrides.length === 1 ? '' : 's'} to ${touched} sample${touched === 1 ? '' : 's'} in ${group}`,
    })
  }

  const nOverrides = Object.keys(sample.transforms).length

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
          disabled={nOverrides === 0}
          title={
            nOverrides === 0
              ? `${sample.name} has no overrides`
              : `Copy ${sample.name}'s ${nOverrides} override${nOverrides === 1 ? '' : 's'} to every sample in its group`
          }
        >
          Apply overrides to group
        </button>
        <span className="fsx-spacer" />
      </div>
      <p className="fsx-muted fsx-tf-scope" data-testid="tf-scope">
        {scope === 'workspace'
          ? `Editing the workspace default: used by every sample that has no override of its own. The “In ${sample.name}” column shows what that sample actually uses.`
          : `Editing ${sample.name} only: an override that wins over the workspace default for this sample.`}{' '}
        <span className="fsx-faint">
          Resolution: sample override, then workspace default, then parameter-type default. Gates
          keep selecting the same events (each keeps the scale it was drawn on); the axis menu in
          Gating converts a plot’s gates to a new scale.
        </span>
      </p>
      <div className="fsx-scroll" style={{ flex: 1 }}>
        <table className="fsx-tf-table" aria-label="Parameter transforms">
          <thead>
            <tr>
              <th>Parameter</th>
              <th>{scope === 'workspace' ? 'Workspace default' : `${sample.name} transform`}</th>
              <th>Settings</th>
              <th>In {sample.name}</th>
              <th>Distribution</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {sample.params.map((p) => {
              const spec = edited(p)
              const effective = transformFor(doc, sampleId, p.name)
              const overridden = sample.transforms[p.name] !== undefined
              const hasDefault = doc.transformDefaults[p.name] !== undefined
              const source = overridden
                ? 'sample override'
                : hasDefault
                  ? 'workspace default'
                  : 'built-in default'
              const resettable = scope === 'workspace' ? hasDefault : overridden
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
                            const err = specIsValid(next) ? specError(next) : 'Enter a number'
                            if (!err) write(p, next)
                            return err
                          }}
                        />
                      ))}
                    </div>
                  </td>
                  <td data-testid={`tf-effective-${p.name}`}>
                    <span>{TYPE_LABEL[effective.type]}</span>{' '}
                    <span
                      className={`fsx-chip${overridden ? ' fsx-chip-accent' : ''}`}
                      title={
                        overridden && scope === 'workspace'
                          ? `${sample.name} overrides the workspace default for ${p.name}`
                          : undefined
                      }
                    >
                      {source}
                    </span>
                    {overridden && scope === 'workspace' && (
                      <button
                        type="button"
                        className="fsx-btn fsx-btn-ghost"
                        title={`Remove ${sample.name}'s override so it follows the workspace default`}
                        onClick={() =>
                          dispatch({
                            type: 'setSampleTransform',
                            sampleId,
                            param: p.name,
                            spec: null,
                          })
                        }
                      >
                        Use default
                      </button>
                    )}
                  </td>
                  <td>
                    <Sparkline sampleId={sampleId} param={p.name} range={range} spec={spec} />
                    <ClampNote sampleId={sampleId} param={p.name} range={range} spec={spec} />
                  </td>
                  <td>
                    {resettable && (
                      <button
                        type="button"
                        className="fsx-btn fsx-btn-ghost"
                        title={
                          scope === 'workspace'
                            ? 'Back to the built-in default for this parameter type'
                            : 'Remove this sample override'
                        }
                        onClick={() =>
                          dispatch(
                            scope === 'workspace'
                              ? { type: 'setTransformDefault', param: p.name, spec: null }
                              : { type: 'setSampleTransform', sampleId, param: p.name, spec: null },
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
