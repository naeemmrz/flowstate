import { type CompDoc, newId, type SampleDoc, useWorkspace } from '@flowstate/state'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { Download, FilePlus2, FileUp, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { downloadBytes, pickFiles, safeFileName } from '../../project'
import '../../project/ui.css'
import { selectedSampleAtom } from '../../shell/atoms'
import './compensation.css'
import { ControlsPanel } from './ControlsPanel'
import {
  acquisitionVariants,
  type ChannelFilter,
  type CompMode,
  canApply,
  customMatrices,
  dateName,
  findAcquisitionDoc,
  groupMode,
  groupSamples,
  specKey,
} from './groups'
import { MatrixEditor } from './MatrixEditor'
import { PairPlot } from './PairPlot'
import { detectorNames, identity, parseMatrixText, serializeMatrixCsv } from './spillover'
import {
  compCellAtom,
  compChannelsAtom,
  compEditingAtom,
  compEntryAtom,
  compGroupAtom,
  compSummaryAtom,
  compTabAtom,
  selectedCompAtom,
} from './state'
import { TransformsPanel } from './TransformsPanel'

const MODE_HELP: Record<CompMode, string> = {
  acquisition:
    'Uses the compensation matrix the instrument recorded when these files were acquired. The usual choice when the machine was set up with single-stain controls.',
  none: 'No compensation is applied. Use this when none is needed, for example mass cytometry or data that is already unmixed.',
  edit: 'Start from the acquisition matrix and adjust values. Your first change is saved as a new matrix named “{date} - {group}” and applied to the group; the acquisition matrix itself is never changed.',
}

const CHANNELS: { id: ChannelFilter; label: string; tip: string }[] = [
  { id: 'both', label: 'Both', tip: 'Show Area (-A) and Height (-H) detectors' },
  { id: 'area', label: 'Area', tip: 'Show only Area (-A) detectors' },
  { id: 'height', label: 'Height', tip: 'Show only Height (-H) detectors' },
]

interface Entry {
  key: string
  label: string
  kind: 'acq' | 'doc'
  spec: ReturnType<typeof identity>
  docId: string | null
  /** Samples this matrix applies to (acquisition) or is applied to (document). */
  sampleIds: string[]
}

export function CompensationView() {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const [tab, setTab] = useAtom(compTabAtom)
  const [groupPick, setGroupPick] = useAtom(compGroupAtom)
  const [entryPick, setEntryPick] = useAtom(compEntryAtom)
  const [editing, setEditing] = useAtom(compEditingAtom)
  const [channels, setChannels] = useAtom(compChannelsAtom)
  const selectedSample = useAtomValue(selectedSampleAtom)
  const cell = useAtomValue(compCellAtom)
  const setSelectedComp = useSetAtom(selectedCompAtom)
  const setSummary = useSetAtom(compSummaryAtom)
  const [showControls, setShowControls] = useState(false)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [previewPick, setPreviewPick] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null)

  const groups = doc.groupOrder
    .map((id) => doc.groups[id])
    .filter((g): g is NonNullable<typeof g> => !!g)
    .filter((g) => groupSamples(doc, g.id).length > 0)
  const gid =
    (groupPick && groups.some((g) => g.id === groupPick) ? groupPick : null) ??
    (selectedSample && doc.samples[selectedSample]?.groupId) ??
    groups[0]?.id ??
    null
  const group = gid ? doc.groups[gid] : undefined
  const samples = useMemo(() => (gid ? groupSamples(doc, gid) : []), [doc, gid])
  const variants = useMemo(() => acquisitionVariants(samples), [samples])
  const mode: CompMode = gid && editing[gid] ? 'edit' : groupMode(doc, samples)
  const groupName = group?.name ?? ''

  const entries: Entry[] = useMemo(() => {
    const { used, other } = customMatrices(doc, samples)
    const acq = variants.map<Entry>((v) => ({
      key: `acq:${v.key}`,
      label: `Acquisition - ${groupName}`,
      kind: 'acq',
      spec: v.spec,
      docId: null,
      sampleIds: v.sampleIds,
    }))
    const custom = (list: typeof used, isUsed: boolean) =>
      list.map<Entry>((c) => ({
        key: `doc:${c.id}`,
        label: c.name,
        kind: 'doc',
        spec: c.spec,
        docId: c.id,
        sampleIds: isUsed ? samples.filter((s) => s.compensationId === c.id).map((s) => s.id) : [],
      }))
    return [...custom(used, true), ...acq, ...custom(other, false)]
  }, [doc, samples, variants, groupName])

  const entry =
    entries.find((e) => gid && e.key === entryPick[gid]) ??
    entries.find((e) => e.kind === 'doc' && e.sampleIds.length > 0) ??
    entries[0]
  const entryDoc = entry?.docId ? doc.compensations[entry.docId] : undefined
  // Acquisition-origin documents are never edited in place.
  const protectedEntry = entry?.kind === 'acq' || entryDoc?.origin === 'acquisition'

  const previewSample: SampleDoc | undefined =
    samples.find((s) => s.id === previewPick) ??
    samples.find((s) => s.id === selectedSample) ??
    samples.find((s) => entry?.sampleIds.includes(s.id)) ??
    samples[0]
  // Edited matrices are diffed against the acquisition matrix they were derived from.
  const reference =
    entry?.kind === 'doc'
      ? (samples.find((s) => s.id === previewSample?.id && s.spillover)?.spillover ??
        samples.find((s) => s.spillover)?.spillover ??
        null)
      : null

  useEffect(() => {
    setSelectedComp(entry?.docId ?? null)
    setSummary(
      entry
        ? {
            name: entry.label,
            origin: entry.kind === 'acq' ? 'acquisition' : (entryDoc?.origin ?? 'manual'),
            detectors: entry.spec.detectors.length,
            users: samples.filter((s) => entry.sampleIds.includes(s.id)).map((s) => s.name),
          }
        : null,
    )
  }, [entry, entryDoc, samples, setSelectedComp, setSummary])

  const pickEntry = (key: string) => gid && setEntryPick((m) => ({ ...m, [gid]: key }))
  const setEdit = (on: boolean) => gid && setEditing((m) => ({ ...m, [gid]: on }))

  /** Apply a matrix to samples, creating it in the same undo step when it is new. */
  const assign = (ids: string[], compId: string | null, add?: CompDoc) => {
    const spec = add?.spec ?? (compId ? doc.compensations[compId]?.spec : undefined)
    const ok = ids.filter((id) => {
      const s = doc.samples[id]
      return !!s && (!compId || (!!spec && canApply(spec, s.params)))
    })
    dispatch(
      add
        ? { type: 'assignCompensation', sampleIds: ok, compensationId: compId, add }
        : { type: 'assignCompensation', sampleIds: ok, compensationId: compId },
    )
    return ok.length
  }

  const applyAcquisition = () => {
    let n = 0
    for (const [i, v] of variants.entries()) {
      const existing = findAcquisitionDoc(doc, v.spec)
      if (existing) n += assign(v.sampleIds, existing.id)
      else {
        const id = newId()
        const name = `Acquisition - ${groupName}${variants.length > 1 ? ` (${i + 1})` : ''}`
        n += assign(v.sampleIds, id, { id, name, spec: v.spec, origin: 'acquisition' })
      }
    }
    setEdit(false)
    const skipped = samples.length - n
    setNotice({
      kind: skipped ? 'bad' : 'ok',
      text: `Acquisition matrix applied to ${n} sample${n === 1 ? '' : 's'}${skipped ? `; ${skipped} have no acquisition matrix` : ''}`,
    })
  }

  const applyNone = () => {
    assign(
      samples.map((s) => s.id),
      null,
    )
    setEdit(false)
    setNotice({ kind: 'ok', text: 'Compensation removed from this group' })
  }

  const addDoc = (name: string, spec: ReturnType<typeof identity>, origin: 'manual' | 'import') => {
    const id = newId()
    assign(
      samples.map((s) => s.id),
      id,
      { id, name, spec, origin },
    )
    pickEntry(`doc:${id}`)
    setEdit(true)
    return id
  }

  const freshName = () =>
    dateName(
      groupName,
      Object.values(doc.compensations).map((c) => c.name),
    )

  const onEdit = (spec: ReturnType<typeof identity>, key: string) => {
    if (!entry) return
    if (protectedEntry) {
      const id = newId()
      assign(entry.sampleIds, id, { id, name: freshName(), spec, origin: 'manual' })
      pickEntry(`doc:${id}`)
      setEdit(true)
    } else if (entry.docId) {
      dispatch({ type: 'updateCompensation', id: entry.docId, spec }, `comp:${entry.docId}:${key}`)
    }
  }

  const importText = (text: string, name: string) => {
    const r = parseMatrixText(text)
    if (!r.ok) return setNotice({ kind: 'bad', text: `Could not read matrix: ${r.error}` })
    addDoc(name, r.spec, 'import')
    setNotice({
      kind: 'ok',
      text: `Imported ${r.spec.detectors.length}×${r.spec.detectors.length} matrix`,
    })
  }

  const applyEntry = () => {
    if (!entry) return
    if (entry.kind === 'acq' || entryDoc?.origin === 'acquisition') return applyAcquisition()
    const n = assign(
      samples.map((s) => s.id),
      entry.docId,
    )
    setNotice({ kind: 'ok', text: `Applied to ${n} sample${n === 1 ? '' : 's'}` })
  }

  const previewUsesEntry =
    !!entry &&
    !!previewSample &&
    (() => {
      const c = previewSample.compensationId
        ? doc.compensations[previewSample.compensationId]
        : undefined
      return !!c && specKey(c.spec) === specKey(entry.spec)
    })()

  const pair = (() => {
    if (!entry || entry.spec.detectors.length < 2) return null
    const d = entry.spec.detectors
    const row = cell?.row ?? 0
    let col = cell?.col ?? 1
    if (col === row) col = (row + 1) % d.length
    if (!d[row] || !d[col]) return null
    return { x: d[row] as string, y: d[col] as string }
  })()

  const modeBtn = (m: CompMode, label: string, tip: string, disabled: boolean, run: () => void) => (
    <button
      type="button"
      className="fsx-btn fsx-mode"
      aria-pressed={mode === m}
      title={tip}
      disabled={disabled}
      onClick={run}
    >
      {label}
    </button>
  )

  return (
    <div className="fsx-comp">
      <nav className="fsx-comp-list" aria-label="Groups">
        <div className="fsx-toolbar">
          <strong>Groups</strong>
        </div>
        <div role="listbox" aria-label="Groups">
          {groups.map((g) => {
            const ss = groupSamples(doc, g.id)
            const m = editing[g.id] ? 'edit' : groupMode(doc, ss)
            return (
              <div
                key={g.id}
                role="option"
                tabIndex={0}
                className="fsx-comp-item"
                aria-selected={gid === g.id}
                onClick={() => setGroupPick(g.id)}
                onKeyDown={(e) => e.key === 'Enter' && setGroupPick(g.id)}
              >
                <span className="fsx-comp-item-name" title={g.name}>
                  {g.name}
                </span>
                <span className="fsx-muted">
                  <span className="fsx-chip">
                    {m === 'acquisition' ? 'acquisition' : m === 'none' ? 'none' : 'edited'}
                  </span>{' '}
                  {ss.length} sample{ss.length === 1 ? '' : 's'}
                </span>
              </div>
            )
          })}
          {groups.length === 0 && (
            <div className="fsx-faint" style={{ padding: 8 }}>
              Import samples to set up compensation.
            </div>
          )}
        </div>
      </nav>

      <div className="fsx-comp-main">
        <div className="fsx-toolbar" role="toolbar" aria-label="Compensation actions">
          <div className="fsx-tabs" role="tablist" aria-label="Compensation and transforms">
            <button
              type="button"
              role="tab"
              className="fsx-tab"
              aria-selected={tab === 'compensation'}
              onClick={() => setTab('compensation')}
            >
              Compensation
            </button>
            <button
              type="button"
              role="tab"
              className="fsx-tab"
              aria-selected={tab === 'transforms'}
              onClick={() => setTab('transforms')}
            >
              Transforms
            </button>
          </div>
          {notice && tab === 'compensation' && (
            <span className={notice.kind === 'ok' ? 'fsx-muted' : 'fsx-error'} role="status">
              {notice.text}
            </span>
          )}
        </div>

        {tab === 'transforms' ? (
          <TransformsPanel />
        ) : !group ? (
          <div className="fs-empty" style={{ flex: 1, minHeight: 240 }}>
            <h2>No samples yet</h2>
            <p>Import FCS files, then choose how each group is compensated here.</p>
          </div>
        ) : (
          <div className="fsx-comp-body fsx-comp-col">
            <section className="fsx-comp-modes" aria-label={`Compensation of ${group.name}`}>
              <div className="fsx-modes" role="toolbar" aria-label="Compensation mode">
                {modeBtn(
                  'acquisition',
                  'Use acquisition matrix',
                  'Use the matrix recorded by the instrument',
                  variants.length === 0,
                  applyAcquisition,
                )}
                {modeBtn(
                  'none',
                  'No compensation',
                  'Apply no compensation to this group',
                  false,
                  applyNone,
                )}
                {modeBtn(
                  'edit',
                  'Edit matrix',
                  'Adjust a matrix; changes are saved as a new matrix',
                  false,
                  () => setEdit(true),
                )}
              </div>
              <p className="fsx-muted fsx-comp-help">
                {MODE_HELP[mode].replace('{date}', 'date').replace('{group}', group.name)}
              </p>
              {variants.length === 0 && mode !== 'edit' && (
                <p className="fsx-faint fsx-comp-help">
                  These files carry no acquisition matrix, so “Use acquisition matrix” is
                  unavailable. Choose “Edit matrix” to build or import one.
                </p>
              )}
            </section>

            {mode === 'edit' && (
              <>
                <div className="fsx-toolbar fsx-comp-bar" role="toolbar" aria-label="Matrix">
                  {entry && (
                    <>
                      <select
                        className="fsx-input"
                        aria-label="Matrix"
                        value={entry.key}
                        onChange={(e) => pickEntry(e.target.value)}
                      >
                        {entries.map((e) => (
                          <option key={e.key} value={e.key}>
                            {e.label}
                            {e.kind === 'acq'
                              ? ` (${e.sampleIds.length} sample${e.sampleIds.length === 1 ? '' : 's'})`
                              : ''}
                          </option>
                        ))}
                      </select>
                      {entry.kind === 'doc' && entryDoc && entryDoc.origin !== 'acquisition' && (
                        <input
                          className="fsx-input"
                          aria-label="Matrix name"
                          value={entryDoc.name}
                          onChange={(e) =>
                            dispatch(
                              { type: 'updateCompensation', id: entryDoc.id, name: e.target.value },
                              `compname:${entryDoc.id}`,
                            )
                          }
                        />
                      )}
                      <div className="fsx-modes" role="toolbar" aria-label="Detector type">
                        {CHANNELS.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            className="fsx-btn fsx-mode"
                            aria-pressed={channels === c.id}
                            title={c.tip}
                            onClick={() => setChannels(c.id)}
                          >
                            {c.label}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                  <span className="fsx-spacer" />
                  <button
                    type="button"
                    className="fsx-btn"
                    aria-label="New blank matrix from this group's detectors"
                    title="New blank matrix from this group's detectors"
                    disabled={!samples[0]}
                    onClick={() =>
                      samples[0] &&
                      addDoc(freshName(), identity(detectorNames(samples[0].params)), 'manual')
                    }
                  >
                    <FilePlus2 size={14} /> Blank
                  </button>
                  <button
                    type="button"
                    className="fsx-btn"
                    aria-label="Import matrix from CSV"
                    title="Import a matrix from a CSV/TSV/.mtx file"
                    onClick={async () => {
                      const f = (await pickFiles('.csv,.tsv,.txt,.mtx', false))[0]
                      if (f) importText(await f.text(), f.name.replace(/\.[^.]+$/, ''))
                    }}
                  >
                    <FileUp size={14} /> Import
                  </button>
                  <button
                    type="button"
                    className="fsx-btn"
                    title="Paste matrix text"
                    onClick={() => setPasteOpen((o) => !o)}
                  >
                    Paste…
                  </button>
                  <button
                    type="button"
                    className="fsx-btn"
                    title="Compute a matrix from single-stain controls"
                    onClick={() => setShowControls(true)}
                  >
                    From controls…
                  </button>
                  {entry && (
                    <button
                      type="button"
                      className="fsx-btn"
                      aria-label="Export matrix as CSV"
                      title="Export this matrix as CSV"
                      onClick={() =>
                        downloadBytes(
                          `${safeFileName(entry.label)}.csv`,
                          serializeMatrixCsv(entry.spec),
                          'text/csv',
                        )
                      }
                    >
                      <Download size={14} />
                    </button>
                  )}
                  {entryDoc && entryDoc.origin !== 'acquisition' && (
                    <button
                      type="button"
                      className="fsx-btn fsx-btn-danger"
                      aria-label="Delete matrix"
                      title="Delete this matrix (samples using it become uncompensated)"
                      onClick={() => dispatch({ type: 'removeCompensation', id: entryDoc.id })}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>

                {pasteOpen && (
                  <section style={{ width: '100%' }} aria-label="Paste matrix">
                    <textarea
                      className="fsx-paste"
                      aria-label="Matrix text"
                      placeholder="Header row of detector names, then one row per detector (CSV, TSV or FlowJo .mtx text)"
                      value={pasteText}
                      onChange={(e) => setPasteText(e.target.value)}
                    />
                    <div className="fsx-toolbar" style={{ border: 0, padding: '6px 0' }}>
                      <button
                        type="button"
                        className="fsx-btn fsx-btn-primary"
                        onClick={() => {
                          importText(pasteText, freshName())
                          setPasteText('')
                          setPasteOpen(false)
                        }}
                      >
                        Add matrix
                      </button>
                      <button type="button" className="fsx-btn" onClick={() => setPasteOpen(false)}>
                        Cancel
                      </button>
                    </div>
                  </section>
                )}
                {showControls && (
                  <ControlsPanel
                    samples={samples}
                    onClose={() => setShowControls(false)}
                    onDone={(id) => {
                      pickEntry(`doc:${id}`)
                      setShowControls(false)
                    }}
                  />
                )}

                {entry ? (
                  <div className="fsx-comp-split">
                    <MatrixEditor
                      spec={entry.spec}
                      reference={reference}
                      filter={channels}
                      onChange={onEdit}
                    />
                    <div className="fsx-comp-plot">
                      {previewSample && pair && (
                        <>
                          <div className="fsx-toolbar" style={{ border: 0, padding: '0 0 6px' }}>
                            <h3 className="fsx-h" style={{ margin: 0 }}>
                              {pair.x} × {pair.y}
                            </h3>
                            <span className="fsx-spacer" />
                            {samples.length > 1 && (
                              <select
                                className="fsx-input"
                                aria-label="Preview sample"
                                title="Sample shown in the preview plot"
                                value={previewSample.id}
                                onChange={(e) => setPreviewPick(e.target.value)}
                              >
                                {samples.map((s) => (
                                  <option key={s.id} value={s.id}>
                                    {s.name}
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                          <PairPlot sampleId={previewSample.id} xParam={pair.x} yParam={pair.y} />
                          {!previewUsesEntry && (
                            <p className="fsx-muted" style={{ maxWidth: 340 }}>
                              {previewSample.name} is not using this matrix, so the plot shows
                              different data. It is applied once you change a value.
                              <br />
                              <button
                                type="button"
                                className="fsx-btn"
                                style={{ marginTop: 6 }}
                                onClick={applyEntry}
                              >
                                Apply to {group.name}
                              </button>
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="fs-empty" style={{ flex: 1, minHeight: 200 }}>
                    <h2>No matrix yet</h2>
                    <p>
                      These files carry no acquisition matrix. Start a blank one, import a file, or
                      compute one from single-stain controls.
                    </p>
                  </div>
                )}
              </>
            )}

            {mode !== 'edit' && entry && previewSample && pair && (
              <div className="fsx-comp-plot">
                <h3 className="fsx-h" style={{ marginTop: 0 }}>
                  Preview · {previewSample.name}
                </h3>
                <PairPlot sampleId={previewSample.id} xParam={pair.x} yParam={pair.y} />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
