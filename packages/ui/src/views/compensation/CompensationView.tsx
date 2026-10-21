import type { CompSpec } from '@flowstate/schemas'
import { type CompDoc, newId, type SampleDoc, useWorkspace } from '@flowstate/state'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FilePlus2,
  FileUp,
  Sigma,
  Trash2,
} from 'lucide-react'
import { type CSSProperties, type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react'
import { downloadBytes, pickFiles, safeFileName } from '../../project'
import '../../project/ui.css'
import { EmptyState, PanelHeader, TabStrip } from '../../design-system/components'
import { syncCompensation } from '../../runtime'
import { selectedSampleAtom, toastAtom, viewAtom } from '../../shell/atoms'
import { ContextMenu } from '../gating/ContextMenu'
import '../gating/gating.css'
import { deleteMatrix } from './actions'
import './compensation.css'
import { groupLabel } from '../workspace/samples'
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
  groupUsage,
  specKey,
  visibleDetectors,
} from './groups'
import { MatrixEditor } from './MatrixEditor'
import { PairPlot } from './PairPlot'
import { type CompPreview, useCompPreview } from './preview'
import {
  applyBlockReason,
  detectorNames,
  identity,
  parseMatrixText,
  serializeMatrixCsv,
  type Units,
  uncoveredDetectors,
} from './spillover'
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

