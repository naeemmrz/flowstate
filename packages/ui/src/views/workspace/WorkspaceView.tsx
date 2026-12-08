import {
  DEFAULT_GROUP_ID,
  type GroupRule,
  newId,
  type SampleDoc,
  useWorkspace,
} from '@flowstate/state'
import { useAtom, useSetAtom } from 'jotai'
import {
  FileUp,
  FolderInput,
  FolderPlus,
  ListFilter,
  Plus,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react'
import {
  type DragEvent,
  Fragment,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { commands, formatShortcut } from '../../commands/registry'
import { EmptyState, IconButton, PanelHeader } from '../../design-system/components'
import { useProjectCommands } from '../../project'
import { RecentProjects } from '../../project/ProjectDialogs'
import { useRecent } from '../../project/recent'
import '../../project/ui.css'
import { removeSampleFromEngine, useRuntime } from '../../runtime'
import { selectedGroupAtom, selectedSampleAtom, toastAtom, viewAtom } from '../../shell/atoms'
import { GettingStarted } from '../../shell/GettingStarted'
import { FLOWJO_GROUPS_TAG } from '../../wsp/convert'
import { isIdentity } from '../compensation/spillover'
import { ContextMenu } from '../gating/ContextMenu'
import { KeywordColumnPicker } from './ColumnPicker'
import { collectDroppedFiles, collectDroppedGroups, SAMPLE_DRAG_MIME } from './dnd'
import { moveNeedsAsk, moveSamplesTo, WorkspaceDialogs } from './GroupDialogs'
import { describeRule, ruleResort } from './groupRules'
import { mergeReports, onlyWorkspaces, runGroupedImport, runImport } from './importFlow'
import { nameList } from './MemoryPrompt'
import { loadSampleSet } from './sampleData'
import {
  compLabel,
  findDuplicates,
  groupLabel,
  keywordLabel,
  keywordNames,
  measuredParams,
  rangeBetween,
  type Sort,
  type SortKey,
  sortSamples,
  subsampleNote,
  tagNames,
  uniqueName,
} from './samples'
import { matchSampleTable, nameParts, parseSampleTable, scrollTail } from './sampleTable'
import {
  importReportAtom,
  useWsColumns,
  wsDialogAtom,
  wsInspectAtom,
  wsSelectionAtom,
} from './state'
import { WarningList } from './WarningList'
import { openWorkspaceFile, WspImportPanel } from './WspImport'
import { summarisePerSample } from './warnings'
import { wspImportAtom } from './wspState'
import './workspace.css'
import { confirmDelete } from '../../shell/settings'

/** Fit the first gating plot to its data once the gating view opens (after "Try with sample data"). */
function fitWhenGatingOpens() {
  const off = commands.subscribe(() => {
    if (!commands.get('gating.fit')) return
    off()
    setTimeout(() => void commands.run('gating.fit'), 400)
  })
}

/** Focus the first row of the sample table once it renders. */
function focusFirstRow() {
  requestAnimationFrame(() =>
    document.querySelector<HTMLElement>('.fsx-ws-table tbody tr')?.focus({ preventScroll: true }),
  )
}

const fmtSize = (b: number) =>
  b >= 1e9
    ? `${(b / 1e9).toFixed(1)} GB`
    : b >= 1e6
      ? `${(b / 1e6).toFixed(1)} MB`
      : `${Math.max(1, Math.round(b / 1e3))} kB`

let removeBatch = 0
/** Remove samples as one undo step. */
export async function removeSamples(ids: string[]): Promise<boolean> {
  if (ids.length === 0) return false
  if (!(await confirmDelete(ids.length === 1 ? 'this sample' : `${ids.length} samples`)))
    return false
  const ws = useWorkspace.getState()
  const key = `remove-samples:${++removeBatch}`
  for (const id of ids) {
    ws.dispatch({ type: 'removeSample', id }, key)
    void removeSampleFromEngine(id)
  }
  return true
}

/** Columns the cells of a pasted block go to: `from` and the tag columns after it. */
const tagColumnsFrom = (columns: string[], from: string) =>
  columns.slice(columns.indexOf(from)).filter((c) => c.startsWith('tag:'))

export function WorkspaceView() {
  useProjectCommands()
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const importing = useRuntime((s) => s.importing)
  const importFiles = useRuntime((s) => s.importFiles)
  const [groupId, setGroupId] = useAtom(selectedGroupAtom)
  const [selection, setSelection] = useAtom(wsSelectionAtom)
  const [selected, setSelected] = useAtom(selectedSampleAtom)
  const [columns, setColumns] = useWsColumns()
  const [report, setReport] = useAtom(importReportAtom)
  const setView = useSetAtom(viewAtom)
  const setInspect = useSetAtom(wsInspectAtom)
  const setToast = useSetAtom(toastAtom)
  const toast = useCallback((text: string) => setToast({ id: Date.now(), text }), [setToast])
  const [colMenu, setColMenu] = useState<{ x: number; y: number; col: string } | null>(null)
  const [rowMenu, setRowMenu] = useState<{ x: number; y: number; ids: string[] } | null>(null)
  const setDialog = useSetAtom(wsDialogAtom)
  const tableRef = useRef<HTMLTableElement>(null)
  const wrapRef = useRef<HTMLElement>(null)
  const { offRight, scrollToEnd, revealNext } = useColumnReveal(wrapRef, tableRef, columns)
  const tableInput = useRef<HTMLInputElement>(null)
  const [sort, setSort] = useState<Sort | null>(null)
  const [dropping, setDropping] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [addingTag, setAddingTag] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const wspInput = useRef<HTMLInputElement>(null)
  const [wsp, setWsp] = useAtom(wspImportAtom)
  const engine = useRuntime((s) => s.engine)
  const hasRecent = useRecent((s) => s.list.length > 0)

  const allSamples = useMemo(
    () => doc.sampleOrder.flatMap((id) => (doc.samples[id] ? [doc.samples[id] as SampleDoc] : [])),
    [doc.sampleOrder, doc.samples],
  )
  const groupName = useCallback((id: string) => doc.groups[id]?.name ?? '', [doc.groups])
  const visible = useMemo(
    () =>
      sortSamples(
        groupId ? allSamples.filter((s) => s.groupId === groupId) : allSamples,
        sort,
        groupName,
      ),
    [allSamples, groupId, sort, groupName],
  )
  const order = useMemo(() => visible.map((s) => s.id), [visible])
  const dups = useMemo(() => findDuplicates(allSamples), [allSamples])
  // Actions only ever touch rows the user can see.
  const visibleSel = useMemo(() => {
    const shown = new Set(order)
    return selection.filter((id) => shown.has(id))
  }, [selection, order])

  // A new group filter starts with nothing selected.
  const prevGroup = useRef(groupId)
  useEffect(() => {
    if (prevGroup.current === groupId) return
    prevGroup.current = groupId
    setSelection([])
  }, [groupId, setSelection])
  // The filtered group was removed (delete, undo of "New group"): show all groups.
  useEffect(() => {
    if (groupId && !doc.groups[groupId]) setGroupId(null)
  }, [groupId, doc.groups, setGroupId])

  const doImport = useCallback(
    async (files: File[], skipped: string[] = [], target?: string) => {
      if (files.length === 0 && skipped.length === 0) return
      const startedAt = Date.now()
      const r = await runImport(files, skipped, target ?? groupId ?? DEFAULT_GROUP_ID)
      if (!onlyWorkspaces(r)) setReport((prev) => mergeReports(prev, r, startedAt))
      if (r.added > 0) focusFirstRow()
      return r
    },
    [groupId, setReport],
  )

  const loadSamples = useCallback(async () => {
    const base = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/'
    let basic = false
    try {
      basic = localStorage.getItem('flowstate.samples') === 'basic'
    } catch {
      // storage unavailable: use the full sample data
    }
    const loading = { id: Date.now(), text: 'Loading the sample data…' }
    setToast(loading)
    const set = await loadSampleSet(base, undefined, basic)
    const startedAt = Date.now()
    const { report: r } = await runGroupedImport(
      { groups: set.groups, loose: set.loose, skipped: [] },
      groupId ?? DEFAULT_GROUP_ID,
    )
    setToast((cur) => (cur?.id === loading.id ? null : cur))
    if (!onlyWorkspaces(r)) setReport((prev) => mergeReports(prev, r, startedAt))
    if (r.added > 0) focusFirstRow()
    const st = useWorkspace.getState()
    const key = `sample-tags:${startedAt}`
    for (const id of st.doc.sampleOrder) {
      const nm = st.doc.samples[id]?.name ?? ''
      const tags = set.tags[nm] ?? set.tags[`${nm}.fcs`]
      if (tags)
        for (const [k, v] of Object.entries(tags))
          st.dispatch({ type: 'setSampleTag', id, key: k, value: v }, key)
    }
    if (set.tagColumns.length > 0)
      setColumns(
        (cur) => [...cur, ...set.tagColumns.map((t) => `tag:${t}`).filter((c) => !cur.includes(c))],
        key,
      )
    // The first sample opens in gating, fitted to its data.
    const first = useWorkspace.getState().doc.sampleOrder[0]
    // (current, not ticked: a ticked row would make the red "Remove 1" the first thing in view)
    if (r.added > 0 && first) {
      setSelected(first)
      fitWhenGatingOpens()
    }
  }, [groupId, setReport, setColumns, setToast, setSelected])

  // "Move to group" (M) acts on the selected rows, or the current row.
  const moveIds =
    visibleSel.length > 0 ? visibleSel : selected && order.includes(selected) ? [selected] : []
  const live = useRef({ moveIds, order, setSelection })
  live.current = { moveIds, order, setSelection }
  useEffect(
    () =>
      commands.registerAll([
        {
          id: 'workspace.moveToGroup',
          title: 'Move selected samples to group…',
          group: 'Workspace',
          shortcut: 'm',
          enabled: () => live.current.moveIds.length > 0,
          run: () => {
            const ids = live.current.moveIds
            if (ids.length) setDialog({ kind: 'move', sampleIds: ids })
          },
        },
        {
          id: 'workspace.selectAll',
          title: 'Select all samples',
          group: 'Workspace',
          shortcut: 'mod+a',
          // Text fields keep the native select-all.
          when: () => {
            const a = document.activeElement
            const typing =
              a instanceof HTMLElement &&
              (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))
            return !typing && live.current.order.length > 0
          },
          run: () => live.current.setSelection(live.current.order),
        },
        {
          id: 'workspace.groupFromRule',
          title: 'New group from a keyword rule…',
          group: 'Workspace',
          run: () => setDialog({ kind: 'rule', groupId: null }),
        },
      ]),
    [setDialog],
  )

  const onDropFiles = async (e: DragEvent) => {
    e.preventDefault()
    setDropping(false)
    if (e.dataTransfer.types.includes(SAMPLE_DRAG_MIME)) return
    const dropped = await collectDroppedGroups(e.dataTransfer)
    if (dropped.groups.length === 0) return doImport(dropped.loose, dropped.skipped)
    const startedAt = Date.now()
    const { report, groupId: gid } = await runGroupedImport(dropped, groupId ?? DEFAULT_GROUP_ID)
    if (!onlyWorkspaces(report)) setReport((prev) => mergeReports(prev, report, startedAt))
    if (gid) setGroupId(gid)
  }

  const click = (e: React.MouseEvent, id: string) => {
    if (e.shiftKey && selected) setSelection(rangeBetween(order, selected, id))
    else if (e.metaKey || e.ctrlKey)
      setSelection(selection.includes(id) ? selection.filter((x) => x !== id) : [...selection, id])
    else setSelection([id])
    setSelected(id)
    setInspect('sample')
  }

  const toggle = (id: string) => {
    if (selection.includes(id)) setSelection(selection.filter((x) => x !== id))
    else {
      setSelection([...selection, id])
      setSelected(id)
      setInspect('sample')
    }
  }

  const focusTag = (col: string, row: number) => {
    const el = tableRef.current?.querySelector<HTMLInputElement>(
      `input[data-tag="${CSS.escape(col)}"][data-row="${row}"]`,
    )
    el?.focus()
    el?.select()
  }
  /** Enter / Tab move down the tag column (Shift: up), like a spreadsheet. */
  const tagKey = (col: string, row: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' && e.key !== 'Tab') return
    const next = row + (e.shiftKey ? -1 : 1)
    if (next < 0 || next >= visible.length) {
      if (e.key === 'Enter') e.currentTarget.blur()
      return
    }
    e.preventDefault()
    focusTag(col, next)
  }
  /** A pasted block (lines × tab-separated cells) fills rows down and tag columns across. */
  const tagPaste = (col: string, row: number, text: string): boolean => {
    const lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')
    if (lines.length < 2 && !text.includes('\t')) return false
    const cols = tagColumnsFrom(columns, col)
    const key = `paste:${Date.now()}`
    let filled = 0
    lines.forEach((line, i) => {
      const s = visible[row + i]
      if (!s) return
      filled++
      line.split('\t').forEach((cell, j) => {
        const c = cols[j]
        if (c)
          dispatch(
            { type: 'setSampleTag', id: s.id, key: c.slice(4), value: cell.trim() || null },
            key,
          )
      })
    })
    if (filled < lines.length)
      toast(`Pasted ${filled} rows; ${lines.length - filled} more lines had no sample row`)
    return true
  }

  const addTagColumn = (raw: string) => {
    const shown = columns.filter((c) => c.startsWith('tag:')).map((c) => c.slice(4))
    const name = uniqueName(raw, shown)
    if (name !== raw) toast(`There is already a column "${raw}"; added "${name}"`)
    revealNext()
    setColumns([...columns, `tag:${name}`])
  }
  const importSampleTable = async (file: File) => {
    // an older import report must not shadow this action's feedback
    setReport(null)
    const text = await file.text()
    // NUL or replacement characters in the start: a binary file (FCS, zip, image), not text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: NUL marks a binary file
    if (/^FCS\d|[\u0000\ufffd]/.test(text.slice(0, 2000))) {
      toast(
        `${file.name} is not a table file: it looks like binary data. Use a CSV or TSV with a header line and one line per sample`,
      )
      return
    }
    const table = parseSampleTable(text)
    if (!table) {
      toast(`${file.name} is not a sample table: it needs a header line and one line per sample`)
      return
    }
    const m = matchSampleTable(
      table,
      doc.sampleOrder.map((id) => ({ id, name: doc.samples[id]?.name ?? '' })),
    )
    if (m.matched === 0) {
      toast(`No sample name in the "${m.keyColumn}" column of ${file.name} matches this project`)
      return
    }
    const key = `sample-table:${Date.now()}`
    // existing tag values the table changes are reported (one undo step restores them)
    const changed = m.assignments.filter((a) => {
      const old = doc.samples[a.id]?.tags
      const k = Object.keys(old ?? {}).find((t) => t.toLowerCase() === a.key.toLowerCase())
      return k !== undefined && (old?.[k] ?? '') !== '' && old?.[k] !== a.value
    }).length
    // a column "patient" next to an existing tag "Patient" fills that tag
    const known = new Map(
      [...new Set(doc.sampleOrder.flatMap((id) => Object.keys(doc.samples[id]?.tags ?? {})))].map(
        (t) => [t.toLowerCase(), t],
      ),
    )
    const tagName = (t: string) => known.get(t.toLowerCase()) ?? t
    for (const a of m.assignments)
      dispatch({ type: 'setSampleTag', id: a.id, key: tagName(a.key), value: a.value }, key)
    const shown = new Set(columns)
    setColumns(
      [...columns, ...m.tags.map((t) => `tag:${tagName(t)}`).filter((c) => !shown.has(c))],
      key,
    )
    // groups made from a tag rule follow the new values (same undo step)
    const tagged = [...new Set(m.assignments.map((a) => a.id))]
    const resort = ruleResort(useWorkspace.getState().doc, tagged, DEFAULT_GROUP_ID)
    let regrouped = 0
    for (const [gid, ids] of resort) {
      moveSamplesTo(ids, gid, 'keep', key)
      regrouped += ids.length
    }
    toast(
      `Added ${m.tags.join(', ')} to ${m.matched} sample${m.matched === 1 ? '' : 's'}` +
        (regrouped > 0
          ? `; ${regrouped} sample${regrouped === 1 ? '' : 's'} moved to the group${resort.size === 1 ? '' : 's'} whose rule they now match`
          : '') +
        (changed > 0
          ? `; changed ${changed} existing value${changed === 1 ? '' : 's'} (${formatShortcut('mod+z')} undoes it)`
          : '') +
        (m.unmatched.length > 0 ? `; ${m.unmatched.length} table rows matched no sample` : '') +
        (m.duplicates > 0 ? `; ${m.duplicates} repeated rows (the last one counts)` : ''),
    )
  }
  const closeReport = useCallback(() => setReport(null), [setReport])
  const removeColumn = (col: string) => {
    setColumns(columns.filter((c) => c !== col))
    if (sort?.key === col) setSort(null)
  }

  const onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return
    const idx = selected ? order.indexOf(selected) : -1
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const next =
        order[Math.max(0, Math.min(order.length - 1, idx + (e.key === 'ArrowDown' ? 1 : -1)))]
      if (next) {
        setSelected(next)
        tableRef.current
          ?.querySelector<HTMLElement>(`tr[data-id="${CSS.escape(next)}"]`)
          ?.focus({ preventScroll: false })
        if (e.shiftKey && selected)
          setSelection(rangeBetween(order, selection[0] ?? selected, next))
        else setSelection([next])
      }
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && visibleSel.length > 0) {
      e.preventDefault()
      void removeSamples(visibleSel).then((ok) => ok && setSelection([]))
    } else if (e.key === 'F2' && selected) {
      setRenaming(selected)
    } else if (e.key === 'Enter' && selected) {
      setView('gating')
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      setSelection(order)
    }
  }

  const headerSort = (key: SortKey) =>
    setSort((s) =>
      s?.key === key ? (s.dir === 'asc' ? { key, dir: 'desc' } : null) : { key, dir: 'asc' },
    )
  const arrow = (key: SortKey) => (sort?.key === key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : '')
  const extra = columns
  const availableKw = keywordNames(allSamples).filter((k) => !columns.includes(`kw:${k}`))
  const availableTags = tagNames(allSamples).filter((k) => !columns.includes(`tag:${k}`))

  const colLabel = (c: string) => c.slice(c.indexOf(':') + 1)
  const colTitle = (c: string) => (c.startsWith('kw:') ? keywordLabel(colLabel(c)) : colLabel(c))
  const empty = allSamples.length === 0

  return (
    <div className="fsx-ws">
      <GroupsPane
        groupId={groupId}
        setGroupId={(g) => {
          setGroupId(g)
          setInspect('group')
        }}
        onImport={doImport}
        toast={toast}
      />
      <section
        className="fsx-ws-main"
        aria-label="Samples and import"
        data-drop={dropping}
        data-review={wsp?.stage === 'review'}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes(SAMPLE_DRAG_MIME)) {
            e.preventDefault()
            setDropping(true)
          }
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDropping(false)
        }}
        onDrop={(e) => void onDropFiles(e)}
      >
        <div className="fsx-toolbar" role="toolbar" aria-label="Workspace actions">
          <button
            type="button"
            className={empty ? 'fsx-btn' : 'fsx-btn fsx-btn-primary'}
            onClick={() => fileInput.current?.click()}
          >
            <FileUp size={14} /> Import FCS files…
          </button>
          <input
            ref={fileInput}
            data-testid="fcs-input"
            type="file"
            accept=".fcs,.lmd"
            multiple
            hidden
            onChange={(e) => {
              void doImport(Array.from(e.target.files ?? []))
              e.target.value = ''
            }}
          />
          <button
            type="button"
            className="fsx-btn"
            disabled={!engine}
            aria-label="Import FlowJo workspace / Gating-ML…"
            data-tip="Import a FlowJo workspace (.wsp) or a Gating-ML file"
            onClick={() => wspInput.current?.click()}
          >
            <FileUp size={14} /> FlowJo / Gating-ML…
          </button>
          <input
            ref={wspInput}
            data-testid="wsp-input"
            type="file"
            accept=".wsp,.xml"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f && engine) void openWorkspaceFile(f, engine, setWsp)
              e.target.value = ''
            }}
          />
          <button
            type="button"
            className="fsx-btn"
            disabled={empty}
            data-tip={
              empty
                ? 'Import samples first: a sample table adds tags to the samples already here'
                : 'Add tags to the samples from a CSV or TSV table: one row per sample, matched by file name'
            }
            onClick={() => tableInput.current?.click()}
          >
            <FileUp size={14} /> Sample table…
          </button>
          <input
            ref={tableInput}
            data-testid="table-input"
            type="file"
            accept=".csv,.tsv,.txt"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void importSampleTable(f)
              e.target.value = ''
            }}
          />
          <KeywordColumnPicker
            names={availableKw}
            onPick={(k) => {
              revealNext()
              setColumns([...columns, `kw:${k}`])
            }}
          />
          {addingTag ? (
            <input
              className="fsx-input"
              // biome-ignore lint/a11y/noAutofocus: inline entry opened by the user
              autoFocus
              aria-label="New column name"
              placeholder="Column name, e.g. Donor"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && e.currentTarget.value.trim()) {
                  addTagColumn(e.currentTarget.value.trim())
                  setAddingTag(false)
                } else if (e.key === 'Escape') setAddingTag(false)
              }}
              onBlur={() => setAddingTag(false)}
            />
          ) : (
            <button
              type="button"
              className="fsx-btn"
              disabled={empty}
              data-tip={
                empty
                  ? 'Import samples first'
                  : 'Add an empty column (e.g. Donor, Stim) to fill in per sample; works without a selection'
              }
              onClick={() => setAddingTag(true)}
            >
              <Plus size={14} /> Add column…
            </button>
          )}
          {availableTags.length > 0 && (
            <select
              className="fsx-select"
              aria-label="Show tag column"
              value=""
              onChange={(e) => {
                if (!e.target.value) return
                revealNext()
                setColumns([...columns, `tag:${e.target.value}`])
              }}
            >
              <option value="">show tag…</option>
              {availableTags.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          )}
          <span className="fsx-spacer" />
          {/* Always laid out (hidden when nothing is selected) so selecting never reflows the toolbar. */}
          <button
            type="button"
            className="fsx-btn fsx-btn-danger"
            style={visibleSel.length > 0 ? undefined : { visibility: 'hidden' }}
            disabled={visibleSel.length === 0}
            aria-hidden={visibleSel.length === 0}
            onClick={() => {
              void removeSamples(visibleSel).then((ok) => ok && setSelection([]))
            }}
          >
            <Trash2 size={14} /> Remove {visibleSel.length}
          </button>
          {offRight > 0 && (
            <button
              type="button"
              className="fsx-btn fsx-ws-more"
              data-testid="ws-more-columns"
              data-tip="The table is wider than the panel: scroll sideways to see these columns"
              onClick={scrollToEnd}
            >
              {offRight} more column{offRight === 1 ? '' : 's'} →
            </button>
          )}
          <span className="fsx-muted fs-num fsx-ws-count">
            {visible.length} sample{visible.length === 1 ? '' : 's'}
          </span>
        </div>
        {wsp && <WspImportPanel />}
        {empty && importFiles.length === 0 ? (
          <div className="fsx-ws-drop">
            <EmptyState
              icon={FileUp}
              title="Drop FCS files, folders, a FlowJo workspace or a .flowstate project here"
              hint="FCS 2.0 to 3.1, from fluorescence or mass cytometers."
              action={{ label: 'Import FCS files…', onClick: () => fileInput.current?.click() }}
              secondary={
                <>
                  <button
                    type="button"
                    className="fsx-btn"
                    data-testid="load-samples"
                    onClick={() => void loadSamples()}
                  >
                    Try with sample data
                  </button>
                  {hasRecent && (
                    <>
                      <h3 className="fs-recent-head">Recent projects</h3>
                      <RecentProjects />
                    </>
                  )}
                </>
              }
            />
            <GettingStarted />
          </div>
        ) : (
          <section
            ref={wrapRef}
            className="fsx-ws-table-wrap"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard navigation for the sample grid
            tabIndex={0}
            onKeyDown={onKey}
            aria-label="Samples"
          >
            <table className="fsx-ws-table" ref={tableRef}>
              <thead>
                <tr>
                  <th className="fsx-ws-check">
                    <input
                      type="checkbox"
                      aria-label="Select all"
                      checked={visible.length > 0 && visibleSel.length === visible.length}
                      ref={(el) => {
                        if (el)
                          el.indeterminate =
                            visibleSel.length > 0 && visibleSel.length < visible.length
                      }}
                      onChange={() =>
                        setSelection(visibleSel.length === visible.length ? [] : order)
                      }
                    />
                  </th>
                  <th className="fsx-ws-namecol" onClick={() => headerSort('name')}>
                    Name{arrow('name')}
                  </th>
                  <th className="fsx-r" onClick={() => headerSort('nEvents')}>
                    Events{arrow('nEvents')}
                  </th>
                  <th className="fsx-r" onClick={() => headerSort('params')}>
                    Params{arrow('params')}
                  </th>
                  <th className="fsx-ws-cyt" onClick={() => headerSort('cyt')}>
                    Cytometer{arrow('cyt')}
                  </th>
                  {groupId === null && (
                    <th className="fsx-ws-groupcol" onClick={() => headerSort('group')}>
                      Group{arrow('group')}
                    </th>
                  )}
                  {extra.map((c) => (
                    <th
                      key={c}
                      data-col={c}
                      className="fsx-ws-extra"
                      data-tip={colLabel(c)}
                      onClick={() => headerSort(c as SortKey)}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        setColMenu({ x: e.clientX, y: e.clientY, col: c })
                      }}
                    >
                      {c.startsWith('tag:') ? '# ' : ''}
                      {colTitle(c)}
                      {arrow(c as SortKey)}
                      <button
                        type="button"
                        className="fsx-ws-th-x"
                        aria-label={`Remove column ${colTitle(c)}`}
                        title="Remove column"
                        onClick={(e) => {
                          e.stopPropagation()
                          removeColumn(c)
                        }}
                      >
                        <X size={11} />
                      </button>
                    </th>
                  ))}
                  <th className="fsx-ws-comp" title="Compensation (spillover) matrix applied">
                    Compensation
                  </th>
                  <th className="fsx-ws-status">Status</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((s, i) => (
                  <SampleRow
                    key={s.id}
                    s={s}
                    row={i}
                    selected={selection.includes(s.id)}
                    showGroup={groupId === null}
                    columns={extra}
                    isDup={dups.has(s.id)}
                    renaming={renaming === s.id}
                    onRenamed={(name) => {
                      if (name && name !== s.name)
                        dispatch({ type: 'renameSample', id: s.id, name })
                      else if (!name) toast(`A sample needs a name; kept “${s.name}”`)
                      setRenaming(null)
                    }}
                    onClick={(e) => click(e, s.id)}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      const ids = visibleSel.includes(s.id) ? visibleSel : [s.id]
                      if (!visibleSel.includes(s.id)) setSelection([s.id])
                      setSelected(s.id)
                      setRowMenu({ x: e.clientX, y: e.clientY, ids })
                    }}
                    onToggle={() => toggle(s.id)}
                    onTagKey={tagKey}
                    onTagPaste={tagPaste}
                    onOpen={() => {
                      setSelected(s.id)
                      setView('gating')
                    }}
                    onDragStart={(e) => {
                      const ids = visibleSel.includes(s.id) ? visibleSel : [s.id]
                      e.dataTransfer.setData(SAMPLE_DRAG_MIME, JSON.stringify(ids))
                      e.dataTransfer.effectAllowed = 'move'
                    }}
                  />
                ))}
                {importFiles.map((f) => (
                  <tr key={f.id} className="fsx-ws-importing" data-testid="import-row">
                    <td className="fsx-ws-check" />
                    <td className="fsx-ws-namecol" title={f.name}>
                      <span className="fsx-ws-name">{f.name}</span>
                    </td>
                    <td
                      colSpan={4 + (groupId === null ? 1 : 0) + extra.length}
                      className="fsx-ws-importcell"
                    >
                      <span className="fsx-muted">
                        {f.reading ? 'Reading…' : 'Waiting'} · {fmtSize(f.size)}
                      </span>
                      <span
                        className="fsx-ws-bar"
                        role="progressbar"
                        aria-label={`Importing ${f.name}`}
                        data-state={f.reading ? 'reading' : 'queued'}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
        {report && importing === 0 && (
          <ImportReportPanel onClose={closeReport} onRetry={() => fileInput.current?.click()} />
        )}
        {!(empty && importFiles.length === 0) && <GettingStarted />}
      </section>
      {rowMenu && (
        <ContextMenu
          x={rowMenu.x}
          y={rowMenu.y}
          onClose={() => setRowMenu(null)}
          items={[
            {
              label: `Move ${rowMenu.ids.length === 1 ? '' : `${rowMenu.ids.length} samples `}to group…`,
              hint: 'M',
              icon: <FolderInput size={14} />,
              onSelect: () => setDialog({ kind: 'move', sampleIds: rowMenu.ids }),
            },
            ...doc.groupOrder
              .filter((g) => rowMenu.ids.some((id) => doc.samples[id]?.groupId !== g))
              .slice(0, 8)
              .map((g) => ({
                label: `Move to ${groupLabel(doc.groups[g]?.name ?? '')}`,
                onSelect: () =>
                  moveNeedsAsk(doc, rowMenu.ids, g)
                    ? setDialog({ kind: 'move', sampleIds: rowMenu.ids, to: g })
                    : toast(moveSamplesTo(rowMenu.ids, g)),
              })),
            null,
            {
              label: 'Open in Gating',
              onSelect: () => setView('gating'),
            },
            {
              label: `Remove ${rowMenu.ids.length === 1 ? 'sample' : `${rowMenu.ids.length} samples`}`,
              icon: <Trash2 size={14} />,
              danger: true,
              onSelect: () => {
                void removeSamples(rowMenu.ids).then((ok) => ok && setSelection([]))
              },
            },
          ]}
        />
      )}
      <WorkspaceDialogs />
      {colMenu && (
        <ContextMenu
          x={colMenu.x}
          y={colMenu.y}
          onClose={() => setColMenu(null)}
          items={[
            {
              label: 'Sort ascending',
              onSelect: () => setSort({ key: colMenu.col as SortKey, dir: 'asc' }),
            },
            {
              label: 'Sort descending',
              onSelect: () => setSort({ key: colMenu.col as SortKey, dir: 'desc' }),
            },
            null,
            {
              label: `Remove column ${colTitle(colMenu.col)}`,
              danger: true,
              onSelect: () => removeColumn(colMenu.col),
            },
          ]}
        />
      )}
    </div>
  )
}

function SampleRow(props: {
  s: SampleDoc
  row: number
  selected: boolean
  showGroup: boolean
  columns: string[]
  isDup: boolean
  renaming: boolean
  onRenamed: (name: string) => void
  onClick: (e: React.MouseEvent) => void
  onContextMenu: (e: React.MouseEvent) => void
  onToggle: () => void
  onTagKey: (col: string, row: number, e: KeyboardEvent<HTMLInputElement>) => void
  onTagPaste: (col: string, row: number, text: string) => boolean
  onOpen: () => void
  onDragStart: (e: DragEvent) => void
}) {
  const { s } = props
  const dispatch = useWorkspace((x) => x.dispatch)
  const comps = useWorkspace((x) => x.doc.compensations)
  const groups = useWorkspace((x) => x.doc.groups)
  const steps = useWorkspace((x) => x.doc.steps)
  const status = useRuntime((x) => x.status[s.id])
  const error = useRuntime((x) => x.errors[s.id])
  const comp = s.compensationId ? comps[s.compensationId] : undefined
  const group = groups[s.groupId]
  const [blank, setBlank] = useState(false)
  const tailored = Object.keys(group?.tailored[s.id] ?? {}).filter((g) => group?.gates[g]).length
  return (
    <tr
      aria-selected={props.selected}
      data-id={s.id}
      tabIndex={-1}
      draggable
      onDragStart={props.onDragStart}
      onClick={props.onClick}
      onContextMenu={props.onContextMenu}
      onDoubleClick={props.onOpen}
    >
      <td className="fsx-ws-check">
        <input
          type="checkbox"
          aria-label={`Select ${s.name}`}
          checked={props.selected}
          onClick={(e) => e.stopPropagation()}
          onChange={props.onToggle}
        />
      </td>
      <td className="fsx-name fsx-ws-namecol" title={s.name}>
        {props.renaming ? (
          <>
            <input
              className="fsx-input fsx-ws-cell-input"
              // biome-ignore lint/a11y/noAutofocus: inline rename opened by the user
              autoFocus
              aria-label="Sample name"
              aria-invalid={blank || undefined}
              defaultValue={s.name}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setBlank(!e.currentTarget.value.trim())}
              onBlur={(e) => {
                setBlank(false)
                props.onRenamed(e.currentTarget.value.trim())
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') props.onRenamed(e.currentTarget.value.trim())
                if (e.key === 'Escape') props.onRenamed(s.name)
              }}
            />
            {blank && (
              <span className="fsx-error" role="alert" style={{ fontSize: 11 }}>
                A sample needs a name; leaving the field keeps “{s.name}”
              </span>
            )}
          </>
        ) : (
          <>
            <span className="fsx-ws-nm">
              <span className="fsx-ws-nm-head">{nameParts(s.name)[0]}</span>
              <span className="fsx-ws-nm-tail">{nameParts(s.name)[1]}</span>
            </span>{' '}
            {props.isDup && (
              <span
                className="fsx-chip fsx-chip-warn"
                title="Same name and event count as another sample"
              >
                duplicate
              </span>
            )}
            {tailored > 0 && (
              <span
                className="fsx-chip fsx-chip-accent"
                data-testid="tailored-badge"
                data-tip={`This sample has its own version of ${tailored} gate${tailored === 1 ? '' : 's'} (open the inspector to revert to the group gate)`}
              >
                tailored {tailored}
              </span>
            )}{' '}
            {s.every && (
              <span
                className="fsx-chip fsx-chip-warn"
                data-testid="subsample-chip"
                data-tip={subsampleNote(s.every)}
                title={subsampleNote(s.every)}
              >
                subsample 1/{s.every}
              </span>
            )}
          </>
        )}
      </td>
      <td className="fsx-r">
        {s.nEvents === 0 ? (
          <span
            className="fsx-chip fsx-chip-warn"
            data-testid="zero-events"
            title="This file has no events; there is nothing to gate"
          >
            <TriangleAlert size={12} aria-hidden="true" /> 0 events
          </span>
        ) : (
          s.nEvents.toLocaleString()
        )}
      </td>
      <td className="fsx-r" title="Measured parameters (analysis columns not counted)">
        {measuredParams(s.params, steps)}
      </td>
      <td className="fsx-ws-cyt">{s.keywords.$CYT ?? ''}</td>
      {props.showGroup && (
        <td className="fsx-ws-groupcell" title={groupLabel(groups[s.groupId]?.name ?? '')}>
          {groupLabel(groups[s.groupId]?.name ?? '')}
        </td>
      )}
      {props.columns.map((c) =>
        c.startsWith('tag:') ? (
          <td key={c}>
            <input
              className="fsx-input fsx-ws-cell-input"
              aria-label={`${c.slice(4)} for ${s.name}`}
              data-tag={c}
              data-row={props.row}
              value={s.tags[c.slice(4)] ?? ''}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => props.onTagKey(c, props.row, e)}
              onPaste={(e) => {
                if (props.onTagPaste(c, props.row, e.clipboardData.getData('text')))
                  e.preventDefault()
              }}
              onChange={(e) =>
                dispatch(
                  {
                    type: 'setSampleTag',
                    id: s.id,
                    key: c.slice(4),
                    value: e.target.value || null,
                  },
                  `tag:${s.id}:${c}`,
                )
              }
            />
          </td>
        ) : (
          <td key={c} className="fsx-ws-kwcell" title={s.keywords[c.slice(3)] ?? ''}>
            {s.keywords[c.slice(3)] ?? ''}
          </td>
        ),
      )}
      <td className="fsx-ws-comp">
        {comp ? (
          <span
            className={`fsx-chip ${comp.origin === 'acquisition' && isIdentity(comp.spec) ? '' : 'fsx-chip-ok'}`}
            title={
              comp.origin === 'acquisition' && isIdentity(comp.spec)
                ? `${compLabel(comp)}: an identity matrix, so compensation changes nothing`
                : compLabel(comp)
            }
          >
            {/* short for the narrow column; the tip names it as Compensation does */}
            {comp.origin === 'acquisition' ? 'From file' : comp.name}
          </span>
        ) : s.spillover ? (
          <span className="fsx-chip fsx-chip-warn">matrix not applied</span>
        ) : (
          <span className="fsx-chip">none</span>
        )}
      </td>
      <td className="fsx-ws-status">
        {status === 'ready' && <span className="fsx-chip fsx-chip-ok">ready</span>}
        {status === 'loading' && <span className="fsx-chip">loading…</span>}
        {status === 'missing' && (
          <span className="fsx-chip fsx-chip-bad" title={error}>
            data missing
          </span>
        )}
        {status === 'error' && (
          <span className="fsx-chip fsx-chip-bad" title={error}>
            error
          </span>
        )}
        {!status && <span className="fsx-chip">pending</span>}
      </td>
    </tr>
  )
}

