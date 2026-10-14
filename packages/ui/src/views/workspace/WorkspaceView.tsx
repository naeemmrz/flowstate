import { DEFAULT_GROUP_ID, newId, type SampleDoc, useWorkspace } from '@flowstate/state'
import { useAtom, useSetAtom } from 'jotai'
import { FileUp, FolderPlus, Plus, Trash2 } from 'lucide-react'
import { type DragEvent, type KeyboardEvent, useCallback, useMemo, useRef, useState } from 'react'
import { useProjectCommands } from '../../project'
import { RecentProjects } from '../../project/ProjectDialogs'
import { useRecent } from '../../project/recent'
import '../../project/ui.css'
import { removeSampleFromEngine, useRuntime } from '../../runtime'
import { selectedGroupAtom, selectedSampleAtom, viewAtom } from '../../shell/atoms'
import { collectDroppedFiles, collectDroppedGroups, SAMPLE_DRAG_MIME } from './dnd'
import { runGroupedImport, runImport } from './importFlow'
import {
  findDuplicates,
  keywordNames,
  rangeBetween,
  type Sort,
  type SortKey,
  sortSamples,
  tagNames,
} from './samples'
import { importReportAtom, wsColumnsAtom, wsSelectionAtom } from './state'
import { openWorkspaceFile, WspImportPanel } from './WspImport'
import { wspImportAtom } from './wspState'
import './workspace.css'
import { confirmDelete } from '../../shell/settings'

export function removeSamples(ids: string[]) {
  if (!confirmDelete(ids.length === 1 ? 'this sample' : `${ids.length} samples`)) return
  const ws = useWorkspace.getState()
  for (const id of ids) {
    ws.dispatch({ type: 'removeSample', id })
    void removeSampleFromEngine(id)
  }
}

