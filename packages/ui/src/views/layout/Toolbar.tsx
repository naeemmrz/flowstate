import {
  type LayoutDoc,
  type LayoutSheet,
  type PageSizeName,
  pageDims,
  scopeGroups,
  scopeSamples,
  useWorkspace,
} from '@flowstate/state'
import { useAtom } from 'jotai'
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalSpaceAround,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalSpaceAround,
  BringToFront,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Columns3,
  CopyPlus,
  Download,
  Files,
  Grid3x3,
  LayoutGrid,
  Network,
  Rows3,
  SendToBack,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { type ComponentType, useEffect, useState, useSyncExternalStore } from 'react'
import { formatShortcut } from '../../commands/registry'
import { useMenu } from '../../design-system/components'
import { layoutListName, PNG_DPIS, type RenderEnv } from '../../export'
import {
  applyPageToAllSamples,
  arrangeItems,
  cancelExport,
  duplicateItems,
  type ExportKind,
  hasCopiedItems,
  lineUpPlots,
  moveItemsTo,
  pasteItems,
  runExport,
  subscribeClip,
  zOrder,
} from './actions'
import {
  exportStateAtom,
  layoutSelectionAtom,
  PNG_AREA_KEY,
  PNG_DPI_KEY,
  pngAreaAtom,
  pngDpiAtom,
  store,
  strategyOpenAtom,
  zoomAtom,
} from './atoms'
import { copyItemsWithImage } from './copyImage'
import { GridDialog } from './GridDialog'
import { type AlignMode, align, distribute } from './geometry'
import { samplesWithoutPage } from './items'

const ALIGN: { mode: AlignMode; label: string; Icon: ComponentType<{ size?: number }> }[] = [
  { mode: 'left', label: 'Align left', Icon: AlignStartVertical },
  { mode: 'center', label: 'Align centres horizontally', Icon: AlignCenterVertical },
  { mode: 'right', label: 'Align right', Icon: AlignEndVertical },
  { mode: 'top', label: 'Align top', Icon: AlignStartHorizontal },
  { mode: 'middle', label: 'Align middles vertically', Icon: AlignCenterHorizontal },
  { mode: 'bottom', label: 'Align bottom', Icon: AlignEndHorizontal },
]

const EXPORTS: { kind: ExportKind; label: string; id: string }[] = [
  { kind: 'pdf', label: 'All pages as PDF (this sample)', id: 'export-pdf' },
  { kind: 'svg', label: 'This page as SVG', id: 'export-svg' },
  { kind: 'png', label: 'This page as PNG', id: 'export-png' },
  { kind: 'copy', label: 'Copy page as PNG', id: 'export-copy' },
  { kind: 'pdf-all', label: 'All pages, all samples as one PDF', id: 'export-pdf-all' },
  { kind: 'png-all', label: 'All pages, all samples as PNG zip', id: 'export-png-all' },
  { kind: 'pdf-each', label: 'One PDF per sample, with header (zip)', id: 'export-pdf-each' },
]

const SIZES: { v: PageSizeName; label: string }[] = [
  { v: 'a4', label: 'A4' },
  { v: 'letter', label: 'Letter' },
  { v: '16:9', label: '16:9 slide' },
  { v: 'custom', label: 'Custom' },
]

