import type { Engine } from '@flowstate/engine'
import {
  descendants,
  type GroupDoc,
  newId,
  populationPath,
  type SampleDoc,
  type WorkspaceDoc,
} from '@flowstate/state'
import { useSetAtom } from 'jotai'
import { useMemo, useRef, useState } from 'react'
import { Modal } from '../../design-system/components'
import { askConfirm } from '../../design-system/confirm'
import { downloadBlob } from '../../export/download'
import { viewAtom } from '../../shell/atoms'
import { paramLabel } from './lib'
import {
  type AppliedPreset,
  applyPreset,
  type ChannelReport,
  capturePreset,
  compWarning,
  existingPresetGates,
  type GatingPreset,
  matchChannels,
  missingChannels,
  parsePreset,
  presetChannelsOf,
  presetFileName,
  presetGates,
  type SampleReport,
  sameName,
  usePresets,
} from './presets'

/** The group as if `roots` and everything under them were not there. */
function withoutGates(group: GroupDoc, roots: string[]): GroupDoc {
  const gone = new Set<string>()
  for (const r of roots) for (const id of [r, ...descendants(group.gates, r)]) gone.add(id)
  return {
    ...group,
    gates: Object.fromEntries(Object.entries(group.gates).filter(([id]) => !gone.has(id))),
    gateOrder: group.gateOrder.filter((id) => !gone.has(id)),
  }
}