function GroupsPane(props: {
  groupId: string | null
  setGroupId: (g: string | null) => void
  onImport: (files: File[], skipped: string[], groupId: string) => Promise<unknown>
  toast: (text: string) => void
}) {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const [adding, setAdding] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; gid: string } | null>(null)
  const setDialog = useSetAtom(wsDialogAtom)

  const count = (gid: string | null) =>
    Object.values(doc.samples).filter((s) => gid === null || s.groupId === gid).length
  // a FlowJo import put its samples in the groups owning their gates, emptying "All samples"
  const movedByFlowJo = Object.values(doc.samples).some((s) => s.tags[FLOWJO_GROUPS_TAG])

  const onDrop = async (e: DragEvent, gid: string) => {
    e.preventDefault()
    e.stopPropagation()
    setDropTarget(null)
    const raw = e.dataTransfer.getData(SAMPLE_DRAG_MIME)
    if (raw) {
      const ids = JSON.parse(raw) as string[]
      // copying or replacing a gate tree is asked first
      if (moveNeedsAsk(useWorkspace.getState().doc, ids, gid))
        setDialog({ kind: 'move', sampleIds: ids, to: gid })
      else props.toast(moveSamplesTo(ids, gid))
    } else {
      const { fcs, skipped } = await collectDroppedFiles(e.dataTransfer)
      props.setGroupId(gid)
      await props.onImport(fcs, skipped, gid)
    }
  }

  /** `name`, suffixed when another group already has it. */
  const freeName = (name: string, except?: string) => {
    const taken = Object.values(doc.groups)
      .filter((g) => g.id !== except)
      .map((g) => g.name)
    const free = uniqueName(name, taken)
    if (free !== name) props.toast(`There is already a group "${name}"; named it "${free}"`)
    return free
  }

  const deleteGroup = async (gid: string, name: string) => {
    const n = count(gid)
    const moved = `${n} sample${n === 1 ? '' : 's'}`
    if (n > 0 && !(await confirmDelete(`group "${name}" (its ${moved} move to All samples)`)))
      return
    dispatch({ type: 'removeGroup', id: gid })
    if (props.groupId === gid) props.setGroupId(null)
    props.toast(
      n > 0
        ? `Deleted group ${name}; ${moved} moved to All samples · Ctrl+Z to undo`
        : `Deleted group ${name} · Ctrl+Z to undo`,
    )
  }

  // The "every group" filter only exists beside other groups: with the default group alone it
  // would list the same samples under a second, synonymous name.
  const single = doc.groupOrder.length <= 1
  const row = (gid: string | null, name: string) => (
    <div
      key={gid ?? 'all'}
      className={gid === null ? 'fsx-ws-group fsx-ws-group-every' : 'fsx-ws-group'}
      role="option"
      aria-selected={props.groupId === gid || (single && props.groupId === null)}
      {...(gid === null ? { 'data-tip': 'Show the samples of every group together' } : {})}
      {...(gid === DEFAULT_GROUP_ID && !single
        ? { 'data-tip': 'Samples that are not in any other group', 'data-empty': count(gid) === 0 }
        : {})}
      tabIndex={0}
      data-drop={gid !== null && dropTarget === gid}
      onClick={() => props.setGroupId(gid)}
      onKeyDown={(e) => e.key === 'Enter' && props.setGroupId(gid)}
      onDoubleClick={() => gid && gid !== DEFAULT_GROUP_ID && setRenaming(gid)}
      onContextMenu={(e) => {
        if (!gid) return
        e.preventDefault()
        setMenu({ x: e.clientX, y: e.clientY, gid })
      }}
      onDragOver={(e) => {
        if (gid !== null) {
          e.preventDefault()
          setDropTarget(gid)
        }
      }}
      onDragLeave={() => setDropTarget(null)}
      onDrop={(e) => gid !== null && void onDrop(e, gid)}
    >
      {renaming === gid && gid ? (
        <input
          className="fsx-input"
          // biome-ignore lint/a11y/noAutofocus: inline rename opened by the user
          autoFocus
          aria-label="Group name"
          defaultValue={name}
          onBlur={(e) => {
            const v = e.currentTarget.value.trim()
            if (v && v !== name) dispatch({ type: 'renameGroup', id: gid, name: freeName(v, gid) })
            setRenaming(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') setRenaming(null)
          }}
        />
      ) : (
        <>
          <span className="fsx-ws-group-name">{name}</span>
          {gid && doc.groups[gid]?.controls && (
            <span
              className="fsx-chip fsx-ws-group-chip"
              data-tip="Compensation controls: left out of analysis runs and all-sample exports"
            >
              controls
            </span>
          )}
          {gid && doc.groups[gid]?.rule && (
            <span
              className="fsx-ws-group-rule"
              role="img"
              aria-label={`Rule: ${describeRule(doc.groups[gid]?.rule as GroupRule)}`}
              data-tip={`Rule: ${describeRule(doc.groups[gid]?.rule as GroupRule)}; matching files imported later join this group`}
            >
              <ListFilter size={11} />
            </span>
          )}
          {gid && count(gid) === 0 && (doc.groups[gid]?.gateOrder.length ?? 0) > 0 && (
            <span className="fsx-faint" data-tip="Empty group; its gates are kept">
              (no samples)
            </span>
          )}
          <span className="fsx-ws-group-count">{count(gid)}</span>
          {gid && gid !== DEFAULT_GROUP_ID && (
            <button
              type="button"
              className="fsx-btn fsx-btn-ghost"
              style={{ height: 20, padding: '0 4px' }}
              aria-label={`Delete group ${name}`}
              onClick={(e) => {
                e.stopPropagation()
                void deleteGroup(gid, name)
              }}
            >
              <Trash2 size={12} />
            </button>
          )}
        </>
      )}
    </div>
  )

  return (
    <nav className="fsx-ws-groups" aria-label="Groups">
      <PanelHeader title="Groups">
        <IconButton
          icon={ListFilter}
          label="Create group from a keyword rule"
          onClick={() => setDialog({ kind: 'rule', groupId: null })}
        />
        <IconButton icon={FolderPlus} label="New group" onClick={() => setAdding(true)} />
      </PanelHeader>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            {
              label: doc.groups[menu.gid]?.rule ? 'Edit rule…' : 'Fill from a keyword rule…',
              icon: <ListFilter size={14} />,
              onSelect: () => setDialog({ kind: 'rule', groupId: menu.gid }),
            },
            {
              label: doc.groups[menu.gid]?.controls
                ? 'Not compensation controls'
                : 'Mark as compensation controls',
              hint: 'Controls are left out of analysis runs and all-sample exports',
              onSelect: () =>
                dispatch({
                  type: 'setGroupOptions',
                  id: menu.gid,
                  controls: !doc.groups[menu.gid]?.controls,
                }),
            },
            ...(menu.gid !== DEFAULT_GROUP_ID
              ? [
                  null,
                  { label: 'Rename', onSelect: () => setRenaming(menu.gid) },
                  {
                    label: 'Delete group',
                    icon: <Trash2 size={14} />,
                    danger: true,
                    onSelect: () =>
                      void deleteGroup(menu.gid, groupLabel(doc.groups[menu.gid]?.name ?? '')),
                  },
                ]
              : []),
          ]}
        />
      )}
      <div role="listbox" aria-label="Groups">
        {!single && row(null, 'All groups')}
        {doc.groupOrder.map((gid) => (
          <Fragment key={gid}>
            {row(gid, groupLabel(doc.groups[gid]?.name ?? gid))}
            {gid === DEFAULT_GROUP_ID && count(gid) === 0 && movedByFlowJo && (
              <p className="fsx-ws-group-hint" data-testid="flowjo-groups-hint">
                Samples were moved to the groups that own their gates (see the {FLOWJO_GROUPS_TAG}{' '}
                column).
              </p>
            )}
          </Fragment>
        ))}
        {adding && (
          <div className="fsx-ws-group">
            <input
              className="fsx-input"
              // biome-ignore lint/a11y/noAutofocus: inline entry opened by the user
              autoFocus
              aria-label="New group name"
              placeholder="Group name"
              onBlur={() => setAdding(false)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && e.currentTarget.value.trim()) {
                  const id = newId()
                  dispatch({ type: 'addGroup', id, name: freeName(e.currentTarget.value.trim()) })
                  props.setGroupId(id)
                  setAdding(false)
                } else if (e.key === 'Escape') setAdding(false)
              }}
            />
          </div>
        )}
      </div>
    </nav>
  )
}

