import { type GateDoc, populationPath } from '@flowstate/state'
import { useEffect, useId, useRef, useState } from 'react'
import { cleanName, NAME_MAX, treeRows } from './lib'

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
  onCreate: (op: Op, operands: string[], negate: boolean[], name: string | null) => void
  onCancel: () => void
}) {
  const [op, setOp] = useState<Op>(initial.length === 1 ? 'not' : 'and')
  const [picked, setPicked] = useState<string[]>(initial)
  const [negated, setNegated] = useState<ReadonlySet<string>>(new Set())
  const [name, setName] = useState('')
  const formRef = useRef<HTMLFormElement>(null)
  const headId = useId()
  // Opening moves focus into the form, so keyboard and screen-reader users land in it.
  useEffect(() => {
    formRef.current?.querySelector<HTMLElement>('button, input')?.focus()
  }, [])
  /** Close and give focus back to the "Combine populations…" button it replaced. */
  const cancel = () => {
    onCancel()
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('[data-testid="bool-open"]')?.focus(),
    )
  }
  const byId = Object.fromEntries(gates.map((g) => [g.id, g]))
  const rows = treeRows(gates, new Set())
  // Names repeat across branches (a pasted "Treg" under CD4 and CD8): show the path for those.
  const seen = new Map<string, number>()
  for (const g of gates) seen.set(g.name, (seen.get(g.name) ?? 0) + 1)
  const label = (g: GateDoc) => ((seen.get(g.name) ?? 0) > 1 ? populationPath(byId, g.id) : g.name)
  const flipNot = (id: string) =>
    setNegated((n) => {
      const out = new Set(n)
      if (!out.delete(id)) out.add(id)
      return out
    })
  // Operands in tree order, whatever order they were ticked in.
  const ordered = rows.map((r) => r.gate.id).filter((id) => picked.includes(id))
  const expr = ordered
    .map((id) => {
      const g = byId[id]
      if (!g) return ''
      return op === 'not' || negated.has(id) ? `NOT ${label(g)}` : label(g)
    })
    .join(op === 'or' ? ' OR ' : ' AND ')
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
      ref={formRef}
      className="fs-g-boolform"
      aria-labelledby={headId}
      data-testid="bool-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (need)
          onCreate(
            op,
            ordered,
            op === 'not' ? [] : ordered.map((id) => negated.has(id)),
            cleanName(name),
          )
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') {
          e.preventDefault()
          cancel()
        }
      }}
    >
      <div className="fs-panel-subheader" id={headId}>
        Combine populations
      </div>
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
        {rows.map(({ gate: g, depth }) => (
          <div key={g.id} className="fs-g-boolrow" style={{ paddingLeft: depth * 12 }}>
            <label className="fs-g-check" title={populationPath(byId, g.id)}>
              <input
                type={op === 'not' ? 'radio' : 'checkbox'}
                name="fs-bool-operand"
                checked={picked.includes(g.id)}
                onChange={() => toggle(g.id)}
              />
              <span>{label(g)}</span>
            </label>
            {op !== 'not' && picked.includes(g.id) && (
              <button
                type="button"
                className="fs-g-textbtn fs-g-boolnot"
                aria-pressed={negated.has(g.id)}
                aria-label={`Use NOT ${label(g)}`}
                title="Use the events outside this population"
                onClick={() => flipNot(g.id)}
              >
                NOT
              </button>
            )}
          </div>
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
      <p className="fs-hint" data-testid="bool-expr">
        {need
          ? expr
          : op === 'not'
            ? 'Pick one population.'
            : `Pick two or more populations (${picked.length} picked).`}
      </p>
      {op !== 'not' && (
        <p className="fs-hint">
          To mix AND and OR, create one gate first and combine it in a second gate.
        </p>
      )}
      <div className="fs-g-actions">
        <button type="submit" className="fs-g-primary" disabled={!need}>
          Create gate
        </button>
        <button type="button" className="fs-g-textbtn" onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}
