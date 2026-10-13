import { DEFAULT_GROUP_ID, useWorkspace } from '@flowstate/state'
import { useAtom } from 'jotai'
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react'
import '../../project/ui.css'
import { columnLabel } from './compute'
import { selectedTableAtom } from './state'

export function TablesInspector() {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const [selected, setSelected] = useAtom(selectedTableAtom)
  const table = selected ? doc.tables[selected] : undefined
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
      <input
        className="fsx-input"
        style={{ width: '100%', boxSizing: 'border-box' }}
        aria-label="Table name"
        value={table.name}
        onChange={(e) =>
          dispatch(
            { type: 'updateTable', table: { ...table, name: e.target.value } },
            `tname:${table.id}`,
          )
        }
      />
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
            {doc.groups[g]?.name ?? g}
          </option>
        ))}
        {!doc.groups[table.groupId] && <option value={DEFAULT_GROUP_ID}>All Samples</option>}
      </select>
      <p className="fsx-faint" style={{ margin: '4px 0 0' }}>
        Changing the group drops columns that refer to the old group's populations.
      </p>
      <h3 className="fsx-h">Columns</h3>
      {table.columns.length === 0 && <p className="fsx-faint">No columns yet.</p>}
      {table.columns.map((c, i) => (
        <div key={c.id} style={{ display: 'flex', gap: 4, alignItems: 'center', marginBottom: 4 }}>
          <input
            className="fsx-input"
            style={{ flex: 1 }}
            aria-label={`Label of column ${i + 1}`}
            placeholder={columnLabel({ ...c, label: '' }, gates)}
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
      ))}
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
