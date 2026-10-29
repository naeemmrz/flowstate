import type { Dim, ParamInfo, TransformSpec } from '@flowstate/schemas'
import { useWorkspace } from '@flowstate/state'
import { useAtom, useAtomValue } from 'jotai'
import { ChevronDown } from 'lucide-react'
import { type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react'
import { TransformTag } from '../../design-system/transformTag'
import { useRuntime } from '../../runtime'
import { selectedSampleAtom } from '../../shell/atoms'
import { axisPickerAtom } from './atoms'
import { useClampedShare } from './clampFraction'
import { defaultTransformFor, paramLabel, TRANSFORM_LABELS } from './lib'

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
        <TransformEditor axis={axis} spec={dim.transform} param={info} onChange={onTransform} />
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
}: {
  axis: 'x' | 'y'
  spec: TransformSpec
  param: ParamInfo | undefined
  onChange: (t: TransformSpec, asDefault: boolean) => void
}) {
  const [asDefault, setAsDefault] = useState(false)
  const [local, setLocal] = useState<TransformSpec>(spec)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const first = useRef(true)

  // Live update: apply shortly after the last edit, never on mount.
  // biome-ignore lint/correctness/useExhaustiveDependencies: onChange identity changes every render
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    clearTimeout(timer.current)
    timer.current = setTimeout(() => onChange(local, asDefault), 140)
    return () => clearTimeout(timer.current)
  }, [local, asDefault])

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
            setLocal(defaultTransformFor(e.target.value as TransformSpec['type'], param))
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
            onClick={() => setLocal(defaultTransformFor('logicle', param))}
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