/** Content-box size of an element, kept current with a ResizeObserver. */
function useSize(): [(el: HTMLElement | null) => void, { w: number; h: number }] {
  const [el, setEl] = useState<HTMLElement | null>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useEffect(() => {
    if (!el) return
    setSize({ w: el.clientWidth, h: el.clientHeight })
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((es) => {
      const r = es[0]?.contentRect
      if (r) setSize({ w: r.width, h: r.height })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])
  return [setEl, size]
}

/** Width of an element's content box. */
function useWidth(): [(el: HTMLElement | null) => void, number] {
  const [ref, size] = useSize()
  return [ref, size.w]
}

/** The two-column layout (matrix left, plots right) of compensation.css is in effect. */
const WIDE = '(min-width: 1280px)'
function useWide(): boolean {
  const [wide, setWide] = useState(() =>
    typeof matchMedia === 'undefined' ? true : matchMedia(WIDE).matches,
  )
  useEffect(() => {
    if (typeof matchMedia === 'undefined') return
    const m = matchMedia(WIDE)
    const on = () => setWide(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return wide
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** ArrowUp/Down move between the tree's groups and matrices, selecting as they go. */
function treeArrows(e: KeyboardEvent<HTMLButtonElement>) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  const tree = e.currentTarget.closest('.fsx-ctree')
  if (!tree) return
  const items = [...tree.querySelectorAll<HTMLButtonElement>('.fsx-ctree-label, .fsx-ctree-leaf')]
  const next = items[items.indexOf(e.currentTarget) + (e.key === 'ArrowDown' ? 1 : -1)]
  e.preventDefault()
  if (!next) return
  next.focus()
  next.click()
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
  const setToast = useSetAtom(toastAtom)
  const setView = useSetAtom(viewAtom)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [showControls, setShowControls] = useState(false)
  /** Paste/import panel: the text to read and the name the new matrix gets. */
  const [input, setInput] = useState<{ text: string; name: string | null } | null>(null)
  const [previewPick, setPreviewPick] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null)
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [plotRef, plotBox] = useSize()
  const wide = useWide()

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
  const groupName = groupLabel(group?.name ?? '')
  const samples = useMemo(() => (gid ? groupSamples(doc, gid) : []), [doc, gid])
  const variants = useMemo(() => acquisitionVariants(samples), [samples])
  const entriesByGroup = useMemo(() => {
    const m: Record<string, GroupEntry[]> = {}
    for (const g of groups) m[g.id] = groupEntries(doc, g.id)
    return m
  }, [doc, groups])
  const entries = (gid && entriesByGroup[gid]) || []
  const labels = useMemo(() => detectorLabels(samples), [samples])

  // When the matrix on screen disappears (deleted from the tree, toolbar or inspector, or undone),
  // stay at the same place in the list rather than jumping back to the top.
  const lastKeys = useRef<{ gid: string | null; keys: string[] }>({ gid: null, keys: [] })
  const picked = gid ? entryPick[gid] : undefined
  const pickedGone = !!picked && !entries.some((e) => e.key === picked)
  useEffect(() => {
    const prev = lastKeys.current
    lastKeys.current = { gid, keys: entries.map((e) => e.key) }
    if (!gid || !picked || !pickedGone || prev.gid !== gid) return
    const at = prev.keys.indexOf(picked)
    const next = entries[Math.min(Math.max(0, at), entries.length - 1)]
    if (next) setEntryPick((m) => ({ ...m, [gid]: next.key }))
  }, [gid, picked, pickedGone, entries, setEntryPick])

  const entry =
    entries.find((e) => gid && e.key === picked) ??
    entries.find((e) => e.kind === 'doc' && e.inUse) ??
    entries.find((e) => e.inUse) ??
    entries[0]
  const entryDoc = entry?.docId ? doc.compensations[entry.docId] : undefined
  const applied = groupMode(doc, samples)
  const usage = useMemo(() => groupUsage(doc, samples, entries), [doc, samples, entries])
  const mixed = usage.length > 1
  /** Which button is lit: an edited matrix is open or applied, or the group is uncompensated / on acquisition. */
  const mode: CompMode =
    entry?.kind === 'doc' || applied === 'edit'
      ? 'edit'
      : applied === 'none'
        ? 'none'
        : 'acquisition'
  const overriding = !!entry && entry.kind === 'doc' && entry.inUse

  // Only samples that have every detector of the matrix can preview it.
  const compatible = useMemo(
    () => (entry ? samples.filter((s) => canApply(entry.spec, s.params)) : samples),
    [entry, samples],
  )
  const previewSample: SampleDoc | undefined =
    compatible.find((s) => s.id === previewPick) ??
    compatible.find((s) => s.id === selectedSample) ??
    compatible[0]
  // Edited matrices are diffed against the acquisition matrix they were copied from.
  const reference =
    entry?.kind === 'doc'
      ? (samples.find((s) => s.id === previewSample?.id && s.spillover)?.spillover ??
        samples.find((s) => s.spillover)?.spillover ??
        null)
      : null

  // The plots preview the matrix on screen, applied or not, so edits show up as they are typed.
  const preview = useCompPreview(previewSample?.id, previewSample ? (entry?.spec ?? null) : null)
  /** Why the open matrix cannot be applied (singular, or refused by the engine in the preview). */
  const blocked = entry?.kind === 'doc' ? applyBlockReason(entry.spec, preview.error) : null
  const uncovered = useMemo(() => {
    if (!entry) return []
    const all = new Set<string>()
    for (const s of compatible) for (const d of uncoveredDetectors(entry.spec, s.params)) all.add(d)
    return [...all]
  }, [entry, compatible])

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
    setNotice(null)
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
    return ok
  }

  /**
   * Apply a matrix and wait for the engine; if it refuses, put every sample back on what it used
   * before so the data and the document never disagree.
   */
  const applyChecked = async (ids: string[], compId: string): Promise<number | null> => {
    const before = new Map(ids.map((id) => [id, doc.samples[id]?.compensationId ?? null]))
    const ok = assign(ids, compId)
    setBusy(true)
    try {
      const res = await Promise.allSettled(ok.map((id) => syncCompensation(id)))
      const bad = res.find((r): r is PromiseRejectedResult => r.status === 'rejected')
      if (!bad) return ok.length
      const back = new Map<string | null, string[]>()
      for (const id of ok) {
        const prev = before.get(id) ?? null
        back.set(prev, [...(back.get(prev) ?? []), id])
      }
      for (const [prev, sampleIds] of back)
        dispatch({ type: 'assignCompensation', sampleIds, compensationId: prev })
      await Promise.allSettled(ok.map((id) => syncCompensation(id)))
      const why = bad.reason instanceof Error ? bad.reason.message : String(bad.reason)
      const text = `Matrix not applied: ${why}`
      setNotice({ kind: 'bad', text })
      setToast({ id: Date.now(), text })
      return null
    } finally {
      setBusy(false)
    }
  }

  const applyAcquisition = (select = true) => {
    let n = 0
    for (const [i, v] of variants.entries()) {
      const existing = findAcquisitionDoc(doc, v.spec)
      if (existing) n += assign(v.sampleIds, existing.id).length
      else {
        const id = newId()
        const name = `Acquisition - ${groupName}${variants.length > 1 ? ` (${i + 1})` : ''}`
        n += assign(v.sampleIds, id, { id, name, spec: v.spec, origin: 'acquisition' }).length
      }
    }
    if (select && gid && variants[0]) pickEntry(gid, `acq:${specKey(variants[0].spec)}`)
    const skipped = samples.length - n
    setNotice({
      kind: skipped ? 'bad' : 'ok',
      text: `Acquisition matrix applied to ${plural(n, 'sample')}${skipped ? `; ${skipped} ${skipped === 1 ? 'has' : 'have'} no acquisition matrix` : ''}`,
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
    // Samples with different acquisition matrices: say whose was copied, since an override
    // applies the copy to every sample in the group.
    const from = base ? variants.find((v) => v.key === specKey(base)) : undefined
    const src = from?.sampleIds
      .map((id) => doc.samples[id]?.name)
      .filter(Boolean)
      .join(', ')
    setNotice(
      !base
        ? { kind: 'ok', text: 'Blank matrix created from the group’s detectors' }
        : variants.length > 1
          ? {
              kind: 'bad',
              text: `Editable copy of ${src ? `the acquisition matrix of ${src}` : 'one acquisition matrix'} created. ${groupName} has ${variants.length} different acquisition matrices: overriding applies this one to every sample; move samples with other matrices to their own group first`,
            }
          : {
              kind: 'ok',
              text: 'Editable copy created; the data still use the acquisition matrix until you override it',
            },
    )
  }

  const setOverride = async (on: boolean) => {
    if (!entry?.docId) return
    if (on) {
      if (blocked) return setNotice({ kind: 'bad', text: blocked })
      const n = await applyChecked(
        samples.map((s) => s.id),
        entry.docId,
      )
      if (n === null) return
      const skipped = samples.length - n
      setNotice({
        kind: skipped ? 'bad' : 'ok',
        text: `${entry.label} applied to ${plural(n, 'sample')}${skipped ? `; ${skipped} skipped (no matching detectors)` : ''}`,
      })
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
    void deleteMatrix(id).then((ok) => ok && setNotice({ kind: 'ok', text: `Deleted ${name}` }))
  }

  const onEdit = (spec: CompSpec, key: string) => {
    if (entry?.docId)
      dispatch({ type: 'updateCompensation', id: entry.docId, spec }, `comp:${entry.docId}:${key}`)
  }

  const fluorDetectors = useMemo(
    () => (samples[0] ? detectorNames(samples[0].params) : []),
    [samples],
  )

  const addParsed = (spec: CompSpec, name: string) => {
    addToGroup(name, spec, 'import')
    const missing = samples[0] ? uncoveredDetectors(spec, samples[0].params).length : 0
    setNotice({
      kind: missing ? 'bad' : 'ok',
      text: `Added ${spec.detectors.length}×${spec.detectors.length} matrix${missing ? `; ${plural(missing, 'detector')} of the samples are not in it and stay uncompensated` : ''}. Switch on the override to apply it.`,
    })
    setInput(null)
  }

  const usageLabel =
    usage.length === 1
      ? (usage[0]?.label ?? '')
      : usage.map((u) => `${u.label}: ${plural(u.count, 'sample')}`).join('; ')

  const help = (() => {
    if (mixed)
      return `Samples in ${groupName} use different matrices. Choose a mode above to give every sample the same one.`
    if (applied === 'none') return MODE_HELP.none
    if (applied === 'acquisition')
      return entry?.kind === 'doc' ? MODE_HELP.edit : MODE_HELP.acquisition
    return `The data use “${usageLabel}”, which overrides the acquisition matrix. Switch the override off to go back.`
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
    if (!entry || shown.length < 2) return null
    const d = entry.spec.detectors
    const row = cell && shown.includes(cell.row) ? cell.row : (shown[0] as number)
    let col = cell && shown.includes(cell.col) ? cell.col : (shown[1] as number)
    if (col === row) col = shown.find((c) => c !== row) as number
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

  const previewHead = (title: string) => (
    <div className="fsx-toolbar" style={{ border: 0, padding: '0 0 6px' }}>
      <h3 className="fsx-h" style={{ margin: 0 }} title={title}>
        {title}
      </h3>
      <span className="fsx-spacer" />
      {previewSample && (
        <PreviewPicker samples={compatible} value={previewSample.id} onChange={setPreviewPick} />
      )}
    </div>
  )
  const previewNote = entry && previewSample && (
    <PreviewNote
      preview={preview}
      applies={previewUsesEntry}
      matrix={entry.label}
      sample={previewSample.name}
      applied={usageLabel}
      canOverride={entry.kind === 'doc'}
    />
  )

  return (
    <div className="fsx-comp">
      <nav className="fsx-comp-list" aria-label="Matrices">
        <PanelHeader title="Matrices" />
        <ul className="fsx-ctree" aria-label="Compensation by group">
          {groups.map((g) => {
            const ss = groupSamples(doc, g.id)
            const m = groupMode(doc, ss)
            const open = !collapsed[g.id]
            const list = entriesByGroup[g.id] ?? []
            const gMixed = groupUsage(doc, ss, list).length > 1
            return (
              <li key={g.id} className="fsx-ctree-group">
                <div className="fsx-ctree-row" data-current={gid === g.id}>
                  <button
                    type="button"
                    className="fsx-ctree-twisty"
                    aria-label={
                      open ? `Collapse ${groupLabel(g.name)}` : `Expand ${groupLabel(g.name)}`
                    }
                    aria-expanded={open}
                    onClick={() => setCollapsed((c) => ({ ...c, [g.id]: open }))}
                  >
                    {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </button>
                  <button
                    type="button"
                    className="fsx-ctree-label"
                    aria-pressed={gid === g.id}
                    title={`${groupLabel(g.name)}: ${plural(ss.length, 'sample')}`}
                    onClick={() => {
                      setGroupPick(g.id)
                      if (g.id !== gid) setNotice(null)
                    }}
                    onKeyDown={treeArrows}
                  >
                    <span className="fsx-comp-item-name">{groupLabel(g.name)}</span>
                    <span className="fsx-chip">
                      {gMixed
                        ? 'mixed'
                        : m === 'acquisition'
                          ? 'from file'
                          : m === 'none'
                            ? 'none'
                            : 'override'}
                    </span>
                  </button>
                </div>
                {open && (
                  <ul aria-label={`Matrices of ${groupLabel(g.name)}`}>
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
                              } else treeArrows(ev)
                            }}
                          >
                            <span className="fsx-comp-item-name">{e.label}</span>
                            {e.inUse && <span className="fsx-chip fsx-chip-ok">in use</span>}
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
            <li className="fsx-muted" style={{ padding: 8 }}>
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
          <TabStrip
            label="Compensation and transforms"
            tabs={[
              ['compensation', 'Compensation'],
              ['transforms', 'Transforms'],
            ]}
            value={tab}
            onChange={setTab}
          />
          {notice && tab === 'compensation' && (
            <span className={notice.kind === 'ok' ? 'fsx-muted' : 'fsx-error'} role="status">
              {notice.text}
            </span>
          )}
        </div>

        {tab === 'transforms' ? (
          <TransformsPanel />
        ) : !group ? (
          <EmptyState
            icon={Sigma}
            title="No samples yet"
            hint="Import FCS files, then choose how each group is compensated here."
            action={{ label: 'Go to Workspace', onClick: () => setView('workspace') }}
            style={{ flex: 1, minHeight: 240 }}
          />
        ) : (
          <div className="fsx-comp-body fsx-comp-col">
            <section className="fsx-comp-modes" aria-label={`Compensation of ${groupName}`}>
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
                  Data use: <strong>{usageLabel}</strong>
                </span>
              </div>
              <p className="fsx-muted fsx-comp-help">{help}</p>
              {variants.length === 0 && mode !== 'edit' && (
                <p className="fsx-faint fsx-comp-help">
                  These files carry no acquisition matrix, so “Use acquisition matrix” is
                  unavailable. Choose “Edit matrix” to build or import one.
                </p>
              )}
            </section>

            {entry?.kind === 'doc' && entryDoc && (
              <label className="fsx-override" data-on={overriding} data-blocked={!!blocked}>
                <input
                  type="checkbox"
                  aria-label="Override acquisition matrix"
                  checked={overriding}
                  disabled={busy || (!!blocked && !overriding)}
                  onChange={(e) => void setOverride(e.target.checked)}
                />
                <span className="fsx-override-title">Override acquisition matrix</span>
                <span className="fsx-override-help">
                  {blocked && !overriding ? (
                    <span className="fsx-error" role="alert">
                      Cannot apply “{entryDoc.name}”: {blocked}
                    </span>
                  ) : overriding ? (
                    `On: “${entryDoc.name}” is applied to ${mixed ? 'some samples' : 'every sample'} in ${groupName}.`
                  ) : (
                    `Off: the data still use ${variants.length ? `the acquisition ${variants.length > 1 ? 'matrices' : 'matrix'}` : 'no compensation'}. Switch on to apply “${entryDoc.name}”${variants.length > 1 ? ` to all ${samples.length} samples, replacing ${variants.length} different acquisition matrices` : ''}.`
                  )}
                </span>
              </label>
            )}

            <div className="fsx-toolbar fsx-comp-bar" role="toolbar" aria-label="Matrix">
              {entry?.kind === 'doc' && entryDoc && (
                <MatrixName
                  key={entryDoc.id}
                  name={entryDoc.name}
                  onRename={(name) =>
                    dispatch(
                      { type: 'updateCompensation', id: entryDoc.id, name },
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
                      data-tip={c.tip}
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
                      const f = (await pickFiles('.csv,.tsv,.txt,.mtx,.xml', false))[0]
                      if (f)
                        setInput({ text: await f.text(), name: f.name.replace(/\.[^.]+$/, '') })
                    }}
                  >
                    <FileUp size={14} /> Import
                  </button>
                  <button
                    type="button"
                    className="fsx-btn"
                    title="Paste matrix text"
                    onClick={() => setInput((o) => (o ? null : { text: '', name: null }))}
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
                  title="Export this matrix as CSV (values in percent, as shown)"
                  onClick={() =>
                    downloadBytes(
                      `${safeFileName(entry.label)}.csv`,
                      serializeMatrixCsv(entry.spec),
                      'text/csv',
                    )
                  }
                >
                  <Download size={14} /> Export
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

            {input && mode === 'edit' && (
              <MatrixInput
                key={input.name ?? 'paste'}
                initial={input.text}
                detectors={fluorDetectors}
                onAdd={(spec) => addParsed(spec, input.name ?? editedName(allNames()))}
                onCancel={() => setInput(null)}
              />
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

            {entry && uncovered.length > 0 && (
              <p className="fsx-error fsx-comp-note" role="note">
                This matrix covers {entry.spec.detectors.length} detectors;{' '}
                {plural(uncovered.length, 'fluorescence detector')} of these samples (
                {uncovered.slice(0, 6).join(', ')}
                {uncovered.length > 6 ? ', …' : ''}) {uncovered.length === 1 ? 'is' : 'are'} not in
                it and stay uncompensated when it is applied.
              </p>
            )}

            {entry && shown.length === 0 ? (
              <EmptyState
                title={`No ${channels === 'height' ? 'Height (-H)' : 'Area (-A)'} detectors`}
                hint={`This matrix lists ${entry.spec.detectors.slice(0, 4).join(', ')}${entry.spec.detectors.length > 4 ? ', …' : ''}. Acquisition matrices usually cover Area channels only.`}
                action={{ label: 'Show both', onClick: () => setChannels('both') }}
                style={{ minHeight: 160 }}
              />
            ) : entry ? (
              <div className="fsx-comp-split">
                <div className="fsx-comp-matrix">
                  {entry.kind === 'acq' && (
                    <p className="fsx-faint fsx-comp-help" style={{ marginTop: 0 }}>
                      The acquisition matrix is shown as recorded; click a cell to plot that pair.
                      Choose “Edit matrix” to make an editable copy.
                    </p>
                  )}
                  <MatrixEditor
                    spec={entry.spec}
                    reference={reference}
                    filter={channels}
                    labels={labels}
                    readOnly={entry.kind === 'acq'}
                    applied={overriding}
                    onChange={onEdit}
                  />
                </div>
                <div className="fsx-comp-plot" ref={plotRef}>
                  {!previewSample ? (
                    <p className="fsx-error fsx-comp-note">
                      No sample in {groupName} has every detector of this matrix, so it cannot be
                      previewed.
                    </p>
                  ) : plotMode === 'single' ? (
                    pair && (
                      <>
                        {previewHead(`${nameOf(pair.x)} × ${nameOf(pair.y)}`)}
                        {previewNote}
                        {!preview.error && (
                          <PairPlot
                            sampleId={previewSample.id}
                            xParam={pair.x}
                            yParam={pair.y}
                            engineId={preview.engineId}
                            version={preview.version}
                            size={singleSize(plotBox, wide)}
                          />
                        )}
                      </>
                    )
                  ) : (
                    <section className="fsx-pairgrid-wrap" aria-label="All detector pairs">
                      {previewHead(`All pairs · ${previewSample.name}`)}
                      <span className="fsx-faint" style={{ fontSize: 11 }}>
                        row detector on x, column detector on y · click a plot to select its cell
                      </span>
                      {previewNote}
                      {!preview.error && (
                        <PairGrid
                          sampleId={previewSample.id}
                          preview={preview}
                          detectors={entry.spec.detectors}
                          shown={shown}
                          labels={labels}
                          active={cell}
                          onPick={(row, col) => setCell({ row, col })}
                        />
                      )}
                    </section>
                  )}
                </div>
              </div>
            ) : (
              <EmptyState
                icon={Sigma}
                title="No matrix yet"
                hint="These files carry no acquisition matrix. Start a blank one, then import a file or compute one from single-stain controls."
                action={{ label: 'New matrix', onClick: startEdit }}
                style={{ flex: 1, minHeight: 200 }}
              />
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/** Matrix name field: an empty name is not stored; leaving the field puts the old one back. */
function MatrixName({ name, onRename }: { name: string; onRename: (n: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const empty = draft !== null && draft.trim() === ''
  return (
    <>
      <input
        className="fsx-input"
        aria-label="Matrix name"
        aria-invalid={empty || undefined}
        title={empty ? 'A matrix needs a name' : 'Rename this matrix'}
        value={draft ?? name}
        onChange={(e) => {
          setDraft(e.target.value)
          if (e.target.value.trim()) onRename(e.target.value)
        }}
        onBlur={() => setDraft(null)}
      />
      {empty && (
        <span className="fsx-error" role="alert">
          A matrix needs a name
        </span>
      )}
    </>
  )
}

/** Paste or file import: shows how the text will be read (units, detectors) before it is added. */
function MatrixInput({
  initial,
  detectors,
  onAdd,
  onCancel,
}: {
  initial: string
  /** The samples' fluorescence detectors, used for a block without detector names. */
  detectors: string[]
  onAdd: (spec: CompSpec) => void
  onCancel: () => void
}) {
  const [text, setText] = useState(initial)
  const [units, setUnits] = useState<Units | null>(null)
  const r = text.trim() ? parseMatrixText(text, { units: units ?? undefined, detectors }) : null
  const shownUnits = r?.ok ? r.units : (units ?? 'percent')
  return (
    <section className="fsx-matrix-input" aria-label="Paste matrix">
      <textarea
        className="fsx-paste"
        aria-label="Matrix text"
        placeholder="Header row of detector names, then one row per detector (CSV, TSV, FlowJo .mtx or Gating-ML)"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="fsx-toolbar" style={{ border: 0, padding: '6px 0', flexWrap: 'wrap' }}>
        <fieldset className="fsx-units">
          <legend className="fsx-muted">Values are</legend>
          {(['percent', 'fraction'] as const).map((u) => (
            <label key={u}>
              <input
                type="radio"
                name="fsx-units"
                checked={shownUnits === u}
                onChange={() => setUnits(u)}
              />{' '}
              {u === 'percent' ? 'Percent (diagonal 100)' : 'Fraction (diagonal 1)'}
              {r?.ok && r.guessed === u && <span className="fsx-faint"> · detected</span>}
            </label>
          ))}
        </fieldset>
        {r && !r.ok && (
          <span className="fsx-error" role="alert">
            {r.error}
          </span>
        )}
        {r?.ok && (
          <span className="fsx-muted">
            {r.spec.detectors.length}×{r.spec.detectors.length} matrix, read as {r.units}
          </span>
        )}
      </div>
      {r?.ok && r.headerless && (
        <p className="fsx-error fsx-comp-note" role="alert">
          No detector names in this text: rows and columns will be mapped, in order, to the samples’
          fluorescence detectors {r.spec.detectors.join(', ')}. Check the order before adding.
        </p>
      )}
      <div className="fsx-toolbar" style={{ border: 0, padding: '0 0 6px' }}>
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
          disabled={!r?.ok}
          onClick={() => r?.ok && onAdd(r.spec)}
        >
          {r?.ok && r.headerless ? 'Add with these detectors' : 'Add matrix'}
        </button>
        <button type="button" className="fsx-btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  )
}

/** Square side of the single preview plot: fits the plot column (beside the matrix) or a modest
 *  square above it on narrow screens. */
function singleSize({ w, h }: { w: number; h: number }, wide: boolean): number {
  const width = Math.floor(w) || 340
  if (!wide)
    return Math.max(220, Math.min(width, 380, Math.round((window.innerHeight || 800) * 0.45)))
  // Room for the title row, the note and the plot's own status line.
  const height = h > 0 ? Math.floor(h) - 90 : 720
  return Math.max(220, Math.min(width, height, 900))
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
  const nameOf = (d: string) => (labels[d] ? `${d} · ${labels[d]}` : d)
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
          <div key={`h${c}`} className="fsx-pairgrid-h" title={nameOf(detectors[c] as string)}>
            {head(detectors[c] as string)}
          </div>
        ))}
        {shown.map((r) => {
          const rn = detectors[r] as string
          return [
            <div key={`r${r}`} className="fsx-pairgrid-h fsx-pairgrid-rh" title={nameOf(rn)}>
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
