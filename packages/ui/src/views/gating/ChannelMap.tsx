import type { ParamInfo } from '@flowstate/schemas'
import {
  mapClash,
  mapNotes,
  markerKey,
  markerMatch,
  markerOf,
  sourceOfChannel,
  useWorkspace,
} from '@flowstate/state'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Modal } from '../../design-system/components'

/**
 * Offers to map the gate parameters a sample lacks onto its own channels: "Use <param> (<marker>)"
 * where a parameter has the same marker ($PnS), and "Map channels…" for a dialog with a choice per
 * parameter. Mappings are per sample and undoable (`setParamMap`).
 */
export function ChannelMapActions({
  sampleId,
  names,
}: {
  sampleId: string
  names: readonly string[]
}) {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const [open, setOpen] = useState(false)
  const sample = doc.samples[sampleId]
  if (!sample || names.length === 0) return null
  const hits = names.flatMap((n) => {
    const hit = markerMatch(sample, markerOf(doc, n))
    return hit && hit.name !== n ? [{ from: n, to: hit.name, marker: hit.stain ?? '' }] : []
  })
  return (
    <span className="fs-chmap" data-testid="channel-map-actions">
      {hits.map((h) => (
        <button
          key={h.from}
          type="button"
          className="fs-chmap-btn"
          data-testid="channel-map-use"
          data-tip={`Gates on '${h.from}' use '${h.to}' on this sample`}
          onClick={() =>
            dispatch({ type: 'setParamMap', sampleIds: [sampleId], map: { [h.from]: h.to } })
          }
        >
          Use {h.to} ({h.marker})
        </button>
      ))}
      <button
        type="button"
        className="fs-chmap-btn"
        data-testid="channel-map-open"
        onClick={() => setOpen(true)}
      >
        Map channels…
      </button>
      {/* in the body: the plot's message box lets clicks through to the plot */}
      {open &&
        createPortal(
          <ChannelMapDialog sampleId={sampleId} names={names} onClose={() => setOpen(false)} />,
          document.body,
        )}
    </span>
  )
}

const NONE = ''

function ChannelMapDialog({
  sampleId,
  names,
  onClose,
}: {
  sampleId: string
  names: readonly string[]
  onClose: () => void
}) {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const sample = doc.samples[sampleId]
  const [pick, setPick] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      names.map((n) => [n, sample ? (markerMatch(sample, markerOf(doc, n))?.name ?? NONE) : NONE]),
    ),
  )
  const [wholeGroup, setWholeGroup] = useState(false)
  if (!sample) return null
  // a channel can stand in for one gate parameter only: two picks of it here block Apply, an older
  // mapping of another parameter onto it is replaced
  const clashOf = (n: string, channel: string) => {
    const twin = names.find((m) => m !== n && pick[m] === channel)
    if (twin) return { name: twin, inDialog: true }
    const old = mapClash(sample, n, channel)
    return old && !names.includes(old) ? { name: old, inDialog: false } : undefined
  }
  const blocked = names.some((n) => pick[n] && clashOf(n, pick[n] as string)?.inDialog)
  const apply = () => {
    if (blocked) return
    const map: Record<string, string | null> = {}
    for (const n of names) if (pick[n]) map[n] = pick[n] as string
    if (Object.keys(map).length === 0) return onClose()
    const ids = wholeGroup
      ? doc.sampleOrder.filter((id) => doc.samples[id]?.groupId === sample.groupId)
      : [sampleId]
    dispatch({ type: 'setParamMap', sampleIds: ids, map })
    onClose()
  }
  return (
    <Modal title="Map channels" onClose={onClose} testId="channel-map-dialog">
      <form
        className="fs-newgate"
        onSubmit={(e) => {
          e.preventDefault()
          apply()
        }}
      >
        <p>
          {sample.name} has no channel named like these gate parameters. Choose the channel that
          measures the same marker. Gate shapes keep their own units and scale.
        </p>
        {names.map((n) => {
          const chosen = pick[n] ?? NONE
          const key = markerKey({ name: n, stain: markerOf(doc, n) } as ParamInfo)
          const also = key
            ? sample.params.filter((p) => markerKey(p) === key && p.name !== chosen)
            : []
          const notes = chosen ? mapNotes(doc, sample, n, chosen).map((x) => x.text) : []
          const other = chosen ? clashOf(n, chosen) : undefined
          if (other?.inDialog) notes.push(`Already used for '${other.name}' in this dialog.`)
          else if (other) notes.push(`Replaces the mapping of '${other.name}' onto ${chosen}.`)
          return (
            <div key={n} className="fs-chmap-row">
              <label className="fs-g-field fs-chmap-field">
                <span>{n}</span>
                <select
                  className="fs-chmap-select"
                  value={chosen}
                  data-testid={`channel-map-select-${n}`}
                  onChange={(e) => setPick({ ...pick, [n]: e.target.value })}
                >
                  <option value={NONE}>Not mapped</option>
                  {sample.params.map((p) => (
                    <option key={p.index} value={p.name}>
                      {p.name}
                      {p.stain ? ` (${p.stain})` : ''}
                    </option>
                  ))}
                </select>
              </label>
              {also.length > 0 && (
                <p className="fs-chmap-hint">
                  {chosen ? 'Other channels' : 'Channels'} with this marker:{' '}
                  {also.map((p) => p.name).join(', ')}.
                </p>
              )}
              {notes.map((t) => (
                <p
                  key={t}
                  className="fs-chmap-warn"
                  data-testid="channel-map-warning"
                  role="status"
                >
                  {t}
                </p>
              ))}
            </div>
          )
        })}
        <label className="fs-g-check">
          <input
            type="checkbox"
            checked={wholeGroup}
            onChange={(e) => setWholeGroup(e.target.checked)}
          />
          <span>Apply to every sample in this group that lacks the parameter</span>
        </label>
        <div className="fs-modal-actions">
          <button type="button" className="fsx-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="fsx-btn fsx-btn-primary"
            data-testid="channel-map-apply"
            disabled={blocked}
          >
            Apply
          </button>
        </div>
      </form>
    </Modal>
  )
}

/**
 * In the Inspector of a gate on a mapped sample: the gate belongs to the whole group, and its
 * edges are in the units of the group's own channel, not of the one this sample reads it from.
 */
export function SharedGateNote({
  sampleId,
  params,
}: {
  sampleId: string
  params: readonly string[]
}) {
  const doc = useWorkspace((s) => s.doc)
  const sample = doc.samples[sampleId]
  const map = sample?.paramMap
  const used = [
    ...new Set(params.map((p) => (sample ? (sourceOfChannel(sample, p) ?? p) : p))),
  ].filter((p) => map?.[p])
  if (!sample || !map || used.length === 0) return null
  const others = doc.sampleOrder.filter(
    (id) => id !== sampleId && doc.samples[id]?.groupId === sample.groupId,
  ).length
  return (
    <p className="fs-chmap-hint" data-testid="shared-gate-note">
      This gate is shared by {others} other sample{others === 1 ? '' : 's'} of the group, and its
      edges are in the units of {used.map((p) => `'${p}'`).join(', ')}, which this sample reads from{' '}
      {used.map((p) => map[p]).join(', ')}. Editing it here changes it for every sample; use Edit
      for this sample only to change it here alone.
    </p>
  )
}
