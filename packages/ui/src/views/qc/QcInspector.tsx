import { useWorkspace } from '@flowstate/state'
import { useAtom, useAtomValue } from 'jotai'
import { useId } from 'react'
import { selectedSampleAtom } from '../../shell/atoms'
import { useQcTab } from './hooks'
import {
  DEFAULT_QC_FORM,
  paramLabel,
  type QcForm,
  validateBeadForm,
  validateDebarcodeForm,
  validateGaussForm,
  validateQcForm,
} from './qcLib'
import {
  beadFormAtom,
  cytofSectionAtom,
  debarcodeFormAtom,
  gaussFormAtom,
  qcFormAtom,
} from './state'

const ROBUST_Z_HINT =
  'Bins further than this many robust standard deviations (median absolute deviation) from the median are flagged. Lower flags more.'

function Num(props: {
  label: string
  value: number
  onChange: (v: number) => void
  step?: number
  min?: number
  error?: string | undefined
  /** One-line explanation under the field. */
  hint?: string
}) {
  const id = useId()
  const hintId = `${id}-hint`
  const described = [props.error ? id : '', props.hint ? hintId : ''].filter(Boolean).join(' ')
  return (
    <>
      <label className="fsq-field">
        <span>{props.label}</span>
        <input
          className="fsx-input fsx-input-num"
          type="number"
          value={Number.isFinite(props.value) ? props.value : ''}
          step={props.step ?? 1}
          min={props.min}
          aria-invalid={props.error ? true : undefined}
          aria-describedby={described || undefined}
          onChange={(e) => props.onChange(e.target.valueAsNumber)}
        />
      </label>
      {props.hint && (
        <p id={hintId} className="fsx-hint fsq-field-hint">
          {props.hint}
        </p>
      )}
      <FieldError id={id} text={props.error} />
    </>
  )
}

function FieldError({ id, text }: { id?: string; text: string | undefined }) {
  if (!text) return null
  return (
    <p id={id} className="fsq-field-error" role="alert">
      {text}
    </p>
  )
}

function Check(props: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="fsq-field fsq-check">
      <input
        type="checkbox"
        checked={props.checked}
        onChange={(e) => props.onChange(e.target.checked)}
      />
      <span>{props.label}</span>
    </label>
  )
}

export function QcInspector() {
  const tab = useQcTab()
  const section = useAtomValue(cytofSectionAtom)
  const empty = useWorkspace((s) => s.doc.sampleOrder.length === 0)
  if (empty) return null
  if (tab === 'qc') return <QcSettings />
  if (section === 'bead') return <BeadSettings />
  if (section === 'debarcode') return <DebarcodeSettings />
  return <GaussSettings />
}

