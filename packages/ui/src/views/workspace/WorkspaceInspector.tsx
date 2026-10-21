import { useWorkspace } from '@flowstate/state'
import { useAtomValue, useSetAtom } from 'jotai'
import { useMemo, useState } from 'react'
import '../../project/ui.css'
import { useRuntime } from '../../runtime'
import { selectedGroupAtom, selectedSampleAtom, viewAtom } from '../../shell/atoms'
import { compGroupAtom, compTabAtom } from '../compensation/state'
import { wsInspectAtom } from './state'
import './workspace.css'

export function WorkspaceInspector() {
  const sampleId = useAtomValue(selectedSampleAtom)
  const groupId = useAtomValue(selectedGroupAtom)
  const inspect = useAtomValue(wsInspectAtom)
  const doc = useWorkspace((s) => s.doc)
  const sample = sampleId ? doc.samples[sampleId] : undefined
  const group = groupId ? doc.groups[groupId] : undefined
  if (sample && !(inspect === 'group' && group))
    return <SampleDetails key={sample.id} id={sample.id} />
  if (group) {
    const members = Object.values(doc.samples).filter((s) => s.groupId === group.id)
    return (
      <>
        <h3 className="fsx-h" style={{ marginTop: 0 }}>
          Group
        </h3>
        <dl className="fsx-kv">
          <dt>Name</dt>
          <dd>{group.name}</dd>
          <dt>Samples</dt>
          <dd className="fs-num">{members.length}</dd>
          <dt>Populations</dt>
          <dd className="fs-num">{group.gateOrder.length}</dd>
          <dt>Tailored</dt>
          <dd className="fs-num">{Object.keys(group.tailored).length} samples</dd>
        </dl>
      </>
    )
  }
  return <p className="fsx-faint">Select a sample or group and its properties appear here.</p>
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
        <dd className="fs-num">{sample.nEvents.toLocaleString()}</dd>
        <dt>FCS version</dt>
        <dd>{sample.keywords.FCSVERSION ?? sample.keywords.$VERSION ?? '—'}</dd>
        <dt>Parameters</dt>
        <dd className="fs-num">{sample.params.length}</dd>
        <dt>Status</dt>
        <dd className={status === 'ready' ? '' : 'fsx-error'}>{error ?? status ?? 'pending'}</dd>
      </dl>

      <label
        className="fsx-muted"
        htmlFor="ws-sample-comp"
        style={{ display: 'block', marginTop: 8 }}
      >
        Compensation
      </label>
      <div style={{ display: 'flex', gap: 6, margin: '2px 0 8px' }}>
        <select
          id="ws-sample-comp"
          className="fsx-select"
          style={{ flex: 1, minWidth: 0 }}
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
              {c.name}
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
      <div className="fsx-scroll" style={{ maxHeight: 220 }}>
        <table className="fsx-ws-kwtable">
          <tbody>
            {sample.params.map((p) => (
              <tr key={p.index}>
                <td>
                  P{p.index} {p.name}
                </td>
                <td>
                  {p.stain ?? ''}{' '}
                  <span className="fsx-faint">
                    {p.kind} · {p.range}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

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
      <div className="fsx-scroll" style={{ maxHeight: 320 }}>
        <table className="fsx-ws-kwtable">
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
      </div>
    </>
  )
}