function ImportReportPanel({ onClose, onRetry }: { onClose: () => void; onRetry: () => void }) {
  const [report] = useAtom(importReportAtom)
  const failed = (report?.failed.length ?? 0) + (report?.warnings.length ?? 0)
  // A clean report goes away by itself; one with failures or warnings stays until dismissed.
  useEffect(() => {
    if (!report || failed > 0) return
    const t = setTimeout(onClose, 8000)
    return () => clearTimeout(t)
  }, [report, failed, onClose])
  const open = !!report
  useEffect(() => {
    if (!open) return
    const k = (e: globalThis.KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !t?.closest('input,textarea,select,[role=dialog]')
      )
        onClose()
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [open, onClose])
  if (!report) return null
  // files left out at the user's choice (a duplicate skipped, an import cancelled) are not failures
  const byChoice = (m: string) => /skipped at your choice|import was cancelled/.test(m)
  const chosen = report.failed.filter((f) => byChoice(f.message))
  const failedFiles = report.failed.filter((f) => !byChoice(f.message))
  const problems =
    failedFiles.length + report.skipped.length + report.duplicates.length + report.warnings.length
  const onlyOpened = report.added === 0 && report.opened.length > 0
  const cut = report.interrupted ?? []
  if (cut.length > 0)
    return (
      <div className="fsx-ws-report" role="status" data-testid="import-report">
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <strong data-testid="import-interrupted">
            Import interrupted: {nameList(cut, 6)} {cut.length === 1 ? 'was' : 'were'} not imported
          </strong>
          <span className="fsx-spacer" style={{ flex: 1 }} />
          <button
            type="button"
            className="fsx-btn fsx-btn-primary"
            data-tip="The browser cannot reopen files by itself: choose them again (or drop them here)"
            onClick={() => {
              onClose()
              onRetry()
            }}
          >
            Retry…
          </button>
          <button type="button" className="fsx-btn fsx-btn-ghost" onClick={onClose}>
            Dismiss
          </button>
        </div>
        <p className="fsx-muted" style={{ margin: '4px 0 0' }}>
          The page was reloaded while they were waiting to import. Choose them again or drop them
          here to import them.
        </p>
      </div>
    )
  return (
    <div className="fsx-ws-report" role="status" data-testid="import-report">
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <strong>
          {onlyOpened
            ? `Opened ${report.opened.join(', ')}`
            : report.added === 0 && failedFiles.length > 0
              ? `Import failed: ${failedFiles.length} file${failedFiles.length === 1 ? '' : 's'} not imported`
              : report.added === 0 && chosen.length > 0
                ? `${chosen.length} file${chosen.length === 1 ? '' : 's'} skipped${chosen.every((f) => /already in the project/.test(f.message)) ? ': already in the project' : ''}`
                : `Imported ${report.added} file${report.added === 1 ? '' : 's'}`}
        </strong>
        {problems > 0 && <span className="fsx-chip fsx-chip-warn">{problems} to review</span>}
        <span className="fsx-spacer" style={{ flex: 1 }} />
        <button type="button" className="fsx-btn fsx-btn-ghost" onClick={onClose}>
          Dismiss
        </button>
      </div>
      {failedFiles.length > 0 && (
        <ul className="fsx-error" aria-label="Failed files">
          {failedFiles.map((f) => {
            // "… (its header is damaged). Details: invalid offset …": the details in the tooltip
            const at = f.message.indexOf('. Details: ')
            const head = at < 0 ? f.message : `${f.message.slice(0, at)}.`
            const more = at < 0 ? undefined : f.message.slice(at + 2)
            return (
              <li key={`${f.name}-${f.message}`} title={more} data-tip={more}>
                {f.name || 'Import'}: {head}
              </li>
            )
          })}
        </ul>
      )}
      {chosen.length > 0 && (
        <ul className="fsx-muted" aria-label="Skipped files">
          {chosen.map((f) => (
            <li key={`${f.name}-${f.message}`}>
              {f.name || 'Import'}: {f.message}
            </li>
          ))}
        </ul>
      )}
      {report.warnings.length > 0 && (
        <div style={{ color: 'var(--fs-warning)' }}>
          <WarningList items={summarisePerSample(report.warnings)} label="Import warnings" />
        </div>
      )}
      {(report.workspaces?.length ?? 0) > 0 && (
        <ul className="fsx-muted" aria-label="Workspaces">
          {report.workspaces?.map((n) => (
            <li key={n}>{n}: opened in the FlowJo / Gating-ML import above</li>
          ))}
        </ul>
      )}
      {(report.regrouped?.length ?? 0) > 0 && (
        <p className="fsx-muted" style={{ margin: '4px 0 0' }} data-testid="import-regrouped">
          Sorted by group rules:{' '}
          {report.regrouped?.map((r) => `${r.count} to ${groupLabel(r.group)}`).join(', ')}
        </p>
      )}
      {(report.placed?.length ?? 0) > 0 && (
        <ul className="fsx-muted" aria-label="Where files went" data-testid="import-placed">
          {report.placed?.map((p) => (
            <li key={`${p.group}-${p.rule}`}>
              {p.names.length > 4
                ? `${p.names.slice(0, 4).join(', ')} and ${p.names.length - 4} more`
                : p.names.join(', ')}
              {' → '}
              {groupLabel(p.group)}
              {p.rule ? ' (by group rule)' : ''}
            </li>
          ))}
        </ul>
      )}
      {report.skipped.length > 0 && (
        <ul className="fsx-muted" aria-label="Skipped files">
          {report.skipped.map((n) => (
            <li key={n}>{n}: not an FCS file, skipped</li>
          ))}
        </ul>
      )}
      {report.duplicates.length > 0 && (
        <ul
          className="fsx-chip-warn"
          style={{ color: 'var(--fs-warning)' }}
          aria-label="Duplicates"
        >
          {report.duplicates.map((n) => (
            <li key={n}>{n}: same name and event count as an existing sample (kept both)</li>
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * Keeps added sample-table columns in sight: a column the user appended by hand (`revealNext`
 * before the change) is scrolled into view; columns added by an import, the sample data or a
 * sample table leave the scroll alone, so the table opens at its left edge. Sideways scrolling
 * snaps a column to the edge of the pinned Name column (workspace.css), and `--fsx-ws-tail` pads
 * the last column so the farthest scroll is such a stop too: no column is ever half under Name.
 * `offRight` counts the columns lying past the right edge of the panel (for a button that
 * scrolls there, since some systems show no scrollbar until you scroll).
 */
function useColumnReveal(
  wrapRef: React.RefObject<HTMLElement | null>,
  tableRef: React.RefObject<HTMLTableElement | null>,
  columns: string[],
) {
  const [offRight, setOffRight] = useState(0)
  const prev = useRef(columns)
  const armed = useRef(false)
  const measure = useCallback(() => {
    const wrap = wrapRef.current
    const cells = tableRef.current?.tHead?.rows[0]?.cells
    if (!wrap || !cells) return setOffRight(0)
    const stops = columnStops(wrap, cells)
    wrap.style.setProperty('--fsx-ws-pin', `${stops.pin}px`)
    const tail = Number.parseFloat(wrap.style.getPropertyValue('--fsx-ws-tail')) || 0
    const next = scrollTail(stops.starts, stops.pin, stops.width - tail, wrap.clientWidth)
    if (next !== tail) wrap.style.setProperty('--fsx-ws-tail', `${next}px`)
    const edge = wrap.getBoundingClientRect().right
    setOffRight([...cells].filter((c) => c.getBoundingClientRect().right > edge + 2).length)
  }, [wrapRef, tableRef])
  useLayoutEffect(() => {
    const before = prev.current
    prev.current = columns
    const wrap = wrapRef.current
    const added =
      armed.current &&
      columns.length === before.length + 1 &&
      before.every((c, i) => columns[i] === c)
    armed.current = false
    const last = added ? columns.at(-1) : undefined
    const th = last
      ? tableRef.current?.querySelector<HTMLElement>(`th[data-col="${CSS.escape(last)}"]`)
      : null
    measure()
    const cells = tableRef.current?.tHead?.rows[0]?.cells
    if (wrap && th && cells) {
      const over = th.getBoundingClientRect().right - wrap.getBoundingClientRect().right
      // the first column stop that brings the new column's right edge into view
      const { starts, pin } = columnStops(wrap, cells)
      const stop = starts.map((x) => x - pin).find((x) => x >= wrap.scrollLeft + over)
      if (over > 0) wrap.scrollLeft = stop ?? wrap.scrollWidth
    }
  }, [columns, wrapRef, tableRef, measure])
  useEffect(() => {
    const wrap = wrapRef.current
    const table = tableRef.current
    if (!wrap || !table) return
    const ro = new ResizeObserver(measure)
    ro.observe(wrap)
    ro.observe(table)
    wrap.addEventListener('scroll', measure, { passive: true })
    return () => {
      ro.disconnect()
      wrap.removeEventListener('scroll', measure)
    }
  })
  const scrollToEnd = useCallback(() => {
    const wrap = wrapRef.current
    if (wrap) wrap.scrollTo({ left: wrap.scrollWidth, behavior: 'smooth' })
  }, [wrapRef])
  const revealNext = useCallback(() => {
    armed.current = true
  }, [])
  return { offRight, scrollToEnd, revealNext }
}

/** Scrolling column starts and the pinned (checkbox + Name) width, in table coordinates. */
function columnStops(wrap: HTMLElement, cells: HTMLCollectionOf<HTMLTableCellElement>) {
  const left = wrap.getBoundingClientRect().left - wrap.scrollLeft
  const pinned = [...cells].filter((c) => c.classList.contains('fsx-ws-namecol'))[0]
  const pin = pinned ? Math.round(pinned.getBoundingClientRect().right - left - wrap.scrollLeft) : 0
  const scrolling = [...cells].filter(
    (c) =>
      c.offsetWidth > 0 &&
      !c.classList.contains('fsx-ws-check') &&
      !c.classList.contains('fsx-ws-namecol'),
  )
  const starts = scrolling.map((c) => c.getBoundingClientRect().left - left)
  const last = cells[cells.length - 1]
  const width = last ? last.getBoundingClientRect().right - left : 0
  return { starts, pin, width }
}