export function WorkspaceView() {
  useProjectCommands()
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const importing = useRuntime((s) => s.importing)
  const [groupId, setGroupId] = useAtom(selectedGroupAtom)
  const [selection, setSelection] = useAtom(wsSelectionAtom)
  const [selected, setSelected] = useAtom(selectedSampleAtom)
  const [columns, setColumns] = useAtom(wsColumnsAtom)
  const [report, setReport] = useAtom(importReportAtom)
  const setView = useSetAtom(viewAtom)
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

  const doImport = useCallback(
    async (files: File[], skipped: string[] = []) => {
      if (files.length === 0 && skipped.length === 0) return
      setReport(await runImport(files, skipped, groupId ?? DEFAULT_GROUP_ID))
    },
    [groupId, setReport],
  )

  const loadSamples = useCallback(async () => {
    const base = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/'
    const names = ['fortessa_fcs30.fcs', 'test_comp_example.fcs']
    const files = await Promise.all(
      names.map(
        async (n) => new File([await (await fetch(`${base}samples/${n}`)).arrayBuffer()], n),
      ),
    )
    await doImport(files)
  }, [doImport])

  const onDropFiles = async (e: DragEvent) => {
    e.preventDefault()
    setDropping(false)
    if (e.dataTransfer.types.includes(SAMPLE_DRAG_MIME)) return
    const dropped = await collectDroppedGroups(e.dataTransfer)
    if (dropped.groups.length === 0) return doImport(dropped.loose, dropped.skipped)
    const { report, groupId: gid } = await runGroupedImport(dropped, groupId ?? DEFAULT_GROUP_ID)
    setReport(report)
    if (gid) setGroupId(gid)
  }

  const click = (e: React.MouseEvent, id: string) => {
    if (e.shiftKey && selected) setSelection(rangeBetween(order, selected, id))
    else if (e.metaKey || e.ctrlKey)
      setSelection(selection.includes(id) ? selection.filter((x) => x !== id) : [...selection, id])
    else setSelection([id])
    setSelected(id)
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
        if (e.shiftKey && selected)
          setSelection(rangeBetween(order, selection[0] ?? selected, next))
        else setSelection([next])
      }
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && selection.length > 0) {
      e.preventDefault()
      removeSamples(selection)
      setSelection([])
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

  return (
    <div className="fsx-ws">
      <GroupsPane groupId={groupId} setGroupId={setGroupId} onImport={doImport} />
      <section
        className="fsx-ws-main"
        aria-label="Samples and import"
        data-drop={dropping}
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
            className="fsx-btn fsx-btn-primary"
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
            onClick={() => wspInput.current?.click()}
          >
            <FileUp size={14} /> Import FlowJo workspace / Gating-ML…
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
          <select
            className="fsx-select"
            aria-label="Add keyword column"
            value=""
            onChange={(e) => e.target.value && setColumns([...columns, `kw:${e.target.value}`])}
          >
            <option value="">+ keyword column</option>
            {availableKw.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
          {addingTag ? (
            <input
              className="fsx-input"
              // biome-ignore lint/a11y/noAutofocus: inline entry opened by the user
              autoFocus
              aria-label="New tag name"
              placeholder="Tag name, Enter to add"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && e.currentTarget.value.trim()) {
                  setColumns([...columns, `tag:${e.currentTarget.value.trim()}`])
                  setAddingTag(false)
                } else if (e.key === 'Escape') setAddingTag(false)
              }}
              onBlur={() => setAddingTag(false)}
            />
          ) : (
            <button type="button" className="fsx-btn" onClick={() => setAddingTag(true)}>
              <Plus size={14} /> Tag column
            </button>
          )}
          {availableTags.length > 0 && (
            <select
              className="fsx-select"
              aria-label="Show tag column"
              value=""
              onChange={(e) => e.target.value && setColumns([...columns, `tag:${e.target.value}`])}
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
          {selection.length > 0 && (
            <button
              type="button"
              className="fsx-btn fsx-btn-danger"
              onClick={() => {
                removeSamples(selection)
                setSelection([])
              }}
            >
              <Trash2 size={14} /> Remove {selection.length}
            </button>
          )}
          <span className="fsx-muted fs-num">
            {visible.length} sample{visible.length === 1 ? '' : 's'}
          </span>
        </div>
        {wsp && <WspImportPanel />}
        {importing > 0 && (
          <div className="fsx-ws-progress" role="progressbar" aria-label="Importing" />
        )}
        {allSamples.length === 0 ? (
          <div className="fsx-ws-drop">
            <FileUp size={32} />
            <h2>Drop FCS files, folders or a .flowstate project here</h2>
            <p>
              Files are parsed locally in the engine; nothing is uploaded. Drag samples onto a group
              to organise them.
            </p>
            <button
              type="button"
              className="fsx-btn fsx-btn-primary"
              onClick={() => fileInput.current?.click()}
            >
              Choose files…
            </button>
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
          </div>
        ) : (
          <section
            className="fsx-ws-table-wrap"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard navigation for the sample grid
            tabIndex={0}
            onKeyDown={onKey}
            aria-label="Samples"
          >
            <table className="fsx-ws-table">
              <thead>
                <tr>
                  <th style={{ width: 28 }}>
                    <input
                      type="checkbox"
                      aria-label="Select all"
                      checked={visible.length > 0 && selection.length === visible.length}
                      onChange={(e) => setSelection(e.target.checked ? order : [])}
                    />
                  </th>
                  <th onClick={() => headerSort('name')}>Name{arrow('name')}</th>
                  <th className="fsx-r" onClick={() => headerSort('nEvents')}>
                    Events{arrow('nEvents')}
                  </th>
                  <th className="fsx-r" onClick={() => headerSort('params')}>
                    Params{arrow('params')}
                  </th>
                  <th onClick={() => headerSort('cyt')}>Cytometer{arrow('cyt')}</th>
                  {groupId === null && (
                    <th onClick={() => headerSort('group')}>Group{arrow('group')}</th>
                  )}
                  {extra.map((c) => (
                    <th key={c} onClick={() => headerSort(c as SortKey)}>
                      {c.startsWith('tag:') ? '# ' : ''}
                      {colLabel(c)}
                      {arrow(c as SortKey)}
                    </th>
                  ))}
                  <th>Compensation</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((s) => (
                  <SampleRow
                    key={s.id}
                    s={s}
                    selected={selection.includes(s.id)}
                    showGroup={groupId === null}
                    columns={extra}
                    isDup={dups.has(s.id)}
                    renaming={renaming === s.id}
                    onRenamed={(name) => {
                      if (name && name !== s.name)
                        dispatch({ type: 'renameSample', id: s.id, name })
                      setRenaming(null)
                    }}
                    onClick={(e) => click(e, s.id)}
                    onOpen={() => {
                      setSelected(s.id)
                      setView('gating')
                    }}
                    onDragStart={(e) => {
                      const ids = selection.includes(s.id) ? selection : [s.id]
                      e.dataTransfer.setData(SAMPLE_DRAG_MIME, JSON.stringify(ids))
                      e.dataTransfer.effectAllowed = 'move'
                    }}
                  />
                ))}
              </tbody>
            </table>
          </section>
        )}
        {report && <ImportReportPanel onClose={() => setReport(null)} />}
      </section>
    </div>
  )
}

