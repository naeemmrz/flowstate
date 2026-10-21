import { type GateDoc, populationPath } from '@flowstate/state'
import { useState } from 'react'
import { cleanName, NAME_MAX } from './lib'

type Op = 'and' | 'or' | 'not'

const OPS: { op: Op; label: string; hint: string }[] = [
  { op: 'and', label: 'AND', hint: 'Events in every chosen population' },
  { op: 'or', label: 'OR', hint: 'Events in any chosen population' },
  { op: 'not', label: 'NOT', hint: 'Events of the parent outside the chosen population' },
]

/** Inline form under the population tree: combine chosen populations into a boolean gate. */
export function BooleanForm({
  gates,
  initial,
  onCreate,
  onCancel,
}: {
  gates: GateDoc[]
  initial: string[]
  onCreate: (op: Op, operands: string[], name: string | null) => void
  onCancel: () => void
}) {
  const [op, setOp] = useState<Op>(initial.length === 1 ? 'not' : 'and')
  const [picked, setPicked] = useState<string[]>(initial)
  const [name, setName] = useState('')
  const byId = Object.fromEntries(gates.map((g) => [g.id, g]))
  const need = op === 'not' ? picked.length === 1 : picked.length >= 2
  const toggle = (id: string) =>
    setPicked((p) =>
      op === 'not'
        ? p[0] === id
          ? []
          : [id]
        : p.includes(id)
          ? p.filter((x) => x !== id)
          : [...p, id],
    )
  return (
    <form
      className="fs-g-boolform"
      aria-label="Boolean gate"
      onSubmit={(e) => {
        e.preventDefault()
        if (need) onCreate(op, picked, cleanName(name))
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') onCancel()
      }}
    >
      <div className="fs-panel-subheader">Combine populations</div>
      <fieldset className="fs-g-seg" aria-label="Operation">
        {OPS.map((o) => (
          <button
            key={o.op}
            type="button"
            className="fs-g-textbtn"
            aria-pressed={op === o.op}
            title={o.hint}
            onClick={() => {
              setOp(o.op)
              if (o.op === 'not') setPicked((p) => p.slice(0, 1))
            }}
          >
            {o.label}
          </button>
        ))}
      </fieldset>
      <fieldset className="fs-g-boollist" aria-label="Populations to combine">
        {gates.map((g) => (
          <label key={g.id} className="fs-g-check" title={populationPath(byId, g.id)}>
            <input
              type={op === 'not' ? 'radio' : 'checkbox'}
              name="fs-bool-operand"
              checked={picked.includes(g.id)}
              onChange={() => toggle(g.id)}
            />
            <span>{g.name}</span>
          </label>
        ))}
      </fieldset>
      <label className="fs-g-field">
        <span>Name</span>
        <input
          value={name}
          maxLength={NAME_MAX}
          placeholder="Automatic"
          aria-label="Boolean gate name"
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <p className="fs-hint">
        {op === 'not'
          ? 'Pick one population.'
          : `Pick two or more populations (${picked.length} picked).`}
      </p>
      <div className="fs-g-actions">
        <button type="submit" className="fs-g-primary" disabled={!need}>
          Create gate
        </button>
        <button type="button" className="fs-g-textbtn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}
