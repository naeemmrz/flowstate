import { populationPath, useWorkspace } from '@flowstate/state'
import { useAtomValue, useSetAtom } from 'jotai'
import { useMemo, useState } from 'react'
import '../../project/ui.css'
import { useRuntime } from '../../runtime'
import { selectedGroupAtom, selectedSampleAtom, viewAtom } from '../../shell/atoms'
import { compGroupAtom, compTabAtom } from '../compensation/state'
import { describeRule, looksLikeControls } from './groupRules'
import { compLabel, groupLabel, measuredParams, ordinal } from './samples'
import { wsDialogAtom, wsInspectAtom, wsSelectionAtom } from './state'
import './workspace.css'

export function WorkspaceInspector() {
  const sampleId = useAtomValue(selectedSampleAtom)
  const groupId = useAtomValue(selectedGroupAtom)
  const inspect = useAtomValue(wsInspectAtom)
  const doc = useWorkspace((s) => s.doc)
  const ticked = useAtomValue(wsSelectionAtom).filter((x) => doc.samples[x])
  // follows the ticked rows: a clicked sample that is no longer ticked gives way to the first ticked one
  const shownId =
    sampleId && (ticked.length === 0 || ticked.includes(sampleId))
      ? sampleId
      : (ticked[0] ?? sampleId)
  const sample = shownId ? doc.samples[shownId] : undefined
  const group = groupId ? doc.groups[groupId] : undefined
  if (sample && !(inspect === 'group' && group))
    return (
      <>
        {ticked.length > 1 && (
          <p className="fsx-faint" data-testid="ws-insp-multi" style={{ margin: '0 0 8px' }}>
            {ticked.length} samples ticked; showing{' '}
            {sample.id === sampleId ? 'the last clicked' : 'the first'} one.
          </p>
        )}
        <SampleDetails key={sample.id} id={sample.id} />
      </>
    )
  if (group) return <GroupDetails id={group.id} />
  return <p className="fsx-faint">Select a sample or group and its properties appear here.</p>
}

function GroupDetails({ id }: { id: string }) {
  const group = useWorkspace((s) => s.doc.groups[id])
  const samples = useWorkspace((s) => s.doc.samples)
  const dispatch = useWorkspace((s) => s.dispatch)
  const setDialog = useSetAtom(wsDialogAtom)
  const members = useMemo(
    () => Object.values(samples).filter((s) => s.groupId === id),
    [samples, id],
  )
  if (!group) return null
  const suggest = !group.controls && looksLikeControls(group.name, members)
  return (
    <>
      <h3 className="fsx-h" style={{ marginTop: 0 }}>
        Group
      </h3>
      <dl className="fsx-kv">
        <dt>Name</dt>
        <dd>{groupLabel(group.name)}</dd>
        <dt>Samples</dt>
        <dd className="fs-num">{members.length}</dd>
        <dt>Populations</dt>
        <dd className="fs-num">{group.gateOrder.length}</dd>
        <dt>Tailored</dt>
        <dd className="fs-num">
          {Object.keys(group.tailored).length}{' '}
          {Object.keys(group.tailored).length === 1 ? 'sample' : 'samples'}
        </dd>
      </dl>
      <label className="fsx-ws-controls" style={{ display: 'flex', gap: 6, marginTop: 8 }}>
        <input
          type="checkbox"
          checked={!!group.controls}
          onChange={(e) => dispatch({ type: 'setGroupOptions', id, controls: e.target.checked })}
        />
        <span>
          Compensation controls
          <span className="fsx-faint" style={{ display: 'block' }}>
            Single stains and unstained: left out of analysis runs and all-sample exports
          </span>
        </span>
      </label>
      {suggest && (
        <p className="fsx-muted" data-testid="controls-suggest" style={{ margin: '4px 0 0' }}>
          These look like compensation controls.{' '}
          <button
            type="button"
            className="fsx-btn fsx-btn-ghost"
            onClick={() => dispatch({ type: 'setGroupOptions', id, controls: true })}
          >
            Mark as controls
          </button>
        </p>
      )}
      <h3 className="fsx-h">Rule</h3>
      {group.rule ? (
        <p className="fsx-muted" style={{ margin: '0 0 4px' }} data-testid="group-rule">
          {describeRule(group.rule)}
          <span className="fsx-faint" style={{ display: 'block' }}>
            Matching files imported later join this group.
          </span>
        </p>
      ) : (
        <p className="fsx-faint" style={{ margin: '0 0 4px' }}>
          Fill this group from a keyword, tag or name rule.
        </p>
      )}
      <button
        type="button"
        className="fsx-btn"
        onClick={() => setDialog({ kind: 'rule', groupId: id })}
      >
        {group.rule ? 'Edit rule…' : 'Add rule…'}
      </button>
    </>
  )
}