function QcSettings() {
  const [f, setF] = useAtom(qcFormAtom)
  const set = <K extends keyof QcForm>(k: K, v: QcForm[K]) => setF({ ...f, [k]: v })
  const err = validateQcForm(f)
  return (
    <div className="fsq-form">
      <h3 className="fsx-h">QC checks</h3>
      <FieldError text={err['']} />
      <Check label="Flow rate" checked={f.flowRate} onChange={(v) => set('flowRate', v)} />
      <Check label="Signal drift" checked={f.signal} onChange={(v) => set('signal', v)} />
      <Check label="Margin events" checked={f.margin} onChange={(v) => set('margin', v)} />
      <Check
        label="Doublets (FSC-A vs FSC-H)"
        checked={f.doublet}
        onChange={(v) => set('doublet', v)}
      />
      <h3 className="fsx-h">Flow rate</h3>
      <Num
        label="Events per bin"
        value={f.binEvents}
        error={err.binEvents}
        min={10}
        step={10}
        onChange={(v) => set('binEvents', v)}
      />
      <Num
        label="Robust z threshold"
        hint={ROBUST_Z_HINT}
        value={f.flowK}
        error={err.flowK}
        min={1}
        step={0.5}
        onChange={(v) => set('flowK', v)}
      />
      <Num
        label="Min relative rate change"
        value={f.flowMinRelDev}
        error={err.flowMinRelDev}
        min={0}
        step={0.05}
        onChange={(v) => set('flowMinRelDev', v)}
      />
      <h3 className="fsx-h">Signal drift</h3>
      <Num
        label="Events per bin"
        value={f.signalBinEvents}
        error={err.signalBinEvents}
        min={20}
        step={20}
        onChange={(v) => set('signalBinEvents', v)}
      />
      <Num
        label="Robust z threshold"
        hint={ROBUST_Z_HINT}
        value={f.signalK}
        error={err.signalK}
        min={1}
        step={0.5}
        onChange={(v) => set('signalK', v)}
      />
      <h3 className="fsx-h">Margins and doublets</h3>
      <Check
        label="Saturated high events"
        checked={f.marginHigh}
        onChange={(v) => set('marginHigh', v)}
      />
      <Check
        label="Scatter at floor"
        checked={f.marginScatterLow}
        onChange={(v) => set('marginScatterLow', v)}
      />
      <Check
        label="Fluorescence at floor"
        checked={f.marginFluorLow}
        onChange={(v) => set('marginFluorLow', v)}
      />
      <Num
        label="Doublet z threshold"
        value={f.doubletK}
        error={err.doubletK}
        min={1}
        step={0.5}
        onChange={(v) => set('doubletK', v)}
      />
      <button type="button" className="fsx-btn fsq-reset" onClick={() => setF(DEFAULT_QC_FORM)}>
        Reset to defaults
      </button>
      <p className="fsx-hint">
        Changes apply the next time you run QC. Nothing is deleted from your data; events are
        flagged.
      </p>
    </div>
  )
}

function BeadSettings() {
  const [f, setF] = useAtom(beadFormAtom)
  const err = validateBeadForm(f)
  return (
    <div className="fsq-form">
      <h3 className="fsx-h">Bead normalisation</h3>
      <label className="fsq-field fsq-col">
        <span>Bead channels</span>
        <input
          className="fsx-input"
          value={f.channels}
          onChange={(e) => setF({ ...f, channels: e.target.value })}
        />
      </label>
      <FieldError text={err.channels} />
      <Num
        label="Smoothing window (beads)"
        value={f.window}
        error={err.window}
        min={10}
        step={50}
        onChange={(v) => setF({ ...f, window: v })}
      />
      <Check
        label="Remove bead events"
        checked={f.removeBeads}
        onChange={(v) => setF({ ...f, removeBeads: v })}
      />
      <Check
        label="Remove bead-bead doublets"
        checked={f.removeDoublets}
        onChange={(v) => setF({ ...f, removeDoublets: v })}
      />
      <p className="fsx-hint">
        Channel names match a $PnN exactly or by prefix (Eu151 matches Eu151Di).
      </p>
    </div>
  )
}

