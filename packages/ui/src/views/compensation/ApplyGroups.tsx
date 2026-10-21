import type { CompDoc, WorkspaceDoc } from '@flowstate/state'
import { useMemo, useState } from 'react'
import { groupLabel } from '../workspace/samples'
import { canApply, groupSamples } from './groups'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export interface ApplyTarget {
  id: string
  name: string
  controls: boolean
  /** Group samples that have every detector of the matrix. */
  sampleIds: string[]
  /** Group samples without the matrix's detectors (skipped). */
  skipped: number
  /** Group samples already using the matrix. */
  using: number
}

/** Every group with samples, with what applying `comp` would do to it. */
export function applyTargets(doc: WorkspaceDoc, comp: CompDoc): ApplyTarget[] {
  return doc.groupOrder.flatMap((gid) => {
    const g = doc.groups[gid]
    const ss = g ? groupSamples(doc, gid) : []
    if (!g || ss.length === 0) return []
    const ok = ss.filter((s) => canApply(comp.spec, s.params))
    return [
      {
        id: gid,
        name: groupLabel(g.name),
        controls: !!g.controls,
        sampleIds: ok.map((s) => s.id),
        skipped: ss.length - ok.length,
        using: ss.filter((s) => s.compensationId === comp.id).length,
      },
    ]
  })
}

/**
 * Groups ticked at first: every group that can use the matrix except compensation controls and
 * the group the matrix was computed from.
 */
export function defaultTargets(targets: ApplyTarget[], source?: string): string[] {
  const ok = targets.filter((t) => t.sampleIds.length > 0 && !t.controls)
  const notSource = ok.filter((t) => t.id !== source)
  return (notSource.length > 0 ? notSource : ok).map((t) => t.id)
}

/** "Apply to groups…": tick groups, then apply the matrix to all their samples in one undo step. */
export function ApplyGroupsPanel({
  doc,
  comp,
  source,
  busy,
  onApply,
  onClose,
}: {
  doc: WorkspaceDoc
  comp: CompDoc
  /** Group the controls came from (not ticked by default). */
  source?: string | undefined
  busy: boolean
  onApply: (sampleIds: string[], groupNames: string[]) => void
  onClose: () => void
}) {
  const targets = useMemo(() => applyTargets(doc, comp), [doc, comp])
  const [picked, setPicked] = useState<string[]>(() => defaultTargets(targets, source))
  const chosen = targets.filter((t) => picked.includes(t.id))
  const ids = chosen.flatMap((t) => t.sampleIds)
  const exceptControls = targets
    .filter((t) => !t.controls && t.sampleIds.length > 0 && t.id !== source)
    .map((t) => t.id)
  return (
    <section className="fsx-apply" aria-label="Apply matrix to groups">
      <h3 className="fsx-h" style={{ marginTop: 0 }}>
        Apply “{comp.name}” to groups
      </h3>
      <ul className="fsx-apply-list">
        {targets.map((t) => (
          <li key={t.id}>
            <label>
              <input
                type="checkbox"
                aria-label={`Apply to ${t.name}`}
                checked={picked.includes(t.id)}
                disabled={t.sampleIds.length === 0}
                onChange={(e) =>
                  setPicked((p) => (e.target.checked ? [...p, t.id] : p.filter((x) => x !== t.id)))
                }
              />
              <span className="fsx-apply-name">{t.name}</span>
              {t.controls && <span className="fsx-chip">controls</span>}
              {t.id === source && <span className="fsx-chip">controls used</span>}
              <span className="fsx-faint">
                {plural(t.sampleIds.length, 'sample')}
                {t.using > 0 ? ` · ${t.using} already use it` : ''}
                {t.skipped > 0 ? ` · ${t.skipped} lack its detectors` : ''}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div className="fsx-toolbar" style={{ border: 0, padding: '6px 0 0', flexWrap: 'wrap' }}>
        <button
          type="button"
          className="fsx-btn"
          disabled={exceptControls.length === 0}
          onClick={() => setPicked(exceptControls)}
        >
          All samples except controls
        </button>
        <span className="fsx-spacer" />
        <button type="button" className="fsx-btn" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
          disabled={busy || ids.length === 0}
          onClick={() =>
            onApply(
              ids,
              chosen.map((t) => t.name),
            )
          }
        >
          Apply to {plural(ids.length, 'sample')}
          {chosen.length > 1 ? ` in ${chosen.length} groups` : ''}
        </button>
      </div>
    </section>
  )
}
