import type { Engine } from '@flowstate/engine'
import {
  type GroupDoc,
  newId,
  populationPath,
  type SampleDoc,
  type WorkspaceDoc,
} from '@flowstate/state'
import { useMemo, useRef, useState } from 'react'
import { Modal } from '../../design-system/components'
import { askConfirm } from '../../design-system/confirm'
import { downloadBlob } from '../../export/download'
import { paramLabel } from './lib'
import {
  type AppliedPreset,
  applyPreset,
  capturePreset,
  type GatingPreset,
  matchChannels,
  parsePreset,
  presetChannelsOf,
  presetFileName,
  presetGates,
  sameName,
  usePresets,
} from './presets'

/** "Save gating strategy…": name the strategy and the marker on each channel it uses. */
export function SavePresetDialog({
  engine,
  engineId,
  doc,
  sample,
  group,
  selGate,
  onSaved,
  onClose,
}: {
  engine: Engine | null
  engineId: string | null
  doc: WorkspaceDoc
  sample: SampleDoc
  group: GroupDoc
  selGate: string | null
  onSaved: (p: GatingPreset) => void
  onClose: () => void
}) {
  const presets = usePresets((s) => s.presets)
  const save = usePresets((s) => s.save)
  const [name, setName] = useState('')
  const [onlySel, setOnlySel] = useState(false)
  const top = onlySel && selGate ? selGate : null
  const { gates, dropped } = useMemo(() => presetGates(group, sample, top), [group, sample, top])
  const channels = useMemo(() => presetChannelsOf(gates, sample), [gates, sample])
  const [markers, setMarkers] = useState<Record<string, string>>({})
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const selName = selGate ? group.gates[selGate]?.name : undefined

  const submit = async () => {
    const n = name.trim()
    if (!n) return setErr('Give the strategy a name, for example “Tregs”.')
    if (gates.length === 0) return setErr('There are no gates to save.')
    if (channels.some((c) => !(markers[c.param] ?? c.marker).trim()))
      return setErr('Every channel needs a marker name.')
    const existing = presets.find((p) => sameName(p.name, n))
    if (
      existing &&
      !(await askConfirm({
        title: `Replace the preset “${existing.name}”?`,
        message: 'The saved preset with this name is replaced by this gating strategy.',
        confirmLabel: 'Replace',
        danger: true,
      }))
    )
      return
    setBusy(true)
    try {
      const p = await capturePreset({
        engine,
        engineId,
        doc,
        sample,
        group,
        name: n,
        top,
        markers,
        makeId: newId,
      })
      save(p)
      onSaved(p)
    } catch (e) {
      setErr(`Couldn't save the preset: ${e instanceof Error ? e.message : String(e)}`)
      setBusy(false)
    }
  }

  return (
    <Modal title="Save gating strategy" onClose={onClose} testId="preset-save" wide>
      <form
        className="fs-preset"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <label className="fs-preset-name">
          <span>Name</span>
          <input
            type="text"
            value={name}
            placeholder="e.g. Tregs"
            data-autofocus
            data-testid="preset-name"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.stopPropagation()}
          />
        </label>
        {selGate && selName && (
          <fieldset className="fs-preset-scope">
            <label>
              <input type="radio" checked={!onlySel} onChange={() => setOnlySel(false)} /> The whole
              gating tree of {group.name}
            </label>
            <label>
              <input type="radio" checked={onlySel} onChange={() => setOnlySel(true)} /> Only{' '}
              {selName} and the populations inside it
            </label>
          </fieldset>
        )}
        <p className="fs-hint">
          {gates.length} gate{gates.length === 1 ? '' : 's'}:{' '}
          {gates
            .slice(0, 8)
            .map((g) => g.name)
            .join(', ')}
          {gates.length > 8 ? ', …' : ''}. Name the marker each channel measures, so the preset can
          be matched to the channels of another experiment.
        </p>
        {channels.length > 0 && (
          <table className="fs-preset-table">
            <thead>
              <tr>
                <th scope="col">Channel</th>
                <th scope="col">Marker</th>
              </tr>
            </thead>
            <tbody>
              {channels.map((c) => (
                <tr key={c.param}>
                  <td>{paramLabel({ name: c.param, stain: c.stain })}</td>
                  <td>
                    <input
                      type="text"
                      aria-label={`Marker on ${c.param}`}
                      data-testid={`preset-marker-${c.param}`}
                      value={markers[c.param] ?? c.marker}
                      onChange={(e) => setMarkers({ ...markers, [c.param]: e.target.value })}
                      onKeyDown={(e) => e.stopPropagation()}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {dropped.length > 0 && (
          <p className="fs-hint">Not saved (made from analysis results): {dropped.join(', ')}.</p>
        )}
        {!engineId && (
          <p className="fs-hint fs-g-warnhint">
            This sample is not loaded, so the preset cannot record its data for matching brightness
            later. Load the sample first for the best results.
          </p>
        )}
        {err && (
          <p className="fs-g-error" role="alert">
            {err}
          </p>
        )}
        <div className="fs-modal-actions">
          <span className="fs-g-spacer" />
          <button type="button" className="fsx-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="fsx-btn fsx-btn-primary"
            disabled={busy}
            data-testid="preset-save-confirm"
          >
            {busy ? 'Saving…' : 'Save preset'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

const LEAVE_OUT = '\u0000leave-out'

const statusText = (c: AppliedPreset['channels'][number]): string => {
  switch (c.status) {
    case 'moved':
      return `moved: ${c.factor >= 1 ? 'brighter' : 'dimmer'} here (×${c.factor.toFixed(2)})`
    case 'unchanged':
      return 'already lined up, not moved'
    case 'no-match':
      return `not moved: the data look different here (similarity ${(c.quality ?? 0).toFixed(2)}), check this gate`
    default:
      return 'not checked'
  }
}

/** "Apply gating preset…": pick a preset, match its markers to channels here, add its gates. */
export function ApplyPresetDialog({
  engine,
  engineId,
  doc,
  sample,
  group,
  initialParent,
  onApply,
  onClose,
}: {
  engine: Engine | null
  engineId: string | null
  doc: WorkspaceDoc
  sample: SampleDoc
  group: GroupDoc
  initialParent: string | null
  onApply: (r: AppliedPreset, p: GatingPreset) => void
  onClose: () => void
}) {
  const presets = usePresets((s) => s.presets)
  const save = usePresets((s) => s.save)
  const remove = usePresets((s) => s.remove)
  const [chosen, setChosen] = useState<string | null>(presets[0]?.id ?? null)
  const preset = presets.find((p) => p.id === chosen) ?? null
  const [mapping, setMapping] = useState<Record<string, string | null>>(() =>
    preset ? matchChannels(preset.channels, sample.params) : {},
  )
  const [leftOut, setLeftOut] = useState<Set<string>>(new Set())
  const [parent, setParent] = useState<string | null>(initialParent)
  const [adjust, setAdjust] = useState(true)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [report, setReport] = useState<AppliedPreset | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const choose = (p: GatingPreset | null) => {
    setChosen(p?.id ?? null)
    setMapping(p ? matchChannels(p.channels, sample.params) : {})
    setLeftOut(new Set())
    setErr(null)
  }
  const params = sample.params.filter((p) => p.kind !== 'other')
  const used = new Map<string, number>()
  if (preset)
    for (const c of preset.channels) {
      const t = mapping[c.param]
      if (t && !leftOut.has(c.param)) used.set(t, (used.get(t) ?? 0) + 1)
    }
  const unset = preset?.channels.filter((c) => !mapping[c.param] && !leftOut.has(c.param)) ?? []
  const twice = [...used].filter(([, n]) => n > 1).map(([t]) => t)

  const importFile = async (file: File) => {
    try {
      const p = parsePreset(await file.text(), newId)
      const existing = presets.find((q) => sameName(q.name, p.name))
      if (
        existing &&
        !(await askConfirm({
          title: `Replace the preset “${existing.name}”?`,
          message: 'A preset with this name is already saved; the imported one replaces it.',
          confirmLabel: 'Replace',
          danger: true,
        }))
      )
        return
      save(p)
      choose(p)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
  }
  const del = async (p: GatingPreset) => {
    const ok = await askConfirm({
      title: `Delete the preset “${p.name}”?`,
      message: 'Gates already made from it stay. Export it first to keep a copy.',
      confirmLabel: 'Delete',
      danger: true,
    })
    if (!ok) return
    remove(p.id)
    if (chosen === p.id) choose(presets.find((q) => q.id !== p.id) ?? null)
  }

  const submit = async () => {
    if (!preset) return
    if (unset.length)
      return setErr(
        `Choose a channel for ${unset.map((c) => c.marker).join(', ')}, or leave ${unset.length === 1 ? 'it' : 'them'} out.`,
      )
    if (twice.length) return setErr(`${twice.join(', ')} is chosen for two markers.`)
    setBusy(true)
    setErr(null)
    try {
      const m = Object.fromEntries(
        preset.channels.map((c) => [
          c.param,
          leftOut.has(c.param) ? null : (mapping[c.param] ?? null),
        ]),
      )
      const r = await applyPreset({
        engine,
        engineId,
        doc,
        sample,
        group,
        preset,
        mapping: m,
        parent,
        adjust: adjust && !!engineId,
        makeId: newId,
      })
      if (r.gates.length === 0) {
        setBusy(false)
        return setErr('No gates left to add: every gate uses a marker that is left out.')
      }
      onApply(r, preset)
      setReport(r)
    } catch (e) {
      setErr(`Couldn't apply the preset: ${e instanceof Error ? e.message : String(e)}`)
    }
    setBusy(false)
  }

  if (report && preset) {
    const under = parent ? populationPath(group.gates, parent) : 'All events'
    return (
      <Modal title={`Applied “${preset.name}”`} onClose={onClose} testId="preset-report" wide>
        <div className="fs-preset">
          <p data-testid="preset-report-summary">
            Added {report.gates.length} gate{report.gates.length === 1 ? '' : 's'} to {group.name}{' '}
            under {under}.
          </p>
          {report.channels.length > 0 && (
            <table className="fs-preset-table">
              <thead>
                <tr>
                  <th scope="col">Marker</th>
                  <th scope="col">Channel</th>
                  <th scope="col">Gates</th>
                </tr>
              </thead>
              <tbody>
                {report.channels.map((c) => (
                  <tr key={c.marker} data-status={c.status}>
                    <td>{c.marker}</td>
                    <td>{c.target}</td>
                    <td className={c.status === 'no-match' ? 'fs-g-warnhint' : undefined}>
                      {statusText(c)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {report.dropped.length > 0 && (
            <p className="fs-hint">Left out: {report.dropped.join(', ')}.</p>
          )}
          <p className="fs-hint">
            Gates were matched to {sample.name}. Look through each gate on a few samples and drag to
            fine-tune; Undo removes the whole preset in one step.
          </p>
          <div className="fs-modal-actions">
            <span className="fs-g-spacer" />
            <button
              type="button"
              className="fsx-btn fsx-btn-primary"
              data-autofocus
              onClick={onClose}
            >
              Done
            </button>
          </div>
        </div>
      </Modal>
    )
  }

  const gateList = group.gateOrder.flatMap((id) => {
    const g = group.gates[id]
    return g ? [{ id, path: populationPath(group.gates, id) }] : []
  })

  return (
    <Modal title="Apply gating preset" onClose={onClose} testId="preset-apply" wide>
      <form
        className="fs-preset"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        {presets.length === 0 ? (
          <p className="fs-hint">
            No saved presets yet. Gate a sample, then use “Save gating strategy…” under the
            population tree, or import a preset file.
          </p>
        ) : (
          <ul className="fs-preset-list" aria-label="Saved presets">
            {presets.map((p) => (
              <li key={p.id} aria-current={p.id === chosen ? 'true' : undefined}>
                <label>
                  <input
                    type="radio"
                    name="preset"
                    checked={p.id === chosen}
                    onChange={() => choose(p)}
                    data-testid={`preset-pick-${p.name}`}
                  />
                  <span className="fs-preset-title">{p.name}</span>
                  <span className="fs-g-dim">
                    {p.gates.length} gate{p.gates.length === 1 ? '' : 's'} ·{' '}
                    {p.channels.map((c) => c.marker).join(', ')}
                  </span>
                </label>
                <button
                  type="button"
                  className="fs-g-textbtn"
                  title={`Save ${p.name} as a file to share or back up`}
                  onClick={() =>
                    downloadBlob(
                      presetFileName(p),
                      new Blob([JSON.stringify(p, null, 1)], { type: 'application/json' }),
                    )
                  }
                >
                  Export
                </button>
                <button
                  type="button"
                  className="fs-g-textbtn"
                  title={`Delete ${p.name}`}
                  onClick={() => void del(p)}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
        <div>
          <button type="button" className="fs-g-textbtn" onClick={() => fileRef.current?.click()}>
            Import preset file…
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            hidden
            data-testid="preset-import"
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) void importFile(f)
            }}
          />
        </div>
        {preset && (
          <>
            <table className="fs-preset-table">
              <thead>
                <tr>
                  <th scope="col">Marker</th>
                  <th scope="col">Saved on</th>
                  <th scope="col">Channel here</th>
                </tr>
              </thead>
              <tbody>
                {preset.channels.map((c) => {
                  const v = leftOut.has(c.param) ? LEAVE_OUT : (mapping[c.param] ?? '')
                  const bad = !v || (v !== LEAVE_OUT && twice.includes(v))
                  return (
                    <tr key={c.param}>
                      <td>{c.marker}</td>
                      <td className="fs-g-dim">{paramLabel({ name: c.param, stain: c.stain })}</td>
                      <td>
                        <select
                          aria-label={`Channel for ${c.marker}`}
                          data-testid={`preset-map-${c.marker}`}
                          aria-invalid={bad || undefined}
                          value={v}
                          onChange={(e) => {
                            const t = e.target.value
                            const lo = new Set(leftOut)
                            if (t === LEAVE_OUT) lo.add(c.param)
                            else lo.delete(c.param)
                            setLeftOut(lo)
                            setMapping({
                              ...mapping,
                              [c.param]: t && t !== LEAVE_OUT ? t : null,
                            })
                          }}
                        >
                          <option value="">Choose a channel…</option>
                          {params.map((p) => (
                            <option key={p.name} value={p.name}>
                              {paramLabel(p)}
                            </option>
                          ))}
                          <option value={LEAVE_OUT}>Leave out (skip its gates)</option>
                        </select>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <label className="fs-preset-name">
              <span>Add under</span>
              <select
                value={parent ?? ''}
                data-testid="preset-parent"
                onChange={(e) => setParent(e.target.value || null)}
              >
                <option value="">All events</option>
                {gateList.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.path}
                  </option>
                ))}
              </select>
            </label>
            <label className="fs-preset-check">
              <input
                type="checkbox"
                checked={adjust && !!engineId}
                disabled={!engineId}
                data-testid="preset-adjust"
                onChange={(e) => setAdjust(e.target.checked)}
              />
              <span>
                Move gates to follow this data (voltage or brightness differences), matched on{' '}
                {sample.name}
                {!engineId && ' (load the sample to use this)'}
              </span>
            </label>
          </>
        )}
        {err && (
          <p className="fs-g-error" role="alert">
            {err}
          </p>
        )}
        <div className="fs-modal-actions">
          <span className="fs-hint">Adds to every sample in {group.name}.</span>
          <span className="fs-g-spacer" />
          <button type="button" className="fsx-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="fsx-btn fsx-btn-primary"
            disabled={!preset || busy}
            data-testid="preset-apply-confirm"
          >
            {busy ? 'Applying…' : 'Apply preset'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
