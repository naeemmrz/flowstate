import type { Dim, ParamInfo, TransformSpec } from '@flowstate/schemas'
import { useWorkspace } from '@flowstate/state'
import { useAtom, useAtomValue } from 'jotai'
import { ChevronDown } from 'lucide-react'
import { type RefObject, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { TransformTag } from '../../design-system/transformTag'
import { useRuntime } from '../../runtime'
import { selectedSampleAtom } from '../../shell/atoms'
import { parseLimit } from '../layout/limits'
import { axisPickerAtom } from './atoms'
import { useClampedShare } from './clampFraction'
import { defaultTransformFor, fmtSpanValue, paramLabel, TRANSFORM_LABELS } from './lib'

interface Props {
  axis: 'x' | 'y'
  dim: Dim
  params: ParamInfo[]
  /** Y axis of a histogram is "% of max": not configurable. */
  fixedLabel?: string
  onPick: (param: string) => void
  onTransform: (t: TransformSpec, asDefault: boolean) => void
  /** Respond to the X / Y keyboard shortcuts (only one plot at a time should). */
  listenKeys?: boolean
  /** The axis range shown now (scale units); with `onRange` the popover offers typed limits. */
  range?: [number, number] | null | undefined
  /** Set the axis range (scale units), or null to go back to the automatic range. */
  onRange?: ((r: [number, number] | null) => void) | undefined
}

type Open = null | 'param' | 'transform'

function useOutside(ref: RefObject<HTMLElement | null>, on: boolean, close: () => void) {
  useEffect(() => {
    if (!on) return
    const down = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Focus returns to the axis button (the popover's controls unmount).
      const a = document.activeElement
      if (a instanceof HTMLElement && ref.current?.contains(a)) {
        const btn = ref.current.querySelector<HTMLElement>('.fs-g-axisbtn')
        if (btn && !(btn as HTMLButtonElement).disabled) btn.focus()
        else a.blur()
      }
      close()
    }
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('keydown', key)
    }
  }, [ref, on, close])
}

export function AxisControl({
  axis,
  dim,
  params,
  fixedLabel,
  onPick,
  onTransform,
  listenKeys = true,
  range,
  onRange,
}: Props) {
  const [open, setOpen] = useState<Open>(null)
  const [pickerFor, setPickerFor] = useAtom(axisPickerAtom)
  const root = useRef<HTMLDivElement>(null)
  useOutside(root, open !== null, () => setOpen(null))

  useEffect(() => {
    if (listenKeys && pickerFor === axis && !fixedLabel) {
      setOpen('param')
      setPickerFor(null)
    }
  }, [listenKeys, pickerFor, axis, fixedLabel, setPickerFor])

  const info = params.find((p) => p.name === dim.param)
  const label = fixedLabel ?? (info ? paramLabel(info) : dim.param)

  return (
    <div className={`fs-g-axisctl fs-g-axisctl-${axis}`} ref={root}>
      <button
        type="button"
        className="fs-g-axisbtn"
        data-testid={`axis-${axis}`}
        aria-haspopup="listbox"
        aria-expanded={open === 'param'}
        aria-label={`${axis.toUpperCase()} axis: ${label}`}
        // data-tip, not title: the tooltip layer keeps a title it has read, so it would go stale
        data-tip={label}
        disabled={!!fixedLabel}
        onClick={() => setOpen(open === 'param' ? null : 'param')}
      >
        <span className="fs-g-axisname">{label}</span>
        {!fixedLabel && <ChevronDown size={12} aria-hidden />}
      </button>
      {!fixedLabel && (
        <TransformTag
          axis={axis}
          spec={dim.transform}
          open={open === 'transform'}
          onClick={() => setOpen(open === 'transform' ? null : 'transform')}
        />
      )}
      {open === 'param' && (
        <ParamPicker
          axis={axis}
          params={params}
          current={dim.param}
          onPick={(n) => {
            setOpen(null)
            onPick(n)
          }}
        />
      )}
      {open === 'transform' && (
        <TransformEditor
          axis={axis}
          spec={dim.transform}
          param={info}
          onChange={onTransform}
          range={range}
          onRange={onRange}
        />
      )}
    </div>
  )
}

