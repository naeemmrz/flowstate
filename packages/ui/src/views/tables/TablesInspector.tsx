import { DEFAULT_GROUP_ID, type SampleDoc, useWorkspace } from '@flowstate/state'
import { useAtom } from 'jotai'
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import '../../project/ui.css'
import { columnIdentity, columnPath, isMissingColumn, paramLabelsOf } from './compute'
import { selectedTableAtom } from './state'
import './tables.css'
import { groupLabel } from '../workspace/samples'

/** Table name field: never commits an empty name (the last non-empty name is kept). */
function NameField({ id, name }: { id: string; name: string }) {
  const dispatch = useWorkspace((s) => s.dispatch)
  const [draft, setDraft] = useState(name)
  useEffect(() => setDraft(name), [name])
  return (
    <input
      className="fsx-input"
      style={{ width: '100%', boxSizing: 'border-box' }}
      aria-label="Table name"
      value={draft}
      aria-invalid={draft.trim() === ''}
      title={draft.trim() === '' ? 'A table needs a name' : undefined}
      onChange={(e) => {
        setDraft(e.target.value)
        const t = useWorkspace.getState().doc.tables[id]
        if (t && e.target.value.trim())
          dispatch({ type: 'updateTable', table: { ...t, name: e.target.value } }, `tname:${id}`)
      }}
      onBlur={() => setDraft(name)}
    />
  )
}

export function TablesInspector() {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const [selected, setSelected] = useAtom(selectedTableAtom)
  const table = selected ? doc.tables[selected] : undefined
  const groupId = table?.groupId
  const pl = useMemo(
    () =>
      paramLabelsOf(
        doc.sampleOrder.flatMap((id) =>
          doc.samples[id]?.groupId === groupId ? [doc.samples[id] as SampleDoc] : [],
        ),
      ),
    [doc.sampleOrder, doc.samples, groupId],
  )
  if (!table) return <p className="fsx-faint">Select a table to edit its columns.</p>
  const gates = doc.groups[table.groupId]?.gates ?? {}
  const update = (t: typeof table) => dispatch({ type: 'updateTable', table: t })
  const move = (i: number, d: -1 | 1) => {
    const cols = table.columns.slice()
    const j = i + d
    if (j < 0 || j >= cols.length) return
    ;[cols[i], cols[j]] = [cols[j] as never, cols[i] as never]
    update({ ...table, columns: cols })
  }
  return (
    <>
      <h3 className="fsx-h" style={{ marginTop: 0 }}>
        Table
      </h3>
      <NameField key={table.id} id={table.id} name={table.name} />
      <label
        className="fsx-muted"
        htmlFor="tbl-group"
        style={{ display: 'block', margin: '8px 0 2px' }}
      >
        Samples from group
      </label>
      <select
        id="tbl-group"
        className="fsx-select"
        style={{ width: '100%' }}
        value={table.groupId}
        onChange={(e) =>
          update({
            ...table,
            groupId: e.target.value,
            columns: table.columns.filter((c) => c.population === null),
          })
        }
      >
        {doc.groupOrder.map((g) => (
          <option key={g} value={g}>
            {groupLabel(doc.groups[g]?.name ?? g)}
          </option>
        ))}
        {!doc.groups[table.groupId] && <option value={DEFAULT_GROUP_ID}>All samples</option>}
      </select>
      <p className="fsx-faint" style={{ margin: '4px 0 0' }}>
        Changing the group drops columns that refer to the old group's populations.
      </p>
      <h3 className="fsx-h">Export</h3>
      <label className="fsx-tcheck">
        <input
          type="checkbox"
          checked={!!table.headerPaths}
          onChange={(e) => update({ ...table, headerPaths: e.target.checked })}
        />
        Full population paths in headers
      </label>
      <label className="fsx-tcheck">
        <input
          type="checkbox"
          checked={!!table.asciiHeaders}
          onChange={(e) => update({ ...table, asciiHeaders: e.target.checked })}
        />
        ASCII-only text (for Prism)
      </label>
      <p className="fsx-faint" style={{ margin: '4px 0 0' }}>
        Headers use the names shown in the table. Prism export writes one grouped table per
        statistic (populations as rows, samples as columns), zipped when there are several; import
        each CSV into a Prism grouped table.
      </p>
      <h3 className="fsx-h">Columns</h3>
      {table.columns.length === 0 && <p className="fsx-faint">No columns yet.</p>}
      <ol className="fsx-tcols" aria-label="Table columns">
        {table.columns.map((c, i) => {
          const missing = isMissingColumn(c, gates)
          const identity = columnIdentity(c, gates, pl)
          const path = missing
            ? `The population ${c.missing ?? ''} was deleted; this column stays empty until it is restored (undo) or removed.`
            : columnPath(c, gates, pl)
          return (
            <li key={c.id} className="fsx-tcol" data-missing={missing || undefined} title={path}>
              <div className="fsx-tcol-row">
                <input
                  className="fsx-input"
                  aria-label={`Label of column ${i + 1}`}
                  placeholder={identity}
                  value={c.label}
                  onChange={(e) =>
                    update({
                      ...table,
                      columns: table.columns.map((x) =>
                        x.id === c.id ? { ...x, label: e.target.value } : x,
                      ),
                    })
                  }
                />
                <button
                  type="button"
                  className="fsx-btn fsx-btn-ghost"
                  aria-label="Move up"
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                >
                  <ArrowUp size={12} />
                </button>
                <button
                  type="button"
                  className="fsx-btn fsx-btn-ghost"
                  aria-label="Move down"
                  disabled={i === table.columns.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDown size={12} />
                </button>
                <button
                  type="button"
                  className="fsx-btn fsx-btn-ghost"
                  aria-label="Remove column"
                  onClick={() =>
                    update({ ...table, columns: table.columns.filter((x) => x.id !== c.id) })
                  }
                >
                  <Trash2 size={12} />
                </button>
              </div>
              <div className="fsx-tcol-sub" data-testid="table-column-identity">
                {missing ? `Missing population (${c.missing ?? 'deleted'})` : identity}
              </div>
            </li>
          )
        })}
      </ol>
      <button
        type="button"
        className="fsx-btn fsx-btn-danger"
        style={{ marginTop: 12 }}
        onClick={() => {
          dispatch({ type: 'removeTable', id: table.id })
          setSelected(null)
        }}
      >
        <Trash2 size={14} /> Delete table
      </button>
    </>
  )
}