/** The sample's group, with "Move to group…" (moves the selected rows when this sample is among them). */
function GroupPicker({ id }: { id: string }) {
  const doc = useWorkspace((s) => s.doc)
  const selection = useAtomValue(wsSelectionAtom)
  const setDialog = useSetAtom(wsDialogAtom)
  const sample = doc.samples[id]
  if (!sample) return null
  const ids = selection.includes(id) && selection.length > 1 ? selection : [id]
  return (
    <div className="fsx-ws-insp-group" data-testid="ws-insp-group">
      <span className="fsx-muted">Group</span>
      <strong data-testid="sample-group">
        {groupLabel(doc.groups[sample.groupId]?.name ?? '')}
      </strong>
      <button
        type="button"
        className="fsx-btn"
        style={{ whiteSpace: 'nowrap' }}
        title={`Move ${ids.length > 1 ? `the ${ids.length} selected samples` : 'this sample'} to another group (M)`}
        onClick={() => setDialog({ kind: 'move', sampleIds: ids })}
      >
        Move to group…
      </button>
    </div>
  )
}

function SampleDetails({ id }: { id: string }) {
  const sample = useWorkspace((s) => s.doc.samples[id])
  const dispatch = useWorkspace((s) => s.dispatch)
  const status = useRuntime((s) => s.status[id])
  const error = useRuntime((s) => s.errors[id])
  const [filter, setFilter] = useState('')
  const [newTag, setNewTag] = useState('')
  const [tagNote, setTagNote] = useState<string | null>(null)
  /** Text being typed in Name; null shows the document's name. */
  const [draft, setDraft] = useState<string | null>(null)
  const comps = useWorkspace((s) => s.doc.compensations)
  const steps = useWorkspace((s) => s.doc.steps)
  const derivedCount = sample ? sample.params.length - measuredParams(sample.params, steps) : 0
  const compOrder = useWorkspace((s) => s.doc.compensationOrder)
  const setView = useSetAtom(viewAtom)
  const setCompTab = useSetAtom(compTabAtom)
  const setCompGroup = useSetAtom(compGroupAtom)
  /** Matrices whose detectors all exist in this sample. */
  const usable = useMemo(() => {
    const names = new Set(sample?.params.map((p) => p.name) ?? [])
    return compOrder.flatMap((cid) => {
      const c = comps[cid]
      return c?.spec.detectors.every((d) => names.has(d)) ? [c] : []
    })
  }, [comps, compOrder, sample?.params])
  const keywords = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return Object.entries(sample?.keywords ?? {})
      .filter(([k, v]) => !q || k.toLowerCase().includes(q) || v.toLowerCase().includes(q))
      .sort(([a], [b]) => a.localeCompare(b))
  }, [sample?.keywords, filter])
  if (!sample) return null
  const name = draft ?? sample.name

  return (
    <>
      <h3 className="fsx-h" style={{ marginTop: 0 }}>
        Sample
      </h3>
      <label className="fsx-muted" htmlFor="ws-sample-name">
        Name
      </label>
      <input
        id="ws-sample-name"
        className="fsx-input"
        style={{ width: '100%', boxSizing: 'border-box', margin: '2px 0 8px' }}
        value={name}
        aria-invalid={!name.trim()}
        aria-describedby={name.trim() ? undefined : 'ws-sample-name-err'}
        onChange={(e) => {
          setDraft(e.target.value)
          const v = e.target.value.trim()
          if (v) dispatch({ type: 'renameSample', id, name: v }, `rename:${id}`)
        }}
        onBlur={() => setDraft(null)}
      />
      {!name.trim() && (
        <p id="ws-sample-name-err" className="fsx-error" style={{ margin: '-4px 0 8px' }}>
          A sample needs a name; leaving the field keeps "{sample.name}".
        </p>
      )}
      <dl className="fsx-kv">
        <dt>Events</dt>
        <dd className="fs-num">
          {sample.nEvents.toLocaleString()}
          {sample.every ? (
            <span className="fsx-muted" title="Loaded as a subsample to fit in memory">
              {' '}
              (every {ordinal(sample.every)} of {Number(sample.keywords.$TOT ?? 0).toLocaleString()}
              )
            </span>
          ) : null}
        </dd>
        <dt>FCS version</dt>
        <dd>{sample.keywords.FCSVERSION ?? sample.keywords.$VERSION ?? '—'}</dd>
        <dt>Parameters</dt>
        <dd className="fs-num">
          {sample.params.length - derivedCount}
          {derivedCount > 0 && (
            <span
              className="fsx-muted"
              title="Columns added by analysis runs (clusters, embeddings)"
            >
              {' '}
              + {derivedCount} derived
            </span>
          )}
        </dd>
        <dt>Status</dt>
        <dd className={status === 'ready' ? '' : 'fsx-error'}>{error ?? status ?? 'pending'}</dd>
      </dl>

      <GroupPicker id={id} />

      <TailoredGates id={id} />

      <label
        className="fsx-muted"
        htmlFor="ws-sample-comp"
        style={{ display: 'block', marginTop: 8 }}
      >
        Compensation
      </label>
      <div className="fsx-ws-insp-comp">
        <select
          id="ws-sample-comp"
          className="fsx-select"
          title={(() => {
            const c = comps[sample.compensationId ?? '']
            return c ? compLabel(c) : 'No compensation'
          })()}
          value={sample.compensationId ?? ''}
          onChange={(e) =>
            dispatch({
              type: 'assignCompensation',
              sampleIds: [id],
              compensationId: e.target.value || null,
            })
          }
        >
          <option value="">None</option>
          {usable.map((c) => (
            <option key={c.id} value={c.id}>
              {compLabel(c)}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="fsx-btn"
          title="Edit this group's parameter transforms"
          onClick={() => {
            setCompGroup(sample.groupId)
            setCompTab('transforms')
            setView('compensation')
          }}
        >
          Transforms…
        </button>
      </div>

      {sample.paramMap && Object.keys(sample.paramMap).length > 0 && (
        <>
          <h3 className="fsx-h">Channel mappings</h3>
          {Object.entries(sample.paramMap).map(([from, to]) => (
            <div
              key={from}
              data-testid="ws-param-map"
              style={{ display: 'flex', gap: 6, marginBottom: 4, alignItems: 'center' }}
            >
              <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                {from} → {to}
              </span>
              <button
                type="button"
                className="fsx-btn"
                aria-label={`Remove mapping of ${from}`}
                onClick={() =>
                  dispatch({ type: 'setParamMap', sampleIds: [id], map: { [from]: null } })
                }
              >
                Remove
              </button>
            </div>
          ))}
        </>
      )}

      <h3 className="fsx-h">Tags</h3>
      {Object.entries(sample.tags).map(([k, v]) => (
        <div key={k} style={{ display: 'flex', gap: 6, marginBottom: 4 }}>
          <span className="fsx-muted" style={{ width: 90, flexShrink: 0 }}>
            {k}
          </span>
          <input
            className="fsx-input"
            style={{ flex: 1 }}
            aria-label={`Tag ${k}`}
            value={v}
            onChange={(e) =>
              dispatch(
                { type: 'setSampleTag', id, key: k, value: e.target.value },
                `tag:${id}:${k}`,
              )
            }
          />
          <button
            type="button"
            className="fsx-btn fsx-btn-ghost"
            aria-label={`Remove tag ${k}`}
            onClick={() => dispatch({ type: 'setSampleTag', id, key: k, value: null })}
          >
            ×
          </button>
        </div>
      ))}
      <input
        className="fsx-input"
        style={{ width: '100%', boxSizing: 'border-box' }}
        aria-label="Add tag"
        placeholder="Add tag, Enter"
        value={newTag}
        onChange={(e) => {
          setNewTag(e.target.value)
          setTagNote(null)
        }}
        onKeyDown={(e) => {
          const key = newTag.trim()
          if (e.key !== 'Enter' || !key) return
          // An existing tag keeps its value; jump to it instead.
          const existing = Object.keys(sample.tags).find(
            (k) => k.toLowerCase() === key.toLowerCase(),
          )
          if (existing !== undefined) {
            setTagNote(`"${existing}" already exists`)
            document
              .querySelector<HTMLInputElement>(`[aria-label="Tag ${CSS.escape(existing)}"]`)
              ?.focus()
          } else dispatch({ type: 'setSampleTag', id, key, value: '' })
          setNewTag('')
        }}
      />
      {tagNote && (
        <p className="fsx-muted" role="status" style={{ margin: '2px 0 0' }}>
          {tagNote}
        </p>
      )}

      <h3 className="fsx-h">Parameters</h3>
      <table className="fsx-ws-kwtable" aria-label="Parameters">
        <tbody>
          {sample.params.map((p) => (
            <tr key={p.index}>
              <td title={`P${p.index} ${p.name}${p.stain ? ` (${p.stain})` : ''}`}>
                P{p.index} {p.name}
              </td>
              <td>
                {p.stain && p.stain !== p.name ? p.stain : ''}{' '}
                <span className="fsx-faint">
                  {p.kind} ·{' '}
                  {Number.isFinite(p.range)
                    ? Number(p.range.toPrecision(6)).toLocaleString()
                    : p.range}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3 className="fsx-h">Keywords</h3>
      <input
        className="fsx-input"
        style={{ width: '100%', boxSizing: 'border-box', marginBottom: 6 }}
        type="search"
        aria-label="Search keywords"
        placeholder="Search keywords"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      <table className="fsx-ws-kwtable" aria-label="Keywords">
        <tbody>
          {keywords.map(([k, v]) => (
            <tr key={k}>
              <td title={k}>{k}</td>
              <td>{v}</td>
            </tr>
          ))}
          {keywords.length === 0 && (
            <tr>
              <td colSpan={2} className="fsx-faint">
                No keywords match.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </>
  )
}

/** Gates this sample has its own version of (FlowJo "tailored" gates), each revertible. */
function TailoredGates({ id }: { id: string }) {
  const groupId = useWorkspace((s) => s.doc.samples[id]?.groupId)
  const group = useWorkspace((s) => (groupId ? s.doc.groups[groupId] : undefined))
  const dispatch = useWorkspace((s) => s.dispatch)
  const own = Object.keys(group?.tailored[id] ?? {}).filter((g) => group?.gates[g])
  if (!group || own.length === 0) return null
  const revert = (gateIds: string[]) => {
    const key = `untailor:${id}:${Date.now()}`
    for (const gateId of gateIds)
      dispatch({ type: 'tailorGate', groupId: group.id, sampleId: id, gateId, shape: null }, key)
  }
  return (
    <section aria-label="Tailored gates" data-testid="tailored-gates">
      <h3 className="fsx-h">Tailored gates</h3>
      <p className="fsx-muted" style={{ margin: '0 0 4px' }}>
        This sample has its own version of {own.length} gate{own.length === 1 ? '' : 's'} of group{' '}
        {groupLabel(group.name)}; the other samples use the group&apos;s.
      </p>
      <ul className="fsx-ws-tailored">
        {own.map((g) => (
          <li key={g}>
            <span title={populationPath(group.gates, g)}>{group.gates[g]?.name}</span>
            <button
              type="button"
              className="fsx-btn fsx-btn-ghost"
              onClick={() => revert([g])}
              title="Use the group's gate for this sample again"
            >
              Revert to group gate
            </button>
          </li>
        ))}
      </ul>
      {own.length > 1 && (
        <button type="button" className="fsx-btn" onClick={() => revert(own)}>
          Revert all {own.length} to the group gates
        </button>
      )}
    </section>
  )
}