/**
 * How well a parameter matches the typed text (lower is better): a whole word of its name or
 * marker ("CD4" in "CD4(Nd145)Dd" or "CD4 PE-Cy7 FLR-A"), then a word that starts with it
 * ("CD45"), then anything containing it. Enter picks the best, so "cd4" never lands on CD45.
 */
export function matchRank(
  p: { name: string; stain?: string | null | undefined },
  t: string,
): number {
  const fields = [p.name, p.stain ?? ''].map((s) => s.toLowerCase())
  if (fields.some((f) => f === t)) return 0
  const words = fields.flatMap((f) => f.split(/[^a-z0-9+]+/).filter(Boolean))
  if (!/\s/.test(t) && words.includes(t)) return 1
  if (fields.some((f) => f.startsWith(t)) || words.some((w) => w.startsWith(t))) return 2
  return 3
}

function ParamPicker({
  axis,
  params,
  current,
  onPick,
}: {
  axis: 'x' | 'y'
  params: ParamInfo[]
  current: string
  onPick: (name: string) => void
}) {
  const [q, setQ] = useState('')
  const [hi, setHi] = useState(0)
  const id = useId()
  const list = useMemo(() => {
    const t = q.trim().toLowerCase()
    if (!t) return params
    const hits = params.filter((p) => `${p.name} ${p.stain ?? ''}`.toLowerCase().includes(t))
    return hits
      .map((p, i) => ({ p, i, r: matchRank(p, t) }))
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .map((x) => x.p)
  }, [params, q])
  const idx = Math.min(hi, Math.max(0, list.length - 1))
  return (
    <div className={`fs-g-pop fs-g-pop-${axis}`} role="dialog" aria-label="Choose parameter">
      <input
        // biome-ignore lint/a11y/noAutofocus: the picker is opened to type in it
        autoFocus
        className="fs-g-search"
        placeholder="Search parameters…"
        value={q}
        role="combobox"
        aria-expanded
        aria-controls={id}
        aria-activedescendant={list[idx] ? `${id}-${list[idx].index}` : undefined}
        onChange={(e) => {
          setQ(e.target.value)
          setHi(0)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setHi((h) => Math.min(list.length - 1, h + 1))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setHi((h) => Math.max(0, h - 1))
          } else if (e.key === 'Enter') {
            const p = list[idx]
            if (p) onPick(p.name)
          }
          // Escape and shortcut combos keep bubbling (the popover closes on Escape).
          if (e.key !== 'Escape' && !e.ctrlKey && !e.metaKey) e.stopPropagation()
        }}
      />
      <div className="fs-g-list" id={id} role="listbox">
        {list.map((p, i) => (
          <div
            key={p.index}
            tabIndex={-1}
            id={`${id}-${p.index}`}
            role="option"
            title={paramLabel(p)}
            aria-selected={p.name === current}
            data-active={i === idx || undefined}
            onPointerDown={(e) => {
              e.preventDefault()
              onPick(p.name)
            }}
            onMouseEnter={() => setHi(i)}
          >
            <span>{p.name}</span>
            {p.stain && p.stain !== p.name && <span className="fs-g-dim">· {p.stain}</span>}
            <span className="fs-g-dim fs-g-kind">{p.kind}</span>
          </div>
        ))}
        {list.length === 0 && <div className="fs-g-dim fs-g-none">No matching parameter</div>}
      </div>
    </div>
  )
}

const FIELDS: Record<TransformSpec['type'], { key: string; label: string; step: number }[]> = {
  linear: [],
  log: [
    { key: 'decades', label: 'Decades', step: 0.5 },
    { key: 'top', label: 'Top of scale', step: 1000 },
  ],
  logicle: [
    { key: 't', label: 'T (top of scale)', step: 1000 },
    { key: 'w', label: 'W (linear width)', step: 0.1 },
    { key: 'm', label: 'M (decades)', step: 0.5 },
    { key: 'a', label: 'A (extra negative decades)', step: 0.1 },
  ],
  biex: [
    { key: 'max_range', label: 'Max value', step: 1000 },
    { key: 'positive', label: 'Positive decades', step: 0.5 },
    { key: 'negative', label: 'Negative decades', step: 0.5 },
    { key: 'width', label: 'Width basis', step: 10 },
  ],
  asinh: [{ key: 'cofactor', label: 'Cofactor', step: 5 }],
}

