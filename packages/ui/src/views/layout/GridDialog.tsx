import type { LayoutSheet } from '@flowstate/state'
import { type CSSProperties, useState } from 'react'
import { Modal } from '../../design-system/components'
import { gridUpPlots, plotsToArrange } from './actions'

const MAX = 20
/** Tallest the preview gets (px); its cells shrink to fit, so the text below it stays in view. */
const PREVIEW_H = 120

/** The preview grid sized so every cell fits in `PREVIEW_H` at about the 1.2 aspect of a plot. */
export function previewStyle(rows: number, cols: number): CSSProperties {
  const gap = 3
  const cellH = Math.min(28, (PREVIEW_H - (rows - 1) * gap) / rows)
  const height = rows * cellH + (rows - 1) * gap
  const width = cols * cellH * 1.2 + (cols - 1) * gap
  return {
    gridTemplateColumns: `repeat(${cols}, 1fr)`,
    gridTemplateRows: `repeat(${rows}, 1fr)`,
    height: `${Math.round(height)}px`,
    width: `min(100%, ${Math.round(width)}px)`,
  }
}

/**
 * "Custom" next to One row / One column: arrange the plots (the selected ones, or every plot on the
 * page) in a grid of the rows and columns typed here, filled row by row.
 */
export function GridDialog({
  layout,
  selection,
  onClose,
}: {
  layout: LayoutSheet
  selection: readonly string[]
  onClose: () => void
}) {
  const n = plotsToArrange(layout, selection).length
  const near = Math.max(1, Math.ceil(Math.sqrt(n)))
  const [rows, setRows] = useState(String(Math.max(1, Math.ceil(n / near))))
  const [cols, setCols] = useState(String(near))
  const r = Number(rows)
  const c = Number(cols)
  const valid = (v: number) => Number.isInteger(v) && v >= 1 && v <= MAX
  const fits = valid(r) && valid(c) && r * c >= n
  const problem = !valid(r)
    ? `Rows: a whole number from 1 to ${MAX}.`
    : !valid(c)
      ? `Columns: a whole number from 1 to ${MAX}.`
      : r * c < n
        ? `${r} x ${c} holds ${r * c}, but there ${n === 1 ? 'is 1 plot' : `are ${n} plots`}. Add rows or columns.`
        : ''
  const apply = () => {
    if (!fits) return
    gridUpPlots(layout, selection, r, c)
    onClose()
  }
  return (
    <Modal title="Arrange plots in a grid" onClose={onClose} testId="layout-grid-dialog">
      <form
        className="fs-newgate"
        onSubmit={(e) => {
          e.preventDefault()
          apply()
        }}
      >
        <p>
          {n} {n === 1 ? 'plot' : 'plots'} {selection.length > 0 && n > 0 ? '' : 'on the page '}
          will be arranged in reading order, all the same size and as large as fits below the
          headings.
        </p>
        <div className="fs-lay-gridfields">
          <label className="fs-g-field">
            <span>Rows</span>
            <input
              // biome-ignore lint/a11y/noAutofocus: the dialog opens to be typed into
              autoFocus
              type="number"
              min={1}
              max={MAX}
              step={1}
              value={rows}
              data-testid="layout-grid-rows"
              onChange={(e) => setRows(e.target.value)}
            />
          </label>
          <label className="fs-g-field">
            <span>Columns</span>
            <input
              type="number"
              min={1}
              max={MAX}
              step={1}
              value={cols}
              data-testid="layout-grid-cols"
              onChange={(e) => setCols(e.target.value)}
            />
          </label>
        </div>
        {valid(r) && valid(c) && (
          <div
            className="fs-lay-gridpreview"
            aria-hidden="true"
            data-testid="layout-grid-preview"
            style={previewStyle(r, c)}
          >
            {Array.from({ length: r * c }, (_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a fixed-length preview of cells
              <span key={i} className={i < n ? 'is-used' : ''} />
            ))}
          </div>
        )}
        {problem && (
          <p className="fs-chmap-warn" role="status" data-testid="layout-grid-problem">
            {problem}
          </p>
        )}
        <div className="fs-modal-actions">
          <button type="button" className="fsx-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="fsx-btn fsx-btn-primary"
            data-testid="layout-grid-apply"
            disabled={!fits}
          >
            Arrange
          </button>
        </div>
      </form>
    </Modal>
  )
}