function SampleRow(props: {
  s: SampleDoc
  selected: boolean
  showGroup: boolean
  columns: string[]
  isDup: boolean
  renaming: boolean
  onRenamed: (name: string) => void
  onClick: (e: React.MouseEvent) => void
  onOpen: () => void
  onDragStart: (e: DragEvent) => void
}) {
  const { s } = props
  const dispatch = useWorkspace((x) => x.dispatch)
  const comps = useWorkspace((x) => x.doc.compensations)
  const groups = useWorkspace((x) => x.doc.groups)
  const status = useRuntime((x) => x.status[s.id])
  const error = useRuntime((x) => x.errors[s.id])
  const comp = s.compensationId ? comps[s.compensationId] : undefined
  return (
    <tr
      aria-selected={props.selected}
      draggable
      onDragStart={props.onDragStart}
      onClick={props.onClick}
      onDoubleClick={props.onOpen}
    >
      <td>
        <input
          type="checkbox"
          aria-label={`Select ${s.name}`}
          checked={props.selected}
          onClick={(e) => e.stopPropagation()}
          onChange={() => undefined}
        />
      </td>
      <td className="fsx-name" title={s.name}>
        {props.renaming ? (
          <input
            className="fsx-input fsx-ws-cell-input"
            // biome-ignore lint/a11y/noAutofocus: inline rename opened by the user
            autoFocus
            aria-label="Sample name"
            defaultValue={s.name}
            onClick={(e) => e.stopPropagation()}
            onBlur={(e) => props.onRenamed(e.currentTarget.value.trim())}
            onKeyDown={(e) => {
              if (e.key === 'Enter') props.onRenamed(e.currentTarget.value.trim())
              if (e.key === 'Escape') props.onRenamed(s.name)
            }}
          />
        ) : (
          <>
            {s.name}{' '}
            {props.isDup && (
              <span
                className="fsx-chip fsx-chip-warn"
                title="Same name and event count as another sample"
              >
                duplicate
              </span>
            )}
          </>
        )}
      </td>
      <td className="fsx-r">{s.nEvents.toLocaleString()}</td>
      <td className="fsx-r">{s.params.length}</td>
      <td>{s.keywords.$CYT ?? ''}</td>
      {props.showGroup && <td>{groups[s.groupId]?.name ?? ''}</td>}
      {props.columns.map((c) =>
        c.startsWith('tag:') ? (
          <td key={c}>
            <input
              className="fsx-input fsx-ws-cell-input"
              aria-label={`${c.slice(4)} for ${s.name}`}
              value={s.tags[c.slice(4)] ?? ''}
              onClick={(e) => e.stopPropagation()}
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
          <td key={c}>{s.keywords[c.slice(3)] ?? ''}</td>
        ),
      )}
      <td>
        {comp ? (
          <span className="fsx-chip fsx-chip-ok" title={comp.name}>
            {comp.origin === 'acquisition' ? 'acquisition' : comp.name}
          </span>
        ) : s.spillover ? (
          <span className="fsx-chip fsx-chip-warn">matrix not applied</span>
        ) : (
          <span className="fsx-chip">none</span>
        )}
      </td>
      <td>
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
  onImport: (files: File[], skipped?: string[]) => Promise<void>
}) {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const [adding, setAdding] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)

  const count = (gid: string | null) =>
    Object.values(doc.samples).filter((s) => gid === null || s.groupId === gid).length

  const onDrop = async (e: DragEvent, gid: string) => {
    e.preventDefault()
    e.stopPropagation()
    setDropTarget(null)
    const raw = e.dataTransfer.getData(SAMPLE_DRAG_MIME)
    if (raw) {
      const ids = JSON.parse(raw) as string[]
      dispatch({ type: 'moveSamples', sampleIds: ids, groupId: gid })
    } else {
      const { fcs, skipped } = await collectDroppedFiles(e.dataTransfer)
      props.setGroupId(gid)
      await props.onImport(fcs, skipped)
    }
  }

  const row = (gid: string | null, name: string) => (
    <div
      key={gid ?? 'all'}
      className="fsx-ws-group"
      role="option"
      aria-selected={props.groupId === gid}
      tabIndex={0}
      data-drop={gid !== null && dropTarget === gid}
      onClick={() => props.setGroupId(gid)}
      onKeyDown={(e) => e.key === 'Enter' && props.setGroupId(gid)}
      onDoubleClick={() => gid && gid !== DEFAULT_GROUP_ID && setRenaming(gid)}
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
            if (e.currentTarget.value.trim())
              dispatch({ type: 'renameGroup', id: gid, name: e.currentTarget.value.trim() })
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
          <span className="fsx-ws-group-count">{count(gid)}</span>
          {gid && gid !== DEFAULT_GROUP_ID && (
            <button
              type="button"
              className="fsx-btn fsx-btn-ghost"
              style={{ height: 20, padding: '0 4px' }}
              aria-label={`Delete group ${name}`}
              onClick={(e) => {
                e.stopPropagation()
                dispatch({ type: 'removeGroup', id: gid })
                if (props.groupId === gid) props.setGroupId(null)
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
      <div className="fsx-toolbar">
        <strong>Groups</strong>
        <span className="fsx-spacer" />
        <button
          type="button"
          className="fsx-btn fsx-btn-ghost"
          aria-label="New group"
          onClick={() => setAdding(true)}
        >
          <FolderPlus size={14} />
        </button>
      </div>
      <div role="listbox" aria-label="Groups">
        {row(null, 'All groups')}
        {doc.groupOrder.map((gid) => row(gid, doc.groups[gid]?.name ?? gid))}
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
                  dispatch({ type: 'addGroup', id, name: e.currentTarget.value.trim() })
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

function ImportReportPanel({ onClose }: { onClose: () => void }) {
  const [report] = useAtom(importReportAtom)
  if (!report) return null
  const problems = report.failed.length + report.skipped.length + report.duplicates.length
  return (
    <div className="fsx-ws-report" role="status" data-testid="import-report">
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <strong>
          Imported {report.added} file{report.added === 1 ? '' : 's'}
        </strong>
        {problems > 0 && <span className="fsx-chip fsx-chip-warn">{problems} to review</span>}
        <span className="fsx-spacer" style={{ flex: 1 }} />
        <button type="button" className="fsx-btn fsx-btn-ghost" onClick={onClose}>
          Dismiss
        </button>
      </div>
      {report.failed.length > 0 && (
        <ul className="fsx-error" aria-label="Failed files">
          {report.failed.map((f) => (
            <li key={`${f.name}-${f.message}`}>
              {f.name || 'Import'}: {f.message}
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