function TransformEditor({
  axis,
  spec,
  param,
  onChange,
  range,
  onRange,
}: {
  axis: 'x' | 'y'
  spec: TransformSpec
  param: ParamInfo | undefined
  onChange: (t: TransformSpec, asDefault: boolean) => void
  range?: [number, number] | null | undefined
  onRange?: ((r: [number, number] | null) => void) | undefined
}) {
  const [asDefault, setAsDefault] = useState(false)
  const [local, setLocal] = useState<TransformSpec>(spec)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const first = useRef(true)
  const change = useRef(onChange)
  change.current = onChange
  /** The edit not applied yet, and the scale already applied (a choice in the Scale list). */
  const pending = useRef<{ t: TransformSpec; d: boolean } | null>(null)
  const sent = useRef<TransformSpec | null>(null)
  const flush = useCallback(() => {
    clearTimeout(timer.current)
    const p = pending.current
    pending.current = null
    if (p) change.current(p.t, p.d)
  }, [])

  // Live update: typed fields apply shortly after the last edit, never on mount.
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    if (sent.current === local) {
      sent.current = null
      return
    }
    pending.current = { t: local, d: asDefault }
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, 140)
  }, [local, asDefault, flush])
  // Closing the pop-up (Esc, a click outside) applies what is still pending, never drops it.
  useEffect(() => flush, [flush])
  /** A scale chosen from the list applies at once. */
  const choose = (t: TransformSpec) => {
    clearTimeout(timer.current)
    pending.current = null
    sent.current = t
    setLocal(t)
    change.current(t, asDefault)
  }

  const setField = (key: string, raw: string) => {
    const v = Number(raw)
    if (raw.trim() === '' || !Number.isFinite(v)) return
    setLocal({ ...local, [key]: v } as TransformSpec)
  }
  const fields = FIELDS[local.type]
  const selected = useAtomValue(selectedSampleAtom)
  const firstSample = useWorkspace((s) => s.doc.sampleOrder[0])
  const sampleId = selected ?? firstSample
  const engineId = useRuntime((s) => (sampleId ? s.engineIds[sampleId] : undefined))
  const compV = useRuntime((s) => (sampleId ? (s.compVersion[sampleId] ?? 0) : 0))
  const share = useClampedShare(engineId, param, local, compV)
  return (
    <div className={`fs-g-pop fs-g-pop-${axis} fs-g-tf`} role="dialog" aria-label="Axis scale">
      <label className="fs-g-field">
        <span>Scale</span>
        <select
          value={local.type}
          onChange={(e) =>
            choose(defaultTransformFor(e.target.value as TransformSpec['type'], param))
          }
        >
          {(Object.keys(TRANSFORM_LABELS) as TransformSpec['type'][]).map((k) => (
            <option key={k} value={k}>
              {TRANSFORM_LABELS[k]}
            </option>
          ))}
        </select>
      </label>
      {fields.map((f) => (
        <label className="fs-g-field" key={`${local.type}-${f.key}`}>
          <span>{f.label}</span>
          <input
            type="number"
            step={f.step}
            defaultValue={(local as unknown as Record<string, number>)[f.key]}
            onChange={(e) => setField(f.key, e.target.value)}
          />
        </label>
      ))}
      {onRange && <RangeEditor spec={spec} param={param} range={range} onRange={onRange} />}
      <label className="fs-g-check">
        <input
          type="checkbox"
          checked={asDefault}
          onChange={(e) => setAsDefault(e.target.checked)}
        />
        <span>Use as default for {param?.name ?? 'this parameter'}</span>
      </label>
      {local.type === 'log' && (
        <p className="fs-g-hint fs-g-loghint" data-testid="log-hint">
          Negative values are off-scale on Log; Logicle or Biexponential shows them.{' '}
          {share?.text && (
            <strong data-testid="log-clamped">
              {share.text.replace('of events', `of ${param?.name ?? ''} events`)} here.{' '}
            </strong>
          )}
          <button
            type="button"
            className="fs-g-linkbtn"
            onClick={() => choose(defaultTransformFor('logicle', param))}
          >
            Switch to Logicle
          </button>
        </p>
      )}
      <p className="fs-g-hint">
        Gates drawn on this axis are converted so they keep selecting the same events.
        {asDefault &&
          ` Every sample then shows ${param?.name ?? 'this parameter'} on this scale; per-sample scales for it are cleared.`}
      </p>
    </div>
  )
}