export function LayoutToolbar({
  layout,
  full,
  env,
  iter,
  repeat,
  pinned,
  setIter,
  sampleIds,
  onFit,
}: {
  layout: LayoutSheet
  full: LayoutDoc
  env: RenderEnv | null
  /** The sample this page is drawn for. */
  iter: string
  /** The sample pages that repeat for every sample are drawn for. */
  repeat: string
  /** Whether this page is pinned to its sample. */
  pinned: boolean
  setIter: (id: string) => void
  sampleIds: string[]
  onFit: () => void
}) {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const [selection, setSelection] = useAtom(layoutSelectionAtom)
  const [strategy, setStrategy] = useAtom(strategyOpenAtom)
  const canPaste = useSyncExternalStore(subscribeClip, hasCopiedItems)
  const [zoom, setZoom] = useAtom(zoomAtom)
  const [exp, setExp] = useAtom(exportStateAtom)
  // a plain "finished" line goes by itself; errors and pages not drawn in full stay to be read
  const quietDone = !exp.busy && !exp.error && !!exp.label && !exp.problems?.length
  useEffect(() => {
    if (!quietDone) return
    const t = setTimeout(
      () =>
        setExp((e) =>
          !e.busy && !e.error && !e.problems?.length
            ? { busy: false, label: '', done: 0, total: 0, error: null }
            : e,
        ),
      10_000,
    )
    return () => clearTimeout(t)
  }, [quietDone, setExp])
  const menu = useMenu()
  const [gridOpen, setGridOpen] = useState(false)
  const [dpi, setDpi] = useAtom(pngDpiAtom)
  const [area, setArea] = useAtom(pngAreaAtom)
  const idx = sampleIds.indexOf(iter)
  const dims = pageDims(layout.page)
  const sel = layout.items.filter((i) => selection.includes(i.id))
  const asItems = sel.map((i) => ({ id: i.id, box: { x: i.x, y: i.y, w: i.w, h: i.h } }))

  const setPage = (patch: Partial<LayoutSheet['page']>) => {
    const page = { ...layout.page, ...patch }
    const d = pageDims(page)
    dispatch({
      type: 'updateLayout',
      id: layout.id,
      patch: { page: { ...page, width: d.width, height: d.height } },
    })
  }
  const pageId = layout.pageId ?? ''
  const todo = samplesWithoutPage(full, pageId, sampleIds, repeat, doc.samples)
  // A layout of one group with a single sample still offers the other groups' samples.
  const everyId = scopeSamples(doc, full.groupId, 'all')
  const widen = sampleIds.length < 2 && full.scope !== 'all' && everyId.length > 1
  const groupsCovered = scopeGroups(doc, full.groupId, full.scope)
    .map((g) => doc.groups[g]?.name ?? g)
    .join(', ')
  const applyAll = () => {
    if (!widen) return applyPageToAllSamples(full, pageId, sampleIds, repeat)
    dispatch({ type: 'updateLayout', id: full.id, patch: { scope: 'all' } })
    const fresh = useWorkspace.getState().doc.layouts[full.id]
    if (fresh) applyPageToAllSamples(fresh, pageId, everyId, repeat)
  }
  const go = (d: number) => {
    const n = sampleIds.length
    if (n > 0) setIter(sampleIds[(idx + d + n) % n] as string)
  }

  // Two deliberate rows: what the page shows (sample, page, export) above the editing tools, so
  // narrow windows never wrap Export onto a row of its own.
  return (
    <div className="fs-lay-toolbar" role="toolbar" aria-label="Layout toolbar">
      <div className="fs-lay-trow">
        <fieldset className="fs-lay-group" aria-label="Sample iteration">
          <button
            type="button"
            className="fs-lay-iconbtn"
            onClick={() => go(-1)}
            aria-label="Previous sample"
            disabled={sampleIds.length < 2}
          >
            <ChevronLeft size={15} />
          </button>
          <select
            className="fs-lay-sampsel"
            aria-label="Sample"
            title={
              pinned
                ? 'Sample shown on this page; another sample opens its own page (made from this one if it has none)'
                : 'Sample this page is drawn for (the page repeats for every sample)'
            }
            value={iter}
            onChange={(e) => setIter(e.target.value)}
            data-testid="layout-sample"
          >
            {sampleIds.map((id) => (
              <option key={id} value={id} title={doc.samples[id]?.name ?? id}>
                {/* short enough for the closed box, which cuts the end: the end tells samples apart */}
                {layoutListName(doc, layout, id, 26)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="fs-lay-iconbtn"
            onClick={() => go(1)}
            aria-label="Next sample"
            disabled={sampleIds.length < 2}
          >
            <ChevronRight size={15} />
          </button>
          <span className="fs-lay-muted fs-num">
            {idx + 1}/{sampleIds.length}
          </span>
          {(sampleIds.length > 1 || widen) && (
            <button
              type="button"
              className="fs-lay-btn"
              data-testid="layout-apply-all"
              aria-label="Apply to all samples"
              title={
                widen
                  ? `Generate this page for every sample of every group (${everyId.length}); the layout then covers all groups`
                  : todo.length > 0
                    ? `Generate this page for every sample of ${groupsCovered} (${sampleIds.length})`
                    : `Every sample of ${groupsCovered} already has its own page`
              }
              disabled={!widen && todo.length === 0}
              onClick={applyAll}
            >
              <Files size={13} /> <span className="fs-lay-tlabel">Apply to all samples</span>
            </button>
          )}
        </fieldset>

        <fieldset className="fs-lay-group" aria-label="Page">
          <select
            aria-label="Page size"
            title="Page size"
            value={layout.page.size}
            onChange={(e) => setPage({ size: e.target.value as PageSizeName })}
          >
            {SIZES.map((s) => (
              <option key={s.v} value={s.v}>
                {s.label}
              </option>
            ))}
          </select>
          <select
            aria-label="Orientation"
            title="Page orientation"
            value={layout.page.orientation}
            onChange={(e) => setPage({ orientation: e.target.value as 'landscape' | 'portrait' })}
            disabled={layout.page.size === 'custom'}
          >
            <option value="landscape">Landscape</option>
            <option value="portrait">Portrait</option>
          </select>
          <span className="fs-lay-muted fs-num fs-lay-tlabel">
            {Math.round(dims.width)}×{Math.round(dims.height)} pt
          </span>
        </fieldset>

        <fieldset className="fs-lay-group" aria-label="Edit">
          <button
            type="button"
            className="fs-lay-iconbtn"
            title={`Copy (${formatShortcut('mod+c')})${sel.length === 0 ? ': select an item first' : ''}`}
            aria-label="Copy"
            data-testid="layout-copy"
            aria-disabled={sel.length === 0}
            onClick={() => sel.length > 0 && copyItemsWithImage(layout, selection, env, iter)}
          >
            <ClipboardCopy size={15} />
          </button>
          <button
            type="button"
            className="fs-lay-iconbtn"
            title={`Paste (${formatShortcut('mod+v')})${canPaste ? '' : ': copy items first'}`}
            aria-label="Paste"
            data-testid="layout-paste"
            aria-disabled={!canPaste}
            onClick={() => canPaste && setSelection(pasteItems(layout))}
          >
            <ClipboardPaste size={15} />
          </button>
          <button
            type="button"
            className="fs-lay-iconbtn"
            title={`Duplicate (${formatShortcut('mod+d')})${sel.length === 0 ? ': select an item first' : ''}`}
            aria-label="Duplicate"
            data-testid="layout-duplicate"
            aria-disabled={sel.length === 0}
            onClick={() => sel.length > 0 && setSelection(duplicateItems(layout, selection))}
          >
            <CopyPlus size={15} />
          </button>
        </fieldset>

        <div className="fs-lay-group fs-lay-export">
          <button
            type="button"
            className="fs-lay-btn fs-lay-primary"
            data-testid="layout-export"
            title="Export the page or all samples as PDF, SVG or PNG"
            {...menu.buttonProps}
            disabled={!env}
            onClick={() => menu.setOpen((m) => !m)}
          >
            <Download size={14} /> Export <ChevronDown size={13} />
          </button>
          {menu.open && (
            <div className="fs-lay-menu" {...menu.menuProps}>
              {EXPORTS.map((e) => (
                <button
                  key={e.kind}
                  type="button"
                  role="menuitem"
                  data-testid={e.id}
                  onClick={() => {
                    menu.close()
                    if (env) void runExport(e.kind, env, layout, full, iter, sampleIds, setExp)
                  }}
                >
                  {e.label}
                </button>
              ))}
              <label className="fs-lay-menu-opt">
                Resolution
                <select
                  value={dpi}
                  aria-label="Export resolution"
                  title="PNG size, and the density layers inside PDF and SVG (at least 300 dpi)"
                  onChange={(e) => {
                    const v = Number(e.target.value)
                    setDpi(v)
                    store(PNG_DPI_KEY, v)
                  }}
                >
                  {PNG_DPIS.map((d) => (
                    <option key={d} value={d}>
                      {d} dpi
                    </option>
                  ))}
                </select>
              </label>
              <label className="fs-lay-menu-opt">
                PNG covers
                <select
                  value={area}
                  aria-label="PNG area"
                  title="Crop PNGs to the content plus a margin, or keep the whole page"
                  onChange={(e) => {
                    const v = e.target.value === 'page' ? 'page' : 'content'
                    setArea(v)
                    store(PNG_AREA_KEY, v)
                  }}
                >
                  <option value="content">Content only</option>
                  <option value="page">Whole page</option>
                </select>
              </label>
            </div>
          )}
        </div>
      </div>

      <div className="fs-lay-trow">
        <fieldset className="fs-lay-group" aria-label="Arrange">
          <button
            type="button"
            className="fs-lay-btn"
            data-testid="layout-arrange"
            aria-label="Tidy into a grid"
            title="Tidy the plots into an even grid below the headings; tables stay clear of them"
            disabled={!layout.items.some((i) => i.kind === 'plot' || i.kind === 'overlay')}
            onClick={() => arrangeItems(layout)}
          >
            <LayoutGrid size={13} /> <span className="fs-lay-tlabel">Tidy</span>
          </button>
          {(['row', 'column'] as const).map((dir) => (
            <button
              key={dir}
              type="button"
              className="fs-lay-btn"
              data-testid={`layout-line-up-${dir}`}
              aria-label={dir === 'row' ? 'One row' : 'One column'}
              title={`Line the selected plots up in ${dir === 'row' ? 'one row' : 'one column'}, as large as fits below the headings (no selection: every plot on the page)`}
              disabled={!layout.items.some((i) => i.kind === 'plot' || i.kind === 'overlay')}
              onClick={() => lineUpPlots(layout, selection, dir)}
            >
              {dir === 'row' ? <Columns3 size={13} /> : <Rows3 size={13} />}{' '}
              <span className="fs-lay-tlabel">{dir === 'row' ? 'One row' : 'One column'}</span>
            </button>
          ))}
          <button
            type="button"
            className="fs-lay-btn"
            data-testid="layout-line-up-custom"
            aria-haspopup="dialog"
            title="Arrange the selected plots (or every plot on the page) in a grid of the rows and columns you choose"
            disabled={!layout.items.some((i) => i.kind === 'plot' || i.kind === 'overlay')}
            onClick={() => setGridOpen(true)}
          >
            <Grid3x3 size={13} /> <span className="fs-lay-tlabel">Custom</span>
          </button>
          {gridOpen && (
            <GridDialog layout={layout} selection={selection} onClose={() => setGridOpen(false)} />
          )}
          {ALIGN.map(({ mode, label, Icon }) => (
            <button
              key={mode}
              type="button"
              className="fs-lay-iconbtn"
              title={sel.length < 2 ? `${label} (select 2 or more items)` : label}
              aria-label={label}
              aria-disabled={sel.length < 2}
              onClick={() => sel.length >= 2 && moveItemsTo(layout, align(asItems, mode))}
            >
              <Icon size={15} />
            </button>
          ))}
          <button
            type="button"
            className="fs-lay-iconbtn"
            title={
              sel.length < 3
                ? 'Distribute horizontally (select 3 or more items)'
                : 'Distribute horizontally'
            }
            aria-label="Distribute horizontally"
            aria-disabled={sel.length < 3}
            onClick={() => sel.length >= 3 && moveItemsTo(layout, distribute(asItems, 'h'))}
          >
            <AlignHorizontalSpaceAround size={15} />
          </button>
          <button
            type="button"
            className="fs-lay-iconbtn"
            title={
              sel.length < 3
                ? 'Distribute vertically (select 3 or more items)'
                : 'Distribute vertically'
            }
            aria-label="Distribute vertically"
            aria-disabled={sel.length < 3}
            onClick={() => sel.length >= 3 && moveItemsTo(layout, distribute(asItems, 'v'))}
          >
            <AlignVerticalSpaceAround size={15} />
          </button>
          <button
            type="button"
            className="fs-lay-iconbtn"
            title={sel.length === 0 ? 'Bring to front (select an item first)' : 'Bring to front'}
            aria-label="Bring to front"
            aria-disabled={sel.length === 0}
            onClick={() => sel.length > 0 && zOrder(layout, selection, 'front')}
          >
            <BringToFront size={15} />
          </button>
          <button
            type="button"
            className="fs-lay-iconbtn"
            title={sel.length === 0 ? 'Bring forward (select an item first)' : 'Bring forward'}
            aria-label="Bring forward"
            aria-disabled={sel.length === 0}
            onClick={() => sel.length > 0 && zOrder(layout, selection, 'forward')}
          >
            <ChevronRight size={15} style={{ transform: 'rotate(-90deg)' }} />
          </button>
          <button
            type="button"
            className="fs-lay-iconbtn"
            title={sel.length === 0 ? 'Send backward (select an item first)' : 'Send backward'}
            aria-label="Send backward"
            aria-disabled={sel.length === 0}
            onClick={() => sel.length > 0 && zOrder(layout, selection, 'backward')}
          >
            <ChevronRight size={15} style={{ transform: 'rotate(90deg)' }} />
          </button>
          <button
            type="button"
            className="fs-lay-iconbtn"
            title={sel.length === 0 ? 'Send to back (select an item first)' : 'Send to back'}
            aria-label="Send to back"
            aria-disabled={sel.length === 0}
            onClick={() => sel.length > 0 && zOrder(layout, selection, 'back')}
          >
            <SendToBack size={15} />
          </button>
        </fieldset>

        <fieldset className="fs-lay-group" aria-label="Zoom">
          <button
            type="button"
            className="fs-lay-iconbtn"
            title="Zoom out (Ctrl -)"
            aria-label="Zoom out"
            onClick={() => setZoom((z) => Math.max(0.2, +(z - 0.1).toFixed(2)))}
          >
            <ZoomOut size={15} />
          </button>
          <button
            type="button"
            className="fs-lay-btn fs-num"
            title="Reset to 100%"
            aria-label="Reset zoom"
            onClick={() => setZoom(1)}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            className="fs-lay-btn"
            title="Fit page to width (Ctrl 0)"
            aria-label="Fit page to width"
            onClick={onFit}
          >
            Fit
          </button>
          <button
            type="button"
            className="fs-lay-iconbtn"
            title="Zoom in (Ctrl +)"
            aria-label="Zoom in"
            onClick={() => setZoom((z) => Math.min(4, +(z + 0.1).toFixed(2)))}
          >
            <ZoomIn size={15} />
          </button>
        </fieldset>

        <button
          type="button"
          className="fs-lay-btn"
          data-testid="layout-strategy"
          aria-label="Gating strategy"
          data-strategy-trigger
          title="Add a page plotting every gate on its parent population, in hierarchy order"
          aria-haspopup="dialog"
          aria-expanded={strategy}
          onClick={() => setStrategy((o) => !o)}
        >
          <Network size={13} /> <span className="fs-lay-tlabel">Gating strategy page</span>
        </button>
      </div>

      {(exp.busy || exp.error || exp.label) && (
        <div
          className="fs-lay-progress"
          role="status"
          aria-live="polite"
          data-testid="layout-export-status"
        >
          {exp.busy ? (
            <>
              <span>{exp.label}</span>
              <progress value={exp.done} max={Math.max(1, exp.total)} />
              <button type="button" className="fs-lay-btn" onClick={cancelExport}>
                Cancel
              </button>
            </>
          ) : exp.error ? (
            <span className="fs-lay-error">{exp.error}</span>
          ) : (
            <span>{exp.label}</span>
          )}
          {!exp.busy && exp.problems && exp.problems.length > 0 && (
            <details className="fs-lay-problems" data-testid="layout-export-problems">
              <summary className="fs-lay-error">
                {exp.problemsHeading ??
                  `${exp.problems.length} page${exp.problems.length === 1 ? '' : 's'} not drawn in full`}
              </summary>
              <ul>
                {exp.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </details>
          )}
          {!exp.busy && (
            <button
              type="button"
              className="fs-lay-iconbtn"
              title="Dismiss"
              aria-label="Dismiss"
              onClick={() => setExp({ busy: false, label: '', done: 0, total: 0, error: null })}
            >
              ×
            </button>
          )}
        </div>
      )}
    </div>
  )
}
