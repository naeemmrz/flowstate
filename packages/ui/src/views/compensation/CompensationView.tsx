import type { CompSpec } from '@flowstate/schemas'
import { type CompDoc, newId, type SampleDoc, useWorkspace } from '@flowstate/state'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { ChevronDown, ChevronRight, Copy, Download, FilePlus2, FileUp, Trash2 } from 'lucide-react'
import { type CSSProperties, useEffect, useMemo, useState } from 'react'
import { downloadBytes, pickFiles, safeFileName } from '../../project'
import '../../project/ui.css'
import { selectedSampleAtom } from '../../shell/atoms'
import { ContextMenu } from '../gating/ContextMenu'
import '../gating/gating.css'
import { deleteMatrix } from './actions'
import './compensation.css'
import { ControlsPanel } from './ControlsPanel'
import {
  acquisitionVariants,
  type ChannelFilter,
  type CompMode,
  canApply,
  canDeleteComp,
  detectorLabels,
  editedName,
  findAcquisitionDoc,
  type GroupEntry,
  groupEntries,
  groupMode,
  groupSamples,
  specKey,
  visibleDetectors,
} from './groups'
import { MatrixEditor } from './MatrixEditor'
import { PairPlot } from './PairPlot'
import { type CompPreview, useCompPreview } from './preview'
import { detectorNames, identity, parseMatrixText, serializeMatrixCsv } from './spillover'
import {
  compCellAtom,
  compChannelsAtom,
  compEntryAtom,
  compGroupAtom,
  compPlotModeAtom,
  compSummaryAtom,
  compTabAtom,
  selectedCompAtom,
} from './state'
import { TransformsPanel } from './TransformsPanel'

const MODE_HELP: Record<CompMode, string> = {
  acquisition:
    'Uses the matrix the instrument recorded when these files were acquired. The usual choice when the machine was set up with single-stain controls.',
  none: 'No compensation is applied to this group. Use this when none is needed, for example mass cytometry or data that is already unmixed.',
  edit: 'An editable copy of the acquisition matrix. The data keep using the acquisition matrix until you switch on “Override acquisition matrix”.',
}

const CHANNELS: { id: ChannelFilter; label: string; tip: string }[] = [
  { id: 'both', label: 'Both', tip: 'Show Area (-A) and Height (-H) detectors' },
  { id: 'area', label: 'Area', tip: 'Show only Area (-A) detectors' },
  { id: 'height', label: 'Height', tip: 'Show only Height (-H) detectors' },
]

/** Row-header column of the all-pairs grid and the gap between its cells. */
const GRID_HEAD = 96
const GRID_GAP = 2