/**
 * Typed axis limits in the parameter's own units (`500K`, `-2k`, `1e5`): the plot shows exactly
 * that window. Auto goes back to the fitted or default range.
 */
function RangeEditor({
  spec,
  param,
  range,
  onRange,
}: {
  spec: TransformSpec
  param: ParamInfo | undefined
  range: [number, number] | null | undefined
  onRange: (r: [number, number] | null) => void
}) {
  const engine = useRuntime((s) => s.engine)
  const [lo, setLo] = useState('')
  const [hi, setHi] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const id = useId()
  // the window shown now, in data units
  const rk = range ? `${range[0]},${range[1]}` : ''
  // biome-ignore lint/correctness/useExhaustiveDependencies: rk stands for range
  useEffect(() => {
    if (!engine || !range) return
    let live = true
    void engine
      .convert(spec, range, true)
      .then((v) => {
        if (!live) return
        // both limits in one style (the Inspector's), with enough digits to read back exactly
        setLo(fmtSpanValue(v[0], v[1], 6))
        setHi(fmtSpanValue(v[1], v[0], 6))
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [engine, rk, spec])
  const apply = async () => {
    const a = parseLimit(lo)
    const b = parseLimit(hi)
    if (a === undefined || b === undefined)
      return setProblem('Enter numbers such as 500K, -2k or 1e5')
    if (a === null || b === null) return setProblem('Enter both limits, or press Auto')
    if (spec.type === 'log' && (a <= 0 || b <= 0))
      return setProblem('A log axis needs values above 0')
    if (a >= b) return setProblem('The minimum must be below the maximum')
    const v = await engine?.convert(spec, [a, b], false).catch(() => null)
    const x = v?.[0]
    const y = v?.[1]
    if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y) || x >= y)
      return setProblem('That window is not possible on this scale')
    setProblem(null)
    onRange([x, y])
  }
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      void apply()
    }
    // typed text keeps its keys: single-letter shortcuts must not fire while typing
    if (e.key !== 'Escape') e.stopPropagation()
  }
  return (
    <div className="fs-g-range" data-testid="axis-range">
      <div className="fs-g-range-head" id={id}>
        Axis range{param ? ` of ${param.name}` : ''}
      </div>
      <fieldset className="fs-g-range-row" aria-labelledby={id}>
        <label className="fs-g-range-field">
          <span>Min</span>
          <input
            type="text"
            inputMode="decimal"
            value={lo}
            data-testid="axis-range-min"
            onChange={(e) => setLo(e.target.value)}
            onKeyDown={keys}
          />
        </label>
        <label className="fs-g-range-field">
          <span>Max</span>
          <input
            type="text"
            inputMode="decimal"
            value={hi}
            data-testid="axis-range-max"
            onChange={(e) => setHi(e.target.value)}
            onKeyDown={keys}
          />
        </label>
      </fieldset>
      {problem && (
        <p className="fs-g-hint fs-g-warnhint" role="alert" data-testid="axis-range-problem">
          {problem}
        </p>
      )}
      <div className="fs-g-range-row">
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
          data-testid="axis-range-apply"
          onClick={() => void apply()}
        >
          Set range
        </button>
        <button
          type="button"
          className="fsx-btn"
          data-testid="axis-range-auto"
          title="Back to the fitted or default range"
          onClick={() => {
            setProblem(null)
            onRange(null)
          }}
        >
          Auto
        </button>
      </div>
    </div>
  )
}