/** "Save as gating preset…": name the preset and the marker on each channel it uses. */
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
  const [useTailored, setUseTailored] = useState(false)
  const top = onlySel && selGate ? selGate : null
  const { gates, dropped } = useMemo(() => presetGates(group, sample, top), [group, sample, top])
  const channels = useMemo(() => presetChannelsOf(gates, sample, doc), [gates, sample, doc])
  const tailoredGates = gates.filter((g) => group.tailored[sample.id]?.[g.id])
  // sample-specific edits the preset leaves out (only this sample's, when its own gates are saved)
  const omitted = useMemo(() => {
    const ids = new Set(gates.map((g) => g.id))
    const names = new Set<string>()
    const samples = new Set<string>()
    for (const [sid, mine] of Object.entries(group.tailored))
      for (const gid of Object.keys(mine))
        if (ids.has(gid) && !(useTailored && sid === sample.id)) {
          names.add(gid)
          samples.add(sid)
        }
    return { gates: names.size, samples: samples.size }
  }, [gates, group.tailored, sample.id, useTailored])
  const [markers, setMarkers] = useState<Record<string, string>>({})
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const selName = selGate ? group.gates[selGate]?.name : undefined

  const submit = async () => {
    const n = name.trim()
    if (!n) return setErr('Give the strategy a name, for example “Tregs”.')
    if (gates.length === 0) return setErr('There are no gates to save.')
    const marker = (c: { param: string; marker: string }) => (markers[c.param] ?? c.marker).trim()
    const blank = channels.find((c) => !marker(c))
    if (blank) return setErr(`${blank.param} needs a marker name.`)
    const seen = new Map<string, string>()
    for (const c of channels) {
      const other = seen.get(marker(c).toLowerCase())
      if (other) return setErr(`${other} and ${c.param} have the same marker (${marker(c)}).`)
      seen.set(marker(c).toLowerCase(), c.param)
    }
    const existing = presets.find((p) => sameName(p.name, n))
    if (
      existing &&
      !(await askConfirm({
        title: `Replace the preset “${existing.name}”?`,
        message: 'The saved preset with this name is replaced by this gating.',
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
        tailored: useTailored && tailoredGates.length > 0,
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
    <Modal title="Save gating preset" onClose={onClose} testId="preset-save" wide>
      <form
        className="fs-preset"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div className="fs-preset-body">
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
                <input type="radio" checked={!onlySel} onChange={() => setOnlySel(false)} /> The
                whole gating tree of {group.name}
              </label>
              <label>
                <input type="radio" checked={onlySel} onChange={() => setOnlySel(true)} /> Only{' '}
                {selName} and the populations inside it
              </label>
            </fieldset>
          )}
          {tailoredGates.length > 0 && (
            <fieldset className="fs-preset-scope" data-testid="preset-tailored">
              <legend>
                {tailoredGates.map((g) => g.name).join(', ')}{' '}
                {tailoredGates.length === 1 ? 'is' : 'are'} edited for {sample.name} only. Save the
                group gates or this sample's edited gates?
              </legend>
              <label>
                <input
                  type="radio"
                  checked={!useTailored}
                  data-testid="preset-tailored-group"
                  onChange={() => setUseTailored(false)}
                />{' '}
                The group gates (shared by every sample)
              </label>
              <label>
                <input
                  type="radio"
                  checked={useTailored}
                  data-testid="preset-tailored-sample"
                  onChange={() => setUseTailored(true)}
                />{' '}
                This sample's edited gates
              </label>
            </fieldset>
          )}
          {omitted.samples > 0 && (
            <p className="fs-preset-warn" role="note" data-testid="preset-omitted">
              Not included: sample-specific edits to {omitted.gates} gate
              {omitted.gates === 1 ? '' : 's'} on {omitted.samples} sample
              {omitted.samples === 1 ? '' : 's'}. The preset holds the group gates only.
            </p>
          )}
          <p className="fs-hint">
            {gates.length} gate{gates.length === 1 ? '' : 's'}:{' '}
            {gates
              .slice(0, 8)
              .map((g) => g.name)
              .join(', ')}
            {gates.length > 8 ? ', …' : ''}. Name the marker each channel measures, so the preset
            can be matched to the channels of another experiment.
          </p>
          {channels.length > 0 && (
            <table className="fs-preset-table">
              <thead>
                <tr>
                  <th scope="col">Channel</th>
                  <th scope="col">Marker</th>
                  <th scope="col">Compensation</th>
                </tr>
              </thead>
              <tbody>
                {channels.map((c) => (
                  <tr key={c.param}>
                    <td
                      className="fs-preset-ell"
                      title={paramLabel({ name: c.param, stain: c.stain })}
                    >
                      {paramLabel({ name: c.param, stain: c.stain })}
                    </td>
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
                    <td className="fs-g-dim fs-preset-ell">
                      {c.comp ? (c.comp.on ? (c.comp.name ?? 'compensated') : 'none') : '—'}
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
              This sample is not loaded, so the preset cannot record its data for matching
              brightness later. Load the sample first for the best results.
            </p>
          )}
          {err && (
            <p className="fs-g-error" role="alert">
              {err}
            </p>
          )}
        </div>
        <div className="fs-modal-actions fs-preset-foot">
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

const statusText = (c: ChannelReport): string => {
  const match = c.quality !== null ? `, match ${c.quality.toFixed(2)}` : ''
  switch (c.status) {
    case 'moved':
      return `moved: ${c.factor >= 1 ? 'brighter' : 'dimmer'} here (×${c.factor.toFixed(2)}${match})`
    case 'unchanged':
      return `already lined up, not moved${match}`
    case 'unclear':
      return `unclear: check this gate (${c.note ?? 'no clear answer'})`
    case 'left-out':
      return 'left out'
    default:
      return `not checked: ${c.note ?? 'no data to compare'}`
  }
}

/** Warnings with the same text, listed once with all their markers. */
const grouped = (rows: { marker: string; text: string }[]): { markers: string; text: string }[] => {
  const by = new Map<string, string[]>()
  for (const r of rows) by.set(r.text, [...(by.get(r.text) ?? []), r.marker])
  return [...by].map(([text, m]) => ({ markers: m.join(', '), text }))
}

const sampleText = (s: SampleReport): string => {
  switch (s.status) {
    case 'matched':
      return `gates matched on this sample${s.detail ? `; ${s.detail}` : ''}`
    case 'ok':
      return s.detail ?? 'gates added'
    case 'compensation':
      return `gates added; ${s.detail ?? 'compensation differs'}`
    case 'lacks':
      return `lacks ${s.detail ?? 'a channel'}`
    default:
      return `no gates added: ${s.detail ?? 'left out'}`
  }
}

type Lack = 'anyway' | 'tailored' | 'leave'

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
  const lastId = usePresets((s) => s.lastId)
  const save = usePresets((s) => s.save)
  const remove = usePresets((s) => s.remove)
  const rename = usePresets((s) => s.rename)
  const markUsed = usePresets((s) => s.markUsed)
  const setView = useSetAtom(viewAtom)
  const [chosen, setChosen] = useState<string | null>(
    (presets.find((p) => p.id === lastId) ?? presets[0])?.id ?? null,
  )
  const preset = presets.find((p) => p.id === chosen) ?? null
  const [mapping, setMapping] = useState<Record<string, string | null>>(() =>
    preset ? matchChannels(preset.channels, sample.params) : {},
  )
  const [leftOut, setLeftOut] = useState<Set<string>>(new Set())
  const [parent, setParent] = useState<string | null>(initialParent)
  // off by default: a validated template applies exactly as saved unless gates are asked to move
  const [adjust, setAdjust] = useState(false)
  const [lack, setLack] = useState<Lack>('anyway')
  const [err, setErr] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [report, setReport] = useState<{
    r: AppliedPreset
    groupName: string
    under: string
  } | null>(null)
  const [dupes, setDupes] = useState<{ names: string[]; roots: string[] } | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const choose = (p: GatingPreset | null) => {
    setChosen(p?.id ?? null)
    setMapping(p ? matchChannels(p.channels, sample.params) : {})
    setLeftOut(new Set())
    setLack('anyway')
    setErr(null)
    setInfo(null)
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
  const effective = useMemo(
    () =>
      Object.fromEntries(
        (preset?.channels ?? []).map((c) => [
          c.param,
          leftOut.has(c.param) ? null : (mapping[c.param] ?? null),
        ]),
      ) as Record<string, string | null>,
    [preset, mapping, leftOut],
  )
  // Every sample of the group: the channels it lacks, and compensation that differs from the preset's.
  const others = useMemo(
    () =>
      Object.values(doc.samples)
        .filter((s) => s.groupId === group.id)
        .map((s) => ({
          sample: s,
          lacks: missingChannels(s, effective),
          comp: (preset?.channels ?? []).flatMap((c) => {
            const t = effective[c.param]
            const w = t && s.id !== sample.id ? compWarning(doc, s, c, t) : null
            return w ? [w] : []
          }),
        })),
    [doc, group.id, effective, preset, sample.id],
  )
  const lacking = others.filter((o) => o.lacks.length > 0)
  const compWarnings = grouped(
    (preset?.channels ?? []).flatMap((c) => {
      const t = effective[c.param]
      const w = t ? compWarning(doc, sample, c, t) : null
      return w ? [{ marker: c.marker, text: w }] : []
    }),
  )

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
  const commitRename = () => {
    if (!renaming) return
    const n = renaming.text.trim()
    const p = presets.find((q) => q.id === renaming.id)
    if (!p || n === p.name) return setRenaming(null)
    if (!n) return setErr('A preset needs a name.')
    if (presets.some((q) => q.id !== p.id && sameName(q.name, n)))
      return setErr(`There is already a preset called “${n}”.`)
    rename(p.id, n)
    setRenaming(null)
    setErr(null)
  }
  const update = async (p: GatingPreset) => {
    const { gates } = presetGates(group, sample, null)
    if (gates.length === 0) return setErr(`There are no gates in ${group.name} to save.`)
    const ok = await askConfirm({
      title: `Update “${p.name}” from the current gating tree?`,
      message: `The gates of the preset are replaced by the ${gates.length} gate${gates.length === 1 ? '' : 's'} now in ${group.name}, with their data from ${sample.name}.`,
      confirmLabel: 'Update',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    try {
      const markers = Object.fromEntries(p.channels.map((c) => [c.param, c.marker]))
      const np = await capturePreset({
        engine,
        engineId,
        doc,
        sample,
        group,
        name: p.name,
        top: null,
        markers,
        makeId: () => p.id,
      })
      save(np)
      choose(np)
      setInfo(`Updated “${np.name}” from the current gating tree (${np.gates.length} gates).`)
    } catch (e) {
      setErr(`Couldn't update the preset: ${e instanceof Error ? e.message : String(e)}`)
    }
    setBusy(false)
  }

  const submit = async (choice?: 'replace' | 'copies') => {
    if (!preset) return
    if (unset.length)
      return setErr(
        `Choose a channel for ${unset.map((c) => c.marker).join(', ')}, or leave ${unset.length === 1 ? 'it' : 'them'} out.`,
      )
    if (twice.length) return setErr(`${twice.join(', ')} is chosen for two markers.`)
    // The same gates (names under the same parent) are already there: ask before doubling them.
    const same =
      lacking.length > 0 && lack === 'tailored'
        ? { names: [], roots: [] }
        : existingPresetGates(preset, group.gates, parent)
    if (same.names.length > 0 && !choice) return setDupes(same)
    setDupes(null)
    setBusy(true)
    setErr(null)
    try {
      const only = lacking.length > 0 && lack === 'tailored'
      const plan: AppliedPreset['plan'] =
        lacking.length > 0 && lack !== 'anyway'
          ? lack === 'tailored'
            ? { group: { id: newId(), name: sample.name }, move: [sample.id] }
            : {
                group: { id: newId(), name: `${group.name} (not gated)` },
                move: lacking.map((o) => o.sample.id),
              }
          : undefined
      // "Only this sample" gates a new group holding just that sample, so the gates start at its root.
      const target: GroupDoc = only
        ? {
            ...group,
            id: plan?.group.id ?? group.id,
            name: sample.name,
            gates: {},
            gateOrder: [],
            views: {},
            tailored: {},
          }
        : choice === 'replace'
          ? withoutGates(group, same.roots)
          : group
      const r = await applyPreset({
        engine,
        engineId,
        doc,
        sample,
        group: target,
        preset,
        mapping: effective,
        parent: only ? null : parent,
        adjust: adjust && !!engineId,
        makeId: newId,
      })
      if (r.gates.length === 0) {
        setBusy(false)
        return setErr('No gates left to add: every gate uses a marker that is left out.')
      }
      const names = new Map(lacking.map((o) => [o.sample.id, o.lacks]))
      r.plan = plan
      if (choice === 'replace' && !only) r.replaces = same.roots
      r.samples = others.map(({ sample: s, comp }): SampleReport => {
        if (s.id === sample.id)
          return {
            id: s.id,
            name: s.name,
            status: 'matched',
            ...(comp.length ? { detail: comp.join(' ') } : {}),
          }
        const missing = names.get(s.id)
        if (missing && lack === 'anyway')
          return { id: s.id, name: s.name, status: 'lacks', detail: missing.join(', ') }
        if (missing)
          return {
            id: s.id,
            name: s.name,
            status: 'left-out',
            detail:
              lack === 'tailored'
                ? `lacks ${missing.join(', ')}; the gates were added for ${sample.name} only`
                : `lacks ${missing.join(', ')}; moved to ${plan?.group.name ?? 'another group'}`,
          }
        if (only)
          return {
            id: s.id,
            name: s.name,
            status: 'left-out',
            detail: `the gates were added for ${sample.name} only`,
          }
        return comp.length
          ? { id: s.id, name: s.name, status: 'compensation', detail: comp.join(' ') }
          : { id: s.id, name: s.name, status: 'ok' }
      })
      markUsed(preset.id)
      onApply(r, preset)
      setReport({
        r,
        groupName: only ? sample.name : group.name,
        under: !only && parent ? populationPath(group.gates, parent) : 'All events',
      })
    } catch (e) {
      setErr(`Couldn't apply the preset: ${e instanceof Error ? e.message : String(e)}`)
    }
    setBusy(false)
  }

  if (dupes && preset)
    return (
      <Modal title="These gates already exist" onClose={onClose} testId="preset-dupes">
        <div className="fs-preset">
          <div className="fs-preset-body">
            <p data-testid="preset-dupes-text">
              These gates already exist in {group.name}: {dupes.names.slice(0, 8).join(', ')}
              {dupes.names.length > 8 ? `, and ${dupes.names.length - 8} more` : ''}.
            </p>
            <p className="fs-hint">
              Replace them removes the existing ones (with the gates inside them) and adds the
              preset's. Add as copies keeps both.
            </p>
          </div>
          <div className="fs-modal-actions fs-preset-foot">
            <button type="button" className="fsx-btn" onClick={() => setDupes(null)}>
              Cancel
            </button>
            <span className="fs-g-spacer" />
            <button type="button" className="fsx-btn" onClick={() => void submit('copies')}>
              Add as copies
            </button>
            <button
              type="button"
              className="fsx-btn fsx-btn-primary"
              data-autofocus
              onClick={() => void submit('replace')}
            >
              Replace them
            </button>
          </div>
        </div>
      </Modal>
    )

  if (report && preset) {
    const { r } = report
    const comps = r.channels.filter((c) => c.comp)
    const showSamples = r.samples.length > 1 || r.samples.some((s) => s.status !== 'matched')
    return (
      <Modal title={`Applied “${preset.name}”`} onClose={onClose} testId="preset-report" wide>
        <div className="fs-preset">
          <div className="fs-preset-body">
            <p data-testid="preset-report-summary">
              Added {r.gates.length} gate{r.gates.length === 1 ? '' : 's'} to {report.groupName}{' '}
              under {report.under}.
            </p>
            {r.channels.length > 0 && (
              <table className="fs-preset-table">
                <thead>
                  <tr>
                    <th scope="col">Marker</th>
                    <th scope="col">Channel</th>
                    <th scope="col">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {r.channels.map((c) => (
                    <tr key={c.marker} data-status={c.status}>
                      <td>{c.marker}</td>
                      <td>{c.target || '—'}</td>
                      <td className={c.status === 'unclear' ? 'fs-g-warnhint' : undefined}>
                        {statusText(c)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {grouped(comps.map((c) => ({ marker: c.marker, text: c.comp as string }))).map((w) => (
              <p key={w.text} className="fs-hint fs-g-warnhint" data-testid="preset-report-comp">
                {w.markers}: {w.text}
              </p>
            ))}
            {r.dropped.length > 0 && (
              <ul className="fs-hint fs-preset-left" data-testid="preset-report-left">
                {r.dropped.map((d) => (
                  <li key={d.name}>
                    Left out: {d.name} ({d.why})
                  </li>
                ))}
              </ul>
            )}
            {showSamples && (
              <table className="fs-preset-table" data-testid="preset-report-samples">
                <thead>
                  <tr>
                    <th scope="col">Sample</th>
                    <th scope="col">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {r.samples.map((s) => (
                    <tr key={s.id} data-status={s.status}>
                      <td className="fs-preset-ell" title={s.name}>
                        {s.name}
                      </td>
                      <td
                        className={
                          s.status === 'left-out' || s.status === 'compensation'
                            ? 'fs-g-warnhint'
                            : undefined
                        }
                      >
                        {sampleText(s)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="fs-hint">
              Gates were matched to {sample.name}. Look through each gate on a few samples and drag
              to fine-tune; Undo removes the whole preset in one step.
            </p>
          </div>
          <div className="fs-modal-actions fs-preset-foot">
            {comps.length > 0 && (
              <button
                type="button"
                className="fsx-btn"
                onClick={() => {
                  setView('compensation')
                  onClose()
                }}
              >
                Open Compensation
              </button>
            )}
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
        <div className="fs-preset-body">
          {presets.length === 0 ? (
            <p className="fs-hint">
              No saved presets yet. Gate a sample, then use “Save as gating preset…” under the
              population tree, or import a preset file.
            </p>
          ) : (
            <ul className="fs-preset-list" aria-label="Saved presets">
              {presets.map((p) => (
                <li key={p.id} aria-current={p.id === chosen ? 'true' : undefined}>
                  {renaming?.id === p.id ? (
                    <input
                      type="text"
                      className="fs-preset-rename"
                      aria-label={`New name for ${p.name}`}
                      data-testid="preset-rename-input"
                      value={renaming.text}
                      // biome-ignore lint/a11y/noAutofocus: the field replaces the name the user clicked
                      autoFocus
                      onChange={(e) => setRenaming({ id: p.id, text: e.target.value })}
                      onBlur={commitRename}
                      onKeyDown={(e) => {
                        e.stopPropagation()
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          commitRename()
                        } else if (e.key === 'Escape') {
                          e.preventDefault()
                          setRenaming(null)
                        }
                      }}
                    />
                  ) : (
                    <label title={p.name}>
                      <input
                        type="radio"
                        name="preset"
                        checked={p.id === chosen}
                        onChange={() => choose(p)}
                        data-testid={`preset-pick-${p.name}`}
                      />
                      <span className="fs-preset-title">{p.name}</span>
                      <span className="fs-g-dim fs-preset-sub">
                        {p.gates.length} gate{p.gates.length === 1 ? '' : 's'} ·{' '}
                        {p.channels.map((c) => c.marker).join(', ')}
                      </span>
                    </label>
                  )}
                  <button
                    type="button"
                    className="fs-g-textbtn"
                    title={`Rename ${p.name}`}
                    data-testid={`preset-rename-${p.name}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setRenaming({ id: p.id, text: p.name })}
                  >
                    Rename
                  </button>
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
          <div className="fs-preset-row">
            <button type="button" className="fs-g-textbtn" onClick={() => fileRef.current?.click()}>
              Import preset file…
            </button>
            {preset && (
              <button
                type="button"
                className="fs-g-textbtn"
                data-testid="preset-update"
                title={`Replace the gates of ${preset.name} with the gates now in ${group.name}`}
                disabled={busy}
                onClick={() => void update(preset)}
              >
                Update “{preset.name.length > 24 ? `${preset.name.slice(0, 23)}…` : preset.name}”
                from current tree
              </button>
            )}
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
          {info && (
            <p className="fs-hint" role="status" data-testid="preset-info">
              {info}
            </p>
          )}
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
                        <td className="fs-preset-ell" title={c.marker}>
                          {c.marker}
                        </td>
                        <td
                          className="fs-g-dim fs-preset-ell"
                          title={paramLabel({ name: c.param, stain: c.stain })}
                        >
                          {paramLabel({ name: c.param, stain: c.stain })}
                        </td>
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
                              setLack('anyway')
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
                  disabled={lacking.length > 0 && lack === 'tailored'}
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
              {compWarnings.length > 0 && (
                <div className="fs-preset-warn" role="note" data-testid="preset-comp-warning">
                  {compWarnings.map((w) => (
                    <p key={w.text}>
                      {w.markers}: {w.text}
                    </p>
                  ))}
                  <button
                    type="button"
                    className="fs-g-textbtn"
                    onClick={() => {
                      setView('compensation')
                      onClose()
                    }}
                  >
                    Open Compensation
                  </button>
                </div>
              )}
              {lacking.length > 0 && (
                <fieldset className="fs-preset-warn" data-testid="preset-lacking">
                  <legend>
                    {lacking.length === 1 ? '1 sample' : `${lacking.length} samples`} in{' '}
                    {group.name} lack a mapped channel, so these gates would count nothing there:
                  </legend>
                  <ul>
                    {lacking.map((o) => (
                      <li key={o.sample.id} title={o.sample.name}>
                        {o.sample.name}: missing {o.lacks.join(', ')}
                      </li>
                    ))}
                  </ul>
                  <label>
                    <input
                      type="radio"
                      name="lack"
                      checked={lack === 'anyway'}
                      data-testid="preset-lack-anyway"
                      onChange={() => setLack('anyway')}
                    />{' '}
                    Apply anyway: those samples get 0 events in gates that need the missing
                    channels, marked ⚠ in the tree
                  </label>
                  <label>
                    <input
                      type="radio"
                      name="lack"
                      checked={lack === 'leave'}
                      data-testid="preset-lack-leave"
                      onChange={() => setLack('leave')}
                    />{' '}
                    Move {lacking.length === 1 ? '1 sample' : `${lacking.length} samples`} to a new
                    group “{group.name} (not gated)”: their tables and layouts will follow that
                    group
                  </label>
                  <label>
                    <input
                      type="radio"
                      name="lack"
                      checked={lack === 'tailored'}
                      data-testid="preset-lack-tailored"
                      onChange={() => setLack('tailored')}
                    />{' '}
                    Add the gates only for {sample.name} (new one-sample group)
                  </label>
                </fieldset>
              )}
            </>
          )}
          {err && (
            <p className="fs-g-error" role="alert">
              {err}
            </p>
          )}
        </div>
        <div className="fs-modal-actions fs-preset-foot">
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
