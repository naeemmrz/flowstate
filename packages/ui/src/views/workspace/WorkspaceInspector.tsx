import { useWorkspace } from '@flowstate/state'
import { useAtomValue } from 'jotai'
import { useMemo, useState } from 'react'
import '../../project/ui.css'
import { useRuntime } from '../../runtime'
import { selectedGroupAtom, selectedSampleAtom } from '../../shell/atoms'
import './workspace.css'

export function WorkspaceInspector() {
  const sampleId = useAtomValue(selectedSampleAtom)
  const groupId = useAtomValue(selectedGroupAtom)
  const doc = useWorkspace((s) => s.doc)
  const sample = sampleId ? doc.samples[sampleId] : undefined
  if (sample) return <SampleDetails id={sample.id} />
  const group = groupId ? doc.groups[groupId] : undefined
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
  const keywords = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return Object.entries(sample?.keywords ?? {})
      .filter(([k, v]) => !q || k.toLowerCase().includes(q) || v.toLowerCase().includes(q))
      .sort(([a], [b]) => a.localeCompare(b))
  }, [sample?.keywords, filter])
  if (!sample) return null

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
        value={sample.name}
        onChange={(e) =>
          dispatch({ type: 'renameSample', id, name: e.target.value }, `rename:${id}`)
        }
      />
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
        onChange={(e) => setNewTag(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && newTag.trim()) {
            dispatch({ type: 'setSampleTag', id, key: newTag.trim(), value: '' })
            setNewTag('')
          }
        }}
      />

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
                <td>{k}</td>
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
