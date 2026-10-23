import type { StatName } from '@flowstate/schemas'
import {
  DEFAULT_GROUP_ID,
  newId,
  rebindColumns,
  type SampleDoc,
  scopeGroups,
  scopeSamples,
  useWorkspace,
} from '@flowstate/state'
import { useAtom } from 'jotai'
import { ArrowDown, ArrowUp, Copy, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { askConfirm } from '../../design-system/confirm'
import '../../project/ui.css'
import {
  appendTemplateColumns,
  columnIdentity,
  columnPath,
  columnsFromTemplate,
  isMissingColumn,
  paramLabelsOf,
  rankKeywords,
  STAT_HELP,
  templateColumns,
  uniqueTableName,
  VALUE_STATS,
} from './compute'
import { selectedTableAtom, templateModeAtom } from './state'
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
  const samples = useMemo(
    () =>
      table
        ? scopeSamples(doc, table.groupId, table.scope).flatMap((id) =>
            doc.samples[id] ? [doc.samples[id] as SampleDoc] : [],
          )
        : [],
    [doc, table],
  )
  const pl = useMemo(() => paramLabelsOf(samples), [samples])
  const [tplName, setTplName] = useState('')
  const [tplMode, setTplMode] = useAtom(templateModeAtom)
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
        onChange={(e) => {
          const to = e.target.value
          // Columns follow by population path; a multi-group table keeps its groups and adds the
          // new home group.
          const scope = Array.isArray(table.scope)
            ? [...new Set([to, ...table.scope])]
            : table.scope
          update({
            ...table,
            groupId: to,
            ...(scope ? { scope } : {}),
            columns: rebindColumns(doc, table.groupId, to, table.columns),
          })
        }}
      >
        {doc.groupOrder.map((g) => (
          <option key={g} value={g}>
            {groupLabel(doc.groups[g]?.name ?? g)}
          </option>
        ))}
        {!doc.groups[table.groupId] && <option value={DEFAULT_GROUP_ID}>All samples</option>}
      </select>
      <p className="fsx-faint" style={{ margin: '4px 0 0' }}>
        Columns refer to this group's populations. Other groups find the population with the same
        path (Cells/CD3+/CD4); a group without it shows —.
      </p>
      <fieldset className="fsx-tscope" aria-label="Groups in table">
        <legend className="fsx-muted">Rows from groups</legend>
        <label className="fsx-tcheck">
          <input
            type="checkbox"
            checked={table.scope === 'all'}
            onChange={(e) => {
              const { scope: _, ...rest } = table
              update(e.target.checked ? { ...rest, scope: 'all' } : rest)
            }}
          />
          All groups
          {doc.groupOrder.some((g) => doc.groups[g]?.controls) && (
            <span className="fsx-faint"> except compensation controls</span>
          )}
        </label>
        {doc.groupOrder.map((g) => {
          const inScope = scopeGroups(doc, table.groupId, table.scope).includes(g)
          return (
            <label key={g} className="fsx-tcheck">
              <input
                type="checkbox"
                checked={inScope}
                disabled={g === table.groupId || table.scope === 'all'}
                onChange={(e) => {
                  const cur = scopeGroups(doc, table.groupId, table.scope)
                  const next = e.target.checked ? [...cur, g] : cur.filter((x) => x !== g)
                  const { scope: _, ...rest } = table
                  update(next.length > 1 ? { ...rest, scope: next } : rest)
                }}
              />
              {groupLabel(doc.groups[g]?.name ?? g)}
            </label>
          )
        })}
      </fieldset>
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
      <label
        className="fsx-muted"
        htmlFor="tbl-prism"
        style={{ display: 'block', margin: '8px 0 2px' }}
      >
        Prism: group columns by
      </label>
      <select
        id="tbl-prism"
        className="fsx-select"
        style={{ width: '100%' }}
        value={table.prismGroupBy ?? ''}
        onChange={(e) => {
          const { prismGroupBy: _, ...rest } = table
          update(e.target.value ? { ...rest, prismGroupBy: e.target.value } : rest)
        }}
      >
        <option value="">Nothing (per sample)</option>
        <option value="group">Group</option>
        {[...rankKeywords(samples).common].map((k) => (
          <option key={k} value={`kw:${k}`}>
            Keyword {k}
          </option>
        ))}
        {[...new Set(samples.flatMap((s) => Object.keys(s.tags)))].sort().map((k) => (
          <option key={k} value={`tag:${k}`}>
            Tag {k}
          </option>
        ))}
      </select>
      <p className="fsx-faint" style={{ margin: '4px 0 0' }}>
        Headers use the names shown in the table. Prism export writes one grouped table per
        statistic (populations as rows), zipped when there are several. Grouped by group or keyword,
        each group (Unstim, Stim) becomes a Prism data set with its samples as replicate
        sub-columns: make a Prism grouped table with that many replicates and paste or import the
        CSV. Otherwise every sample is its own column.
      </p>
      <h3 className="fsx-h">Templates</h3>
      <div className="fsx-tcol-row">
        <input
          className="fsx-input"
          aria-label="Template name"
          placeholder="Template name"
          value={tplName}
          onChange={(e) => setTplName(e.target.value)}
        />
        <button
          type="button"
          className="fsx-btn"
          disabled={!tplName.trim() || table.columns.length === 0}
          title="Save this table's columns under a name, to apply to any table or group"
          onClick={() => {
            const name = tplName.trim()
            const same = Object.values(doc.tableTemplates ?? {}).find((t) => t.name === name)
            dispatch({
              type: 'saveTableTemplate',
              template: { id: same?.id ?? newId(), name, columns: templateColumns(doc, table) },
            })
            setTplName('')
          }}
        >
          Save
        </button>
      </div>
      <ul className="fsx-ttpls" aria-label="Table templates">
        {Object.values(doc.tableTemplates ?? {}).map((t) => (
          <li key={t.id} className="fsx-tcol-row">
            <span style={{ flex: 1 }} title={`${t.columns.length} columns`}>
              {t.name} <span className="fsx-faint">({t.columns.length})</span>
            </span>
            {(['replace', 'append'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                className={`fsx-btn ${tplMode === mode ? '' : 'fsx-btn-ghost'}`}
                aria-label={`${mode === 'replace' ? 'Replace with' : 'Append'} template ${t.name}`}
                aria-pressed={tplMode === mode}
                data-testid={`tpl-${mode}`}
                title={
                  mode === 'replace'
                    ? "Replace this table's columns with the template's"
                    : "Add the template's columns after this table's (clashing names are numbered)"
                }
                onClick={() => {
                  const cols = columnsFromTemplate(doc, table.groupId, t.columns, newId)
                  setTplMode(mode)
                  update({
                    ...table,
                    columns:
                      mode === 'replace'
                        ? cols
                        : appendTemplateColumns(table.columns, cols, gates, pl),
                  })
                }}
              >
                {mode === 'replace' ? 'Replace' : 'Append'}
              </button>
            ))}
            <button
              type="button"
              className="fsx-btn fsx-btn-ghost"
              aria-label={`Delete template ${t.name}`}
              onClick={() => dispatch({ type: 'removeTableTemplate', id: t.id })}
            >
              <Trash2 size={12} />
            </button>
          </li>
        ))}
      </ul>
      <details className="fsx-stathelp" data-testid="stats-help">
        <summary>About the statistics</summary>
        <dl>
          {(['mean', 'median', 'geomean', 'sd', 'cv', 'rcv', 'mode'] as const).map((s) => (
            <div key={s}>
              <dt>
                {s === 'rcv' ? 'Robust CV' : s === 'geomean' ? 'Geometric mean' : s.toUpperCase()}
              </dt>
              <dd>{STAT_HELP[s]}</dd>
            </div>
          ))}
          <div>
            <dt>Space</dt>
            <dd>
              Data: values in the parameter's own units (compensated). Scale: the values as
              displayed on its axis (log, logicle, biexponential, arcsinh); the column header then
              says (scale).
            </dd>
          </div>
        </dl>
      </details>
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
              {VALUE_STATS.includes(c.stat as StatName) && c.param && (
                <select
                  className="fsx-select"
                  aria-label={`Space of column ${i + 1}`}
                  title="Data: the parameter's own units. Scale: the values as displayed (transformed)."
                  value={c.space ?? 'data'}
                  onChange={(e) =>
                    update({
                      ...table,
                      columns: table.columns.map((x) => {
                        if (x.id !== c.id) return x
                        const { space: _, ...rest } = x
                        return e.target.value === 'scale' ? { ...rest, space: 'scale' } : rest
                      }),
                    })
                  }
                >
                  <option value="data">Space: data</option>
                  <option value="scale">Space: scale (as displayed)</option>
                </select>
              )}
              <div className="fsx-tcol-sub" data-testid="table-column-identity">
                {missing ? `Missing population (${c.missing ?? 'deleted'})` : identity}
              </div>
            </li>
          )
        })}
      </ol>
      <button
        type="button"
        className="fsx-btn"
        style={{ marginTop: 12, marginRight: 8 }}
        onClick={() => {
          const id = newId()
          const ids = Object.fromEntries(table.columns.map((c) => [c.id, newId()]))
          dispatch({
            type: 'addTable',
            table: {
              ...table,
              id,
              name: uniqueTableName(
                doc.tableOrder.flatMap((t) => (doc.tables[t] ? [doc.tables[t]] : [])),
                `${table.name} copy`,
              ),
              columns: rebindColumns(doc, table.groupId, table.groupId, table.columns, ids),
            },
          })
          setSelected(id)
        }}
      >
        <Copy size={14} /> Duplicate table
      </button>
      <button
        type="button"
        className="fsx-btn fsx-btn-danger"
        style={{ marginTop: 12 }}
        onClick={async () => {
          const n = (doc.chartOrder ?? []).filter(
            (c) => doc.charts?.[c]?.tableId === table.id,
          ).length
          if (
            n > 0 &&
            !(await askConfirm({
              title: `Delete table and its ${n} chart${n === 1 ? '' : 's'}?`,
              message: 'Ctrl+Z restores them.',
              confirmLabel: 'Delete',
              danger: true,
            }))
          )
            return
          dispatch({ type: 'removeTable', id: table.id })
          setSelected(null)
        }}
      >
        <Trash2 size={14} /> Delete table
      </button>
    </>
  )
}
