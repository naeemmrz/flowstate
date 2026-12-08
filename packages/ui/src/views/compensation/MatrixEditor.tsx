import type { CompSpec } from '@flowstate/schemas'
import { useAtom } from 'jotai'
import { type CSSProperties, type KeyboardEvent, useEffect, useMemo, useState } from 'react'
import { type ChannelFilter, visibleDetectors } from './groups'
import {
  diffMatrices,
  fmtCell,
  fmtPercent,
  fullPercent,
  heatBackground,
  isIdentity,
  isNoise,
  isUnusual,
  moveCell,
  parseCellInput,
  setCell,
  validateSpillover,
} from './spillover'

/** Which way a scroll box has more content than it shows, kept current as it scrolls or resizes. */
function useOverflow(el: HTMLElement | null): { right: boolean; down: boolean } {
  const [more, setMore] = useState({ right: false, down: false })
  useEffect(() => {
    if (!el) return
    const measure = () => {
      const right = el.scrollWidth - el.clientWidth - el.scrollLeft > 1
      const down = el.scrollHeight - el.clientHeight - el.scrollTop > 1
      setMore((m) => (m.right === right && m.down === down ? m : { right, down }))
    }
    measure()
    el.addEventListener('scroll', measure, { passive: true })
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    ro?.observe(el)
    const table = el.firstElementChild
    if (table) ro?.observe(table)
    return () => {
      el.removeEventListener('scroll', measure)
      ro?.disconnect()
    }
  }, [el])
  return more
}

import { compCellAtom } from './state'