/** Width of an element's content box, kept current with a ResizeObserver. */
function useWidth(): [(el: HTMLElement | null) => void, number] {
  const [el, setEl] = useState<HTMLElement | null>(null)
  const [w, setW] = useState(0)
  useEffect(() => {
    if (!el) return
    setW(el.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((es) => {
      const r = es[0]?.contentRect
      if (r) setW(r.width)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])
  return [setEl, w]
}

export function CompensationView() {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const [tab, setTab] = useAtom(compTabAtom)
  const [groupPick, setGroupPick] = useAtom(compGroupAtom)
  const [entryPick, setEntryPick] = useAtom(compEntryAtom)
  const [channels, setChannels] = useAtom(compChannelsAtom)
  const [plotMode, setPlotMode] = useAtom(compPlotModeAtom)
  const selectedSample = useAtomValue(selectedSampleAtom)
  const [cell, setCell] = useAtom(compCellAtom)
  const setSelectedComp = useSetAtom(selectedCompAtom)
  const setSummary = useSetAtom(compSummaryAtom)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [showControls, setShowControls] = useState(false)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [previewPick, setPreviewPick] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null)
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const [plotRef, plotWidth] = useWidth()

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
  const groupName = group?.name ?? ''
  const samples = useMemo(() => (gid ? groupSamples(doc, gid) : []), [doc, gid])
  const variants = useMemo(() => acquisitionVariants(samples), [samples])
  const entriesByGroup = useMemo(() => {
    const m: Record<string, GroupEntry[]> = {}
    for (const g of groups) m[g.id] = groupEntries(doc, g.id)
    return m
  }, [doc, groups])
  const entries = (gid && entriesByGroup[gid]) || []
  const labels = useMemo(() => detectorLabels(samples), [samples])

  const entry =
    entries.find((e) => gid && e.key === entryPick[gid]) ??
    entries.find((e) => e.kind === 'doc' && e.inUse) ??
    entries.find((e) => e.inUse) ??
    entries[0]
  const entryDoc = entry?.docId ? doc.compensations[entry.docId] : undefined
  const applied = groupMode(doc, samples)
  /** Which button is lit: an edited matrix is open, or the group's data are uncompensated / on acquisition. */
  const mode: CompMode =
    entry?.kind === 'doc' ? 'edit' : applied === 'none' ? 'none' : 'acquisition'
  const overriding = !!entry && entry.kind === 'doc' && entry.inUse

  const previewSample: SampleDoc | undefined =
    samples.find((s) => s.id === previewPick) ??
    samples.find((s) => s.id === selectedSample) ??
    samples[0]
  // Edited matrices are diffed against the acquisition matrix they were copied from.
  const reference =
    entry?.kind === 'doc'
      ? (samples.find((s) => s.id === previewSample?.id && s.spillover)?.spillover ??
        samples.find((s) => s.spillover)?.spillover ??
        null)
      : null

  // The plots preview the matrix on screen, applied or not, so edits show up as they are typed.
  const preview = useCompPreview(previewSample?.id, entry?.spec ?? null)

  useEffect(() => {
    setSelectedComp(entry?.docId ?? null)
    setSummary(
      entry
        ? {
            name: entry.label,
            origin: entry.kind === 'acq' ? 'acquisition' : (entryDoc?.origin ?? 'manual'),
            detectors: entry.spec.detectors.length,
            users: entry.inUse
              ? samples
                  .filter((s) => {
                    const c = s.compensationId ? doc.compensations[s.compensationId] : undefined
                    return entry.kind === 'doc'
                      ? s.compensationId === entry.docId
                      : c?.origin === 'acquisition' && specKey(c.spec) === specKey(entry.spec)
                  })
                  .map((s) => s.name)
              : [],
          }
        : null,
    )
  }, [entry, entryDoc, samples, doc.compensations, setSelectedComp, setSummary])

  const pickEntry = (groupId: string, key: string) => {
    setGroupPick(groupId)
    setEntryPick((m) => ({ ...m, [groupId]: key }))
  }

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

  const applyAcquisition = (select = true) => {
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
    if (select && gid && variants[0]) pickEntry(gid, `acq:${specKey(variants[0].spec)}`)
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
    if (gid && entry?.kind === 'doc' && variants[0])
      pickEntry(gid, `acq:${specKey(variants[0].spec)}`)
    setNotice({ kind: 'ok', text: `Compensation removed from ${groupName}` })
  }

  const allNames = () => Object.values(doc.compensations).map((c) => c.name)

  /** Add a matrix to this group without applying it (the override switch applies it). */
  const addToGroup = (name: string, spec: CompSpec, origin: CompDoc['origin']) => {
    if (!gid) return null
    const id = newId()
    dispatch({ type: 'addCompensation', comp: { id, name, spec, origin, groupId: gid } })
    pickEntry(gid, `doc:${id}`)
    return id
  }

  const startEdit = () => {
    if (!gid || entry?.kind === 'doc') return
    const base = entry?.spec ?? variants[0]?.spec
    const spec = base ?? (samples[0] ? identity(detectorNames(samples[0].params)) : null)
    if (!spec) return
    addToGroup(editedName(allNames()), spec, 'manual')
    setNotice({
      kind: 'ok',
      text: base
        ? 'Editable copy created; the data still use the acquisition matrix until you override it'
        : 'Blank matrix created from the group’s detectors',
    })
  }

  const setOverride = (on: boolean) => {
    if (!entry?.docId) return
    if (on) {
      const n = assign(
        samples.map((s) => s.id),
        entry.docId,
      )
      setNotice({ kind: 'ok', text: `${entry.label} applied to ${n} sample${n === 1 ? '' : 's'}` })
    } else if (variants.length > 0) applyAcquisition(false)
    else {
      assign(
        samples.map((s) => s.id),
        null,
      )
      setNotice({ kind: 'ok', text: 'Override off: this group is uncompensated' })
    }
  }

  const removeMatrix = (id: string) => {
    const name = doc.compensations[id]?.name
    if (deleteMatrix(id)) setNotice({ kind: 'ok', text: `Deleted ${name}` })
  }

  const onEdit = (spec: CompSpec, key: string) => {
    if (entry?.docId)
      dispatch({ type: 'updateCompensation', id: entry.docId, spec }, `comp:${entry.docId}:${key}`)
  }

  const importText = (text: string, name: string) => {
    const r = parseMatrixText(text)
    if (!r.ok) return setNotice({ kind: 'bad', text: `Could not read matrix: ${r.error}` })
    addToGroup(name, r.spec, 'import')
    setNotice({
      kind: 'ok',
      text: `Imported ${r.spec.detectors.length}×${r.spec.detectors.length} matrix; switch on override to apply it`,
    })
  }

  const appliedLabel = (() => {
    if (applied === 'none') return 'No compensation'
    const used = entries.filter((e) => e.inUse).map((e) => e.label)
    return used.length ? used.join(', ') : 'Acquisition matrix'
  })()

  const previewUsesEntry =
    !!entry &&
    !!previewSample &&
    (() => {
      const c = previewSample.compensationId
        ? doc.compensations[previewSample.compensationId]
        : undefined
      return !!c && specKey(c.spec) === specKey(entry.spec)
    })()

  const shown = entry ? visibleDetectors(entry.spec.detectors, channels) : []
  const pair = (() => {
    if (!entry || entry.spec.detectors.length < 2) return null
    const d = entry.spec.detectors
    const row = cell?.row ?? shown[0] ?? 0
    let col = cell?.col ?? shown[1] ?? 1
    if (col === row) col = (row + 1) % d.length
    if (!d[row] || !d[col]) return null
    return { x: d[row] as string, y: d[col] as string }
  })()
  const nameOf = (d: string) => (labels[d] ? `${d} · ${labels[d]}` : d)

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
        <ul className="fsx-ctree" aria-label="Compensation by group">
          {groups.map((g) => {
            const ss = groupSamples(doc, g.id)
            const m = groupMode(doc, ss)
            const open = !collapsed[g.id]
            const list = entriesByGroup[g.id] ?? []
            return (
              <li key={g.id} className="fsx-ctree-group">
                <div className="fsx-ctree-row" data-current={gid === g.id}>
                  <button
                    type="button"
                    className="fsx-ctree-twisty"
                    aria-label={open ? `Collapse ${g.name}` : `Expand ${g.name}`}
                    aria-expanded={open}
                    onClick={() => setCollapsed((c) => ({ ...c, [g.id]: open }))}
                  >
                    {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </button>
                  <button
                    type="button"
                    className="fsx-ctree-label"
                    aria-pressed={gid === g.id}
                    title={`${g.name}: ${ss.length} sample${ss.length === 1 ? '' : 's'}`}
                    onClick={() => setGroupPick(g.id)}
                  >
                    <span className="fsx-comp-item-name">{g.name}</span>
                    <span className="fsx-chip">
                      {m === 'acquisition' ? 'acquisition' : m === 'none' ? 'none' : 'override'}
                    </span>
                  </button>
                </div>
                {open && (
                  <ul aria-label={`Matrices of ${g.name}`}>
                    {list.map((e) => {
                      const current = gid === g.id && entry?.key === e.key
                      const deletable = !!e.docId && canDeleteComp(doc.compensations[e.docId])
                      return (
                        <li key={e.key} className="fsx-ctree-item">
                          <button
                            type="button"
                            className="fsx-ctree-leaf"
                            data-current={current}
                            aria-pressed={current}
                            title={
                              e.inUse
                                ? `${e.label}: applied to the data`
                                : `${e.label}: not applied`
                            }
                            onClick={() => pickEntry(g.id, e.key)}
                            onContextMenu={(ev) => {
                              if (!deletable || !e.docId) return
                              ev.preventDefault()
                              pickEntry(g.id, e.key)
                              setMenu({ id: e.docId, x: ev.clientX, y: ev.clientY })
                            }}
                            onKeyDown={(ev) => {
                              if (deletable && e.docId && ev.key === 'Delete') {
                                ev.preventDefault()
                                removeMatrix(e.docId)
                              }
                            }}
                          >
                            <span className="fsx-comp-item-name">{e.label}</span>
                            {e.inUse && m !== 'none' && (
                              <span className="fsx-chip fsx-chip-ok">in use</span>
                            )}
                          </button>
                          {deletable && e.docId && (
                            <button
                              type="button"
                              className="fsx-ctree-del"
                              aria-label={`Delete ${e.label}`}
                              title={`Delete ${e.label}`}
                              onClick={() => e.docId && removeMatrix(e.docId)}
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </li>
                      )
                    })}
                    {list.length === 0 && (
                      <li className="fsx-faint fsx-ctree-empty">No matrix in these files</li>
                    )}
                  </ul>
                )}
              </li>
            )
          })}
          {groups.length === 0 && (
            <li className="fsx-faint" style={{ padding: 8 }}>
              Import samples to set up compensation.
            </li>
          )}
        </ul>
      </nav>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            {
              label: 'Duplicate matrix',
              icon: <Copy size={14} />,
              onSelect: () => {
                const c = doc.compensations[menu.id]
                if (c) addToGroup(editedName(allNames()), c.spec, 'manual')
              },
            },
            null,
            {
              label: 'Delete matrix',
              icon: <Trash2 size={14} />,
              danger: true,
              onSelect: () => removeMatrix(menu.id),
            },
          ]}
        />
      )}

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
              <div className="fsx-toolbar" style={{ border: 0, padding: 0 }}>
                <div className="fsx-modes" role="toolbar" aria-label="Compensation mode">
                  {modeBtn(
                    'acquisition',
                    'Use acquisition matrix',
                    'Use the matrix recorded by the instrument',
                    variants.length === 0,
                    () => applyAcquisition(),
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
                    'Make an editable copy of the acquisition matrix',
                    false,
                    startEdit,
                  )}
                </div>
                <span className="fsx-muted" data-testid="comp-applied">
                  Data use: <strong>{appliedLabel}</strong>
                </span>
              </div>
              <p className="fsx-muted fsx-comp-help">{MODE_HELP[mode]}</p>
              {variants.length === 0 && mode !== 'edit' && (
                <p className="fsx-faint fsx-comp-help">
                  These files carry no acquisition matrix, so “Use acquisition matrix” is
                  unavailable. Choose “Edit matrix” to build or import one.
                </p>
              )}
            </section>

            {mode === 'edit' && entryDoc && (
              <label className="fsx-override" data-on={overriding}>
                <input
                  type="checkbox"
                  aria-label="Override acquisition matrix"
                  checked={overriding}
                  onChange={(e) => setOverride(e.target.checked)}
                />
                <span className="fsx-override-title">OVERRIDE ACQUISITION MATRIX</span>
                <span className="fsx-override-help">
                  {overriding
                    ? `On: “${entryDoc.name}” is applied to every sample in ${group.name}.`
                    : `Off: the data still use ${variants.length ? 'the acquisition matrix' : 'no compensation'}. Switch on to apply “${entryDoc.name}”.`}
                </span>
              </label>
            )}

            <div className="fsx-toolbar fsx-comp-bar" role="toolbar" aria-label="Matrix">
              {mode === 'edit' && entryDoc && (
                <input
                  className="fsx-input"
                  aria-label="Matrix name"
                  title="Rename this matrix"
                  value={entryDoc.name}
                  onChange={(e) =>
                    dispatch(
                      { type: 'updateCompensation', id: entryDoc.id, name: e.target.value },
                      `compname:${entryDoc.id}`,
                    )
                  }
                />
              )}
              {entry && (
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
              )}
              {entry && (
                <div className="fsx-modes" role="toolbar" aria-label="Plots">
                  <button
                    type="button"
                    className="fsx-btn fsx-mode"
                    aria-pressed={plotMode === 'single'}
                    title="One plot for the selected matrix cell"
                    onClick={() => setPlotMode('single')}
                  >
                    Single plot
                  </button>
                  <button
                    type="button"
                    className="fsx-btn fsx-mode"
                    aria-pressed={plotMode === 'all'}
                    title="Every detector pair, laid out in matrix order"
                    onClick={() => setPlotMode('all')}
                  >
                    All plots
                  </button>
                </div>
              )}
              <span className="fsx-spacer" />
              {mode === 'edit' && (
                <>
                  {entryDoc && (
                    <button
                      type="button"
                      className="fsx-btn"
                      aria-label="Duplicate matrix"
                      title="Make another editable copy of this matrix"
                      onClick={() => addToGroup(editedName(allNames()), entryDoc.spec, 'manual')}
                    >
                      <Copy size={14} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="fsx-btn"
                    aria-label="New blank matrix from this group's detectors"
                    title="New blank matrix from this group's detectors"
                    disabled={!samples[0]}
                    onClick={() =>
                      samples[0] &&
                      addToGroup(
                        editedName(allNames()),
                        identity(detectorNames(samples[0].params)),
                        'manual',
                      )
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
                </>
              )}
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
              {canDeleteComp(entryDoc) && (
                <button
                  type="button"
                  className="fsx-btn fsx-btn-danger"
                  aria-label="Delete matrix"
                  title="Delete this matrix (samples using it go back to the acquisition matrix)"
                  onClick={() => removeMatrix(entryDoc.id)}
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>

            {pasteOpen && mode === 'edit' && (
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
                      importText(pasteText, editedName(allNames()))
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
                groupId={group.id}
                onClose={() => setShowControls(false)}
                onDone={(id) => {
                  pickEntry(group.id, `doc:${id}`)
                  setShowControls(false)
                }}
              />
            )}

            {entry ? (
              <>
                <div className="fsx-comp-split">
                  <div>
                    {entry.kind === 'acq' && (
                      <p className="fsx-faint fsx-comp-help" style={{ marginTop: 0 }}>
                        The acquisition matrix is shown as recorded. Choose “Edit matrix” to make an
                        editable copy.
                      </p>
                    )}
                    <MatrixEditor
                      spec={entry.spec}
                      reference={reference}
                      filter={channels}
                      labels={labels}
                      readOnly={entry.kind === 'acq'}
                      onChange={onEdit}
                    />
                  </div>
                  {plotMode === 'single' && previewSample && pair && (
                    <div className="fsx-comp-plot" ref={plotRef}>
                      <div className="fsx-toolbar" style={{ border: 0, padding: '0 0 6px' }}>
                        <h3 className="fsx-h" style={{ margin: 0 }}>
                          {nameOf(pair.x)} × {nameOf(pair.y)}
                        </h3>
                        <span className="fsx-spacer" />
                        <PreviewPicker
                          samples={samples}
                          value={previewSample.id}
                          onChange={setPreviewPick}
                        />
                      </div>
                      <PairPlot
                        sampleId={previewSample.id}
                        xParam={pair.x}
                        yParam={pair.y}
                        engineId={preview.engineId}
                        version={preview.version}
                        size={singleSize(plotWidth)}
                      />
                      <PreviewNote
                        preview={preview}
                        applies={previewUsesEntry}
                        matrix={entry.label}
                        sample={previewSample.name}
                        applied={appliedLabel}
                        canOverride={entry.kind === 'doc'}
                      />
                    </div>
                  )}
                </div>
                {plotMode === 'all' && previewSample && (
                  <section className="fsx-pairgrid-wrap" aria-label="All detector pairs">
                    <div className="fsx-toolbar" style={{ border: 0, padding: '0 0 6px' }}>
                      <h3 className="fsx-h" style={{ margin: 0 }}>
                        All pairs · {previewSample.name}
                      </h3>
                      <span className="fsx-faint">
                        row detector on x, column detector on y · click a plot to select its cell
                      </span>
                      <span className="fsx-spacer" />
                      <PreviewPicker
                        samples={samples}
                        value={previewSample.id}
                        onChange={setPreviewPick}
                      />
                    </div>
                    <PreviewNote
                      preview={preview}
                      applies={previewUsesEntry}
                      matrix={entry.label}
                      sample={previewSample.name}
                      applied={appliedLabel}
                      canOverride={entry.kind === 'doc'}
                    />
                    <PairGrid
                      sampleId={previewSample.id}
                      preview={preview}
                      detectors={entry.spec.detectors}
                      shown={shown}
                      labels={labels}
                      active={cell}
                      onPick={(row, col) => setCell({ row, col })}
                    />
                  </section>
                )}
              </>
            ) : (
              <div className="fs-empty" style={{ flex: 1, minHeight: 200 }}>
                <h2>No matrix yet</h2>
                <p>
                  These files carry no acquisition matrix. Choose “Edit matrix” to start a blank
                  one, then import a file or compute one from single-stain controls.
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/** Square side of the single preview plot: the panel's width, capped so the plot stays on screen. */
function singleSize(width: number): number {
  const cap = Math.min(720, Math.max(300, (window.innerHeight || 800) - 180))
  return Math.max(240, Math.min(Math.floor(width) || 340, cap))
}

/** What the preview shows when the data do not (yet) use the matrix on screen. */
function PreviewNote({
  preview,
  applies,
  matrix,
  sample,
  applied,
  canOverride,
}: {
  preview: CompPreview
  applies: boolean
  matrix: string
  sample: string
  applied: string
  canOverride: boolean
}) {
  if (preview.error)
    return (
      <p className="fsx-error fsx-comp-note" role="alert">
        Cannot preview this matrix: {preview.error}
      </p>
    )
  if (applies) return null
  return (
    <p className="fsx-muted fsx-comp-note">
      Preview of {sample} with “{matrix}”. The data still use {applied}
      {canOverride ? '; switch on the override to apply this matrix.' : '.'}
    </p>
  )
}

function PreviewPicker({
  samples,
  value,
  onChange,
}: {
  samples: SampleDoc[]
  value: string
  onChange: (id: string) => void
}) {
  if (samples.length < 2) return null
  return (
    <select
      className="fsx-input"
      aria-label="Preview sample"
      title="Sample shown in the preview plots"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {samples.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </select>
  )
}

/** Every detector pair as small multiples in matrix order; cell (r, c) plots row detector × column detector. */
function PairGrid({
  sampleId,
  preview,
  detectors,
  shown,
  labels,
  active,
  onPick,
}: {
  sampleId: string
  preview: CompPreview
  detectors: string[]
  shown: number[]
  labels: Record<string, string>
  active: { row: number; col: number } | null
  onPick: (row: number, col: number) => void
}) {
  const [ref, width] = useWidth()
  const n = Math.max(1, shown.length)
  // Cells share the width under the matrix; very wide panels stop at a readable maximum.
  const cellSize = Math.max(
    40,
    Math.min(220, Math.floor((width - GRID_HEAD - GRID_GAP * (n + 1) - 4 * n) / n)),
  )
  const head = (d: string) => (
    <>
      <span className="fsx-det">{d}</span>
      {labels[d] && <span className="fsx-stain">{labels[d]}</span>}
    </>
  )
  return (
    <div className="fsx-pairgrid-scroll" ref={ref}>
      <div
        className="fsx-pairgrid"
        style={
          {
            gridTemplateColumns: `${GRID_HEAD}px repeat(${shown.length}, ${cellSize + 4}px)`,
            gap: GRID_GAP,
            '--fsx-cell': `${cellSize}px`,
          } as CSSProperties
        }
      >
        <span />
        {shown.map((c) => (
          <div key={`h${c}`} className="fsx-pairgrid-h" title={detectors[c]}>
            {head(detectors[c] as string)}
          </div>
        ))}
        {shown.map((r) => {
          const rn = detectors[r] as string
          return [
            <div key={`r${r}`} className="fsx-pairgrid-h fsx-pairgrid-rh" title={rn}>
              {head(rn)}
            </div>,
            ...shown.map((c) => {
              const cn = detectors[c] as string
              if (r === c)
                return (
                  <div key={`${r}-${c}`} className="fsx-pairgrid-diag" aria-hidden="true">
                    {rn}
                  </div>
                )
              return (
                <button
                  key={`${r}-${c}`}
                  type="button"
                  className="fsx-pairgrid-cell"
                  data-active={active?.row === r && active?.col === c}
                  title={`${rn} × ${cn}`}
                  aria-label={`Select ${rn} into ${cn}`}
                  onClick={() => onPick(r, c)}
                >
                  <PairPlot
                    sampleId={sampleId}
                    xParam={rn}
                    yParam={cn}
                    engineId={preview.engineId}
                    version={preview.version}
                    compact={cellSize}
                  />
                </button>
              )
            }),
          ]
        })}
      </div>
    </div>
  )
}
