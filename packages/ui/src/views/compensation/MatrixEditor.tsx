import type { CompSpec } from '@flowstate/schemas'
import { type CompDoc, useWorkspace } from '@flowstate/state'
import { useAtom } from 'jotai'
import { useMemo, useState } from 'react'
import { diffMatrices, fmtPercent, heatBackground, setCell, validateSpillover } from './spillover'
import { compCellAtom } from './state'

function Cell(props: {
  value: number
  disabled: boolean
  label: string
  cell: string
  onCommit: (v: number) => void
  onFocus: () => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <input
      aria-label={props.label}
      data-cell={props.cell}
      inputMode="decimal"
      disabled={props.disabled}
      value={draft ?? fmtPercent(props.value)}
      onFocus={(e) => {
        e.currentTarget.select()
        props.onFocus()
      }}
      onChange={(e) => {
        setDraft(e.target.value)
        const n = Number.parseFloat(e.target.value)
        if (Number.isFinite(n)) props.onCommit(n / 100)
      }}
      onBlur={() => setDraft(null)}
    />
  )
}

export function MatrixEditor({ comp, reference }: { comp: CompDoc; reference: CompSpec | null }) {
  const dispatch = useWorkspace((s) => s.dispatch)
  const [active, setActive] = useAtom(compCellAtom)
  const [showDiff, setShowDiff] = useState(true)
  const spec = comp.spec
  const n = spec.detectors.length
  const validation = useMemo(() => validateSpillover(spec), [spec])
  const diffs = useMemo(() => (reference ? diffMatrices(spec, reference) : []), [spec, reference])
  const diffSet = useMemo(() => new Set(diffs.map((d) => `${d.row}-${d.col}`)), [diffs])

  const onKey = (e: React.KeyboardEvent, r: number, c: number) => {
    const move = { ArrowUp: [-1, 0], ArrowDown: [1, 0], Enter: [1, 0] }[e.key as 'ArrowUp'] as
      | [number, number]
      | undefined
    if (!move) return
    e.preventDefault()
    const el = (e.currentTarget.closest('table') as HTMLElement).querySelector<HTMLInputElement>(
      `[data-cell="${r + move[0]}-${c + move[1]}"]`,
    )
    el?.focus()
  }

  return (
    <div>
      <div className="fsx-toolbar" style={{ padding: '0 0 8px', border: 0 }}>
        {validation.ok ? (
          <span
            className={`fsx-chip ${validation.pivotRatio > 50 ? 'fsx-chip-warn' : 'fsx-chip-ok'}`}
          >
            {validation.pivotRatio > 50 ? 'invertible but ill-conditioned' : 'invertible'}
          </span>
        ) : (
          <span className="fsx-chip fsx-chip-bad" role="alert">
            {validation.error}
          </span>
        )}
        {reference && (
          <>
            <label className="fsx-muted">
              <input
                type="checkbox"
                checked={showDiff}
                onChange={(e) => setShowDiff(e.target.checked)}
              />{' '}
              highlight changes vs acquisition
            </label>
            <span className="fsx-chip">{diffs.length} changed</span>
            {diffs.length > 0 && (
              <button
                type="button"
                className="fsx-btn"
                onClick={() =>
                  dispatch({ type: 'updateCompensation', id: comp.id, spec: reference })
                }
              >
                Reset to acquisition
              </button>
            )}
          </>
        )}
        <span className="fsx-faint">values in % · rows = fluorochrome, columns = detector</span>
      </div>
      <div className="fsx-scroll" style={{ maxHeight: 'calc(100vh - 280px)', maxWidth: '100%' }}>
        <table className="fsx-matrix" aria-label="Spillover matrix">
          <thead>
            <tr>
              <th />
              {spec.detectors.map((d) => (
                <th key={d} scope="col">
                  {d}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {spec.detectors.map((rowName, r) => (
              <tr key={rowName}>
                <th scope="row">{rowName}</th>
                {spec.detectors.map((colName, c) => {
                  const value = spec.values[r * n + c] ?? 0
                  const diag = r === c
                  return (
                    <td
                      key={colName}
                      style={{ background: heatBackground(value, diag) }}
                      data-diff={showDiff && diffSet.has(`${r}-${c}`)}
                      data-active={active?.row === r && active?.col === c}
                      onKeyDown={(e) => onKey(e, r, c)}
                    >
                      <Cell
                        value={value}
                        disabled={diag}
                        label={`${rowName} into ${colName}, percent`}
                        cell={`${r}-${c}`}
                        onFocus={() => setActive({ row: r, col: c })}
                        onCommit={(v) =>
                          dispatch(
                            {
                              type: 'updateCompensation',
                              id: comp.id,
                              spec: setCell(spec, r, c, v),
                            },
                            `comp:${comp.id}:${r}:${c}`,
                          )
                        }
                      />
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