function Cell(props: {
  value: number
  disabled: boolean
  label: string
  cell: string
  /** Returns an error to show instead of committing, or null when the value was taken. */
  onCommit: (v: number) => string | null
  onError: (e: string | null) => void
  onFocus: () => void
  onBlur: () => void
  onKey: (e: KeyboardEvent<HTMLInputElement>) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const [bad, setBad] = useState(false)
  return (
    <input
      aria-label={props.label}
      // The cell shows its own pair tip; the global tooltip would repeat it.
      data-no-tip=""
      aria-invalid={bad || undefined}
      data-cell={props.cell}
      inputMode="decimal"
      title={fullPercent(props.value)}
      disabled={props.disabled}
      value={draft ?? fmtCell(props.value)}
      onFocus={(e) => {
        e.currentTarget.select()
        props.onFocus()
      }}
      onChange={(e) => {
        const text = e.target.value
        setDraft(text)
        const r = parseCellInput(text)
        const err = r.ok ? props.onCommit(r.value) : r.error
        setBad(!!err)
        props.onError(err)
      }}
      onBlur={() => {
        // A rejected entry goes back to the stored value; its message stays until the next edit.
        setDraft(null)
        setBad(false)
        props.onBlur()
      }}
      onKeyDown={props.onKey}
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
  const body = (
    <>
      <span className="fsx-det">{name}</span>
      {stain && <span className="fsx-stain">{stain}</span>}
    </>
  )
  return (
    <th scope={scope} title={stain ? `${name} · ${stain}` : name} className="fsx-det-h">
      {scope === 'col' ? <span className="fsx-det-v">{body}</span> : body}
    </th>
  )
}

export function MatrixEditor({
  spec,
  reference,
  referenceName = "the file's matrix",
  filter,
  labels,
  readOnly,
  applied,
  onChange,
}: {
  spec: CompSpec
  /** The matrix to highlight differences against (an edited copy's source). */
  reference: CompSpec | null
  /** What `reference` is, as the toolbar names it ("the file's matrix", "“From controls …”"). */
  referenceName?: string
  filter: ChannelFilter
  /** Marker/fluorophore per detector, shown under the detector name. */
  labels: Record<string, string>
  /** Show the values without allowing edits (the spillover matrix from the file). */
  readOnly?: boolean
  /** The data use this matrix: edits that would make it singular are refused. */
  applied?: boolean
  /** Called with the edited matrix and a key that coalesces edits of one cell into one undo step. */
  onChange: (spec: CompSpec, key: string) => void
}) {
  const [active, setActive] = useAtom(compCellAtom)
  const [focused, setFocused] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [showDiff, setShowDiff] = useState(true)
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const more = useOverflow(scroller)
  const n = spec.detectors.length
  const shown = useMemo(() => visibleDetectors(spec.detectors, filter), [spec.detectors, filter])
  const validation = useMemo(() => validateSpillover(spec), [spec])
  const ident = useMemo(() => isIdentity(spec), [spec])
  const diffs = useMemo(() => (reference ? diffMatrices(spec, reference) : []), [spec, reference])
  const diffSet = useMemo(() => new Set(diffs.map((d) => `${d.row}-${d.col}`)), [diffs])
  // cells are as wide as the longest value shown ("-15.089"), and never narrower than six characters
  const cellCh = useMemo(() => {
    let w = 6
    for (const r of shown)
      for (const c of shown) w = Math.max(w, fmtCell(spec.values[r * n + c] ?? 0).length)
    return w
  }, [shown, spec.values, n])
  const unusual = useMemo(
    () => spec.values.filter((v, k) => k % (n + 1) !== 0 && isUnusual(v)).length,
    [spec.values, n],
  )

  const onKey = (e: KeyboardEvent<HTMLInputElement>, r: number, c: number) => {
    const el = e.currentTarget
    const sideways = e.key === 'ArrowLeft' || e.key === 'ArrowRight'
    // Left/Right move the caret inside a value being typed; at its ends (or all selected) they move cells.
    if (sideways) {
      const all = el.selectionStart === 0 && el.selectionEnd === el.value.length
      const atEdge =
        e.key === 'ArrowLeft'
          ? el.selectionStart === 0 && el.selectionEnd === 0
          : el.selectionStart === el.value.length
      if (!all && !atEdge) return
    }
    // Enter takes the value and stays on the cell, so the pair preview shows its effect.
    if (e.key === 'Enter') {
      e.preventDefault()
      return el.select()
    }
    // Escape leaves the matrix, so the next key is a shortcut again and not a new value
    if (e.key === 'Escape') {
      e.preventDefault()
      return el.blur()
    }
    const next = moveCell(shown, r, c, e.key)
    if (!next) return
    e.preventDefault()
    el.closest('table')
      ?.querySelector<HTMLInputElement>(`[data-cell="${next.row}-${next.col}"]`)
      ?.focus()
  }

  const commit = (r: number, c: number, v: number): string | null => {
    const next = setCell(spec, r, c, v)
    if (applied && validateSpillover(next).ok === false)
      return `${fmtPercent(v)} % would make the matrix singular. It is applied to the data, so the change was not kept; switch the override off to try it.`
    onChange(next, `cell:${r}:${c}`)
    return null
  }

  return (
    <div className="fsx-matrix-wrap">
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
        {ident && (
          <span
            className="fsx-chip"
            data-testid="identity-note"
            title="Every value off the diagonal is 0, so applying this matrix leaves the data as they are"
          >
            identity: compensation changes nothing
          </span>
        )}
        {unusual > 0 && (
          <span
            className="fsx-chip fsx-chip-warn"
            title="Spillover below -0.1 % or above 100 %: a matrix computed from controls can come out slightly negative from noise in a control; in a typed value it is usually a typo. Worth a check either way."
          >
            {unusual} unusual value{unusual === 1 ? '' : 's'}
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
              highlight changes vs {referenceName}
            </label>
            <span className="fsx-chip">{diffs.length} changed</span>
            {diffs.length > 0 && (
              <button
                type="button"
                className="fsx-btn"
                onClick={() => onChange(reference, 'reset')}
              >
                Reset to {referenceName}
              </button>
            )}
          </>
        )}
        <span className="fsx-muted">
          values in % · rows = fluorochrome, columns = detector · |value| &lt; 0.1 % faded
        </span>
      </div>
      {message && (
        <p className="fsx-error fsx-comp-note" role="alert" data-testid="cell-error">
          {message}
        </p>
      )}
      <span className="fsx-muted fsx-matrix-size" data-testid="matrix-size">
        {shown.length} × {shown.length}
        {more.right && ' · more columns to the right, scroll →'}
        {more.down && ' · more rows below, scroll ↓'}
      </span>
      <div className="fsx-matrix-box" data-more-right={more.right} data-more-down={more.down}>
        <div className="fsx-scroll fsx-matrix-scroll" ref={setScroller}>
          <table
            className="fsx-matrix"
            aria-label="Spillover matrix"
            data-readonly={!!readOnly}
            style={{ '--fsx-cell-ch': cellCh } as CSSProperties}
          >
            <thead>
              <tr>
                <th className="fsx-matrix-corner" aria-label="Fluorochrome \ detector">
                  <span className="fs-sr">Fluorochrome \ detector</span>
                </th>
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
                      const key = `${r}-${c}`
                      return (
                        <td
                          key={colName}
                          style={{ background: heatBackground(value, diag) }}
                          data-heat={!diag && value !== 0 && !isNoise(value)}
                          data-noise={!diag && isNoise(value)}
                          data-diff={showDiff && diffSet.has(key)}
                          data-active={active?.row === r && active?.col === c}
                          data-unusual={!diag && isUnusual(value)}
                          data-tip={
                            !diag && isUnusual(value) ? 'Unusual value: outside 0–100 %' : undefined
                          }
                          onClick={() => setActive({ row: r, col: c })}
                          onKeyDown={(e) => {
                            if (e.target === e.currentTarget && e.key === 'Enter')
                              setActive({ row: r, col: c })
                          }}
                        >
                          {focused === key && (
                            <span className="fsx-cell-tip" aria-hidden="true">
                              {rowName} → {colName}
                              {!diag && isUnusual(value) && ' · unusual: outside 0–100 %'}
                            </span>
                          )}
                          <Cell
                            value={value}
                            disabled={diag || !!readOnly}
                            label={`${rowName} into ${colName}, percent`}
                            cell={key}
                            onFocus={() => {
                              setActive({ row: r, col: c })
                              setFocused(key)
                            }}
                            onBlur={() => setFocused((f) => (f === key ? null : f))}
                            onKey={(e) => onKey(e, r, c)}
                            onError={(e) =>
                              setMessage(e ? `${rowName} into ${colName}: ${e}` : null)
                            }
                            onCommit={(v) => commit(r, c, v)}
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
    </div>
  )
}
