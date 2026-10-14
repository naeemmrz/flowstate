import type { CompSpec } from '@flowstate/schemas'
import { useAtom } from 'jotai'
import { useMemo, useState } from 'react'
import { type ChannelFilter, visibleDetectors } from './groups'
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

function DetectorHeader({
  name,
  stain,
  scope,
}: {
  name: string
  stain: string | undefined
  scope: 'row' | 'col'
}) {
  return (
    <th scope={scope} title={stain ? `${name} · ${stain}` : name} className="fsx-det-h">
      <span className="fsx-det">{name}</span>
      {stain && <span className="fsx-stain">{stain}</span>}
    </th>
  )
}

export function MatrixEditor({
  spec,
  reference,
  filter,
  labels,
  readOnly,
  onChange,
}: {
  spec: CompSpec
  /** Acquisition matrix to highlight differences against. */
  reference: CompSpec | null
  filter: ChannelFilter
  /** Marker/fluorophore per detector, shown under the detector name. */
  labels: Record<string, string>
  /** Show the values without allowing edits (the acquisition matrix). */
  readOnly?: boolean
  /** Called with the edited matrix and a key that coalesces edits of one cell into one undo step. */
  onChange: (spec: CompSpec, key: string) => void
}) {
  const [active, setActive] = useAtom(compCellAtom)
  const [showDiff, setShowDiff] = useState(true)
  const n = spec.detectors.length
  const shown = useMemo(() => visibleDetectors(spec.detectors, filter), [spec.detectors, filter])
  const validation = useMemo(() => validateSpillover(spec), [spec])
  const diffs = useMemo(() => (reference ? diffMatrices(spec, reference) : []), [spec, reference])
  const diffSet = useMemo(() => new Set(diffs.map((d) => `${d.row}-${d.col}`)), [diffs])

  const onKey = (e: React.KeyboardEvent, r: number, c: number) => {
    const dir = { ArrowUp: -1, ArrowDown: 1, Enter: 1 }[e.key as 'ArrowUp']
    if (!dir) return
    e.preventDefault()
    const next = shown[shown.indexOf(r) + dir]
    if (next === undefined) return
    ;(e.currentTarget.closest('table') as HTMLElement)
      .querySelector<HTMLInputElement>(`[data-cell="${next}-${c}"]`)
      ?.focus()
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
        {reference && !readOnly && (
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
                onClick={() => onChange(reference, 'reset')}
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
              {shown.map((c) => (
                <DetectorHeader
                  key={spec.detectors[c]}
                  name={spec.detectors[c] as string}
                  stain={labels[spec.detectors[c] as string]}
                  scope="col"
                />
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const rowName = spec.detectors[r] as string
              return (
                <tr key={rowName}>
                  <DetectorHeader name={rowName} stain={labels[rowName]} scope="row" />
                  {shown.map((c) => {
                    const colName = spec.detectors[c] as string
                    const value = spec.values[r * n + c] ?? 0
                    const diag = r === c
                    return (
                      <td
                        key={colName}
                        style={{ background: heatBackground(value, diag) }}
                        data-diff={showDiff && diffSet.has(`${r}-${c}`)}
                        data-active={active?.row === r && active?.col === c}
                        onKeyDown={(e) => onKey(e, r, c)}
                        onClick={() => setActive({ row: r, col: c })}
                      >
                        <Cell
                          value={value}
                          disabled={diag || !!readOnly}
                          label={`${rowName} into ${colName}, percent`}
                          cell={`${r}-${c}`}
                          onFocus={() => setActive({ row: r, col: c })}
                          onCommit={(v) => onChange(setCell(spec, r, c, v), `cell:${r}:${c}`)}
                        />
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