function DebarcodeSettings() {
  const [f, setF] = useAtom(debarcodeFormAtom)
  const selected = useAtomValue(selectedSampleAtom)
  const sample = useWorkspace((s) => {
    const id = selected && s.doc.samples[selected] ? selected : s.doc.sampleOrder[0]
    return id ? s.doc.samples[id] : undefined
  })
  const options = (sample?.params ?? []).filter((p) => p.kind === 'mass' || p.kind === 'fluor')
  const err = validateDebarcodeForm(f)
  const toggle = (name: string) =>
    setF({
      ...f,
      channels: f.channels.includes(name)
        ? f.channels.filter((c) => c !== name)
        : [...f.channels, name],
    })
  return (
    <div className="fsq-form">
      <h3 className="fsx-h">Barcode key</h3>
      <label className="fsq-field">
        <span>Key</span>
        <select
          className="fsx-select"
          value={f.mode}
          onChange={(e) => setF({ ...f, mode: e.target.value as 'choose' | 'csv' })}
        >
          <option value="choose">n choose m</option>
          <option value="csv">Paste CSV</option>
        </select>
      </label>
      {f.mode === 'choose' ? (
        <>
          <Num
            label="Channels n"
            value={f.n}
            min={2}
            error={err.n}
            onChange={(v) => setF({ ...f, n: v })}
          />
          <Num
            label="Positive per barcode m"
            value={f.m}
            min={1}
            error={err.m}
            onChange={(v) => setF({ ...f, m: v })}
          />
        </>
      ) : (
        <label className="fsq-field fsq-col">
          <span>One barcode per line, 0/1 per channel</span>
          <textarea
            className="fsx-input fsq-textarea"
            rows={5}
            value={f.csv}
            onChange={(e) => setF({ ...f, csv: e.target.value })}
          />
        </label>
      )}
      <Num
        label="asinh cofactor (0 = already transformed)"
        value={f.cofactor}
        min={0}
        error={err.cofactor}
        onChange={(v) => setF({ ...f, cofactor: v })}
      />
      <Check
        label="Automatic separation cutoff"
        checked={f.autoSep}
        onChange={(v) => setF({ ...f, autoSep: v })}
      />
      {!f.autoSep && (
        <Num
          label="Separation cutoff"
          value={f.sep}
          step={0.05}
          error={err.sep}
          onChange={(v) => setF({ ...f, sep: v })}
        />
      )}
      <Check
        label="Automatic Mahalanobis cutoff"
        checked={f.autoMahal}
        onChange={(v) => setF({ ...f, autoMahal: v })}
      />
      {!f.autoMahal && (
        <Num
          label="Mahalanobis cutoff"
          value={f.mahal}
          step={1}
          error={err.mahal}
          onChange={(v) => setF({ ...f, mahal: v })}
        />
      )}
      <h3 className="fsx-h">Barcode channels ({f.channels.length} selected, in key order)</h3>
      <FieldError text={err.csv ?? err.channels} />
      <fieldset className="fsq-channels">
        <legend className="fsx-hint">Barcode channels</legend>
        {options.map((p) => (
          <label key={p.name} className="fsq-field fsq-check">
            <input
              type="checkbox"
              checked={f.channels.includes(p.name)}
              onChange={() => toggle(p.name)}
            />
            <span title={paramLabel(p)}>{paramLabel(p)}</span>
          </label>
        ))}
      </fieldset>
    </div>
  )
}

function GaussSettings() {
  const [f, setF] = useAtom(gaussFormAtom)
  const err = validateGaussForm(f)
  const labels: Record<string, string> = {
    event_length: 'Event_length',
    center: 'Center',
    offset: 'Offset',
    width: 'Width',
    residual: 'Residual',
  }
  return (
    <div className="fsq-form">
      <h3 className="fsx-h">Gaussian parameter filter</h3>
      <Check
        label="Automatic bounds (median ± n×MAD)"
        checked={f.auto}
        onChange={(v) => setF({ ...f, auto: v })}
      />
      {f.auto ? (
        <Num
          label="n × MAD"
          value={f.nMad}
          min={1}
          error={err.nMad}
          step={0.5}
          onChange={(v) => setF({ ...f, nMad: v })}
        />
      ) : (
        <>
          {(Object.keys(f.manual) as (keyof typeof f.manual)[]).map((k) => (
            <div key={k} className="fsq-field">
              <span>{labels[k]}</span>
              <span>
                <input
                  className="fsx-input fsx-input-num"
                  aria-label={`${labels[k]} minimum`}
                  placeholder="min"
                  value={f.manual[k][0]}
                  onChange={(e) =>
                    setF({ ...f, manual: { ...f.manual, [k]: [e.target.value, f.manual[k][1]] } })
                  }
                />{' '}
                <input
                  className="fsx-input fsx-input-num"
                  aria-label={`${labels[k]} maximum`}
                  placeholder="max"
                  value={f.manual[k][1]}
                  onChange={(e) =>
                    setF({ ...f, manual: { ...f.manual, [k]: [f.manual[k][0], e.target.value] } })
                  }
                />
              </span>
            </div>
          ))}
          <FieldError text={err.manual} />
          <p className="fsx-hint">Leave a pair empty to leave that parameter unconstrained.</p>
        </>
      )}
    </div>
  )
}
