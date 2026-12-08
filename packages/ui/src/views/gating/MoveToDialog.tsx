import { descendants, type GateDoc } from '@flowstate/state'
import { useState } from 'react'
import { Modal } from '../../design-system/components'
import { treeRows } from './lib'
import { SignedName } from './SignedName'

const ROOT = '__root__'

/** "Move to…": pick the population a gate (with its child gates) moves under. */
export function MoveToDialog({
  gates,
  id,
  onMove,
  onClose,
}: {
  gates: GateDoc[]
  id: string
  onMove: (parent: string | null) => void
  onClose: () => void
}) {
  const byId = Object.fromEntries(gates.map((g) => [g.id, g]))
  const g = byId[id]
  const below = new Set(g ? [id, ...descendants(byId, id)] : [])
  const rows = treeRows(gates, new Set()).filter((r) => !below.has(r.gate.id))
  const current = g?.parent ?? ROOT
  const [pick, setPick] = useState<string | null>(null)
  if (!g) return null
  const radio = (value: string, label: string, depth: number) => (
    <label
      key={value}
      className="fs-g-check fs-g-moverow"
      style={{ paddingLeft: depth * 12 }}
      data-testid={`moveto-${label}`}
    >
      <input
        type="radio"
        name="fs-moveto"
        value={value}
        checked={pick === value}
        disabled={value === current}
        onChange={() => setPick(value)}
      />
      <span>
        <SignedName name={label} />
        {value === current && <span className="fs-g-dim"> (now here)</span>}
      </span>
    </label>
  )
  return (
    <Modal title={`Move ${g.name} to…`} onClose={onClose} testId="moveto-dialog">
      <form
        className="fs-g-moveto"
        onSubmit={(e) => {
          e.preventDefault()
          if (pick === null) return
          onMove(pick === ROOT ? null : pick)
        }}
      >
        <p className="fs-hint">{g.name} and its child gates move under the population you pick.</p>
        <fieldset className="fs-g-movelist" aria-label="New parent population">
          {radio(ROOT, 'All events', 0)}
          {rows.map((r) => radio(r.gate.id, r.gate.name, r.depth + 1))}
        </fieldset>
        <div className="fs-modal-actions">
          <button type="button" className="fsx-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="fsx-btn fsx-btn-primary"
            disabled={pick === null}
            data-testid="moveto-ok"
          >
            Move
          </button>
        </div>
      </form>
    </Modal>
  )
}
