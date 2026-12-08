import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  Crosshair,
  FileDown,
  Hand,
  Link2Off,
  Magnet,
  Maximize2,
  Minus,
  MousePointer2,
  Pentagon,
  Plus,
  Ruler,
  Square,
  Users,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { type ComponentType, useEffect, useRef, useState } from 'react'
import { formatShortcut } from '../../commands/registry'
import { useMenu } from '../../design-system/components'
import type { GateTool } from './atoms'
import { parseNumber } from './lib'
import { SignedName } from './SignedName'
import type { PlotKindLite } from './usePlotData'

const TOOLS: {
  tool: GateTool
  label: string
  key: string
  Icon: ComponentType<{ size?: number }>
}[] = [
  { tool: 'select', label: 'Select and edit', key: 'v', Icon: MousePointer2 },
  {
    tool: 'pan',
    label: 'Pan: drag to move the view, scroll to zoom (gates stay put)',
    key: 'h',
    Icon: Hand,
  },
  { tool: 'rect', label: 'Rectangle gate', key: 'r', Icon: Square },
  { tool: 'polygon', label: 'Polygon gate', key: 'p', Icon: Pentagon },
  { tool: 'ellipse', label: 'Ellipse gate', key: 'e', Icon: Circle },
  { tool: 'quadrant', label: 'Quadrant gate', key: 'q', Icon: Crosshair },
  { tool: 'range', label: 'Range gate', key: 'g', Icon: Ruler },
  {
    tool: 'magnetic',
    label: 'Magnetic gate: click a population to wrap it',
    key: 'm',
    Icon: Magnet,
  },
]

const KINDS: { kind: PlotKindLite; label: string }[] = [
  { kind: 'density', label: 'Density' },
  { kind: 'contour', label: 'Contour' },
  { kind: 'dot', label: 'Dot' },
  { kind: 'histogram', label: 'Histogram' },
]

interface Props {
  tool: GateTool
  onTool: (t: GateTool) => void
  kind: PlotKindLite
  onKind: (k: PlotKindLite) => void
  editForSample: boolean
  onEditForSample: (v: boolean) => void
  canApplyToGroups: boolean
  onApplyToGroups: () => void
  onFit: () => void
  /** Zoom the plot axes in or out around the centre; reset returns to the default ranges. */
  onZoom: (dir: 'in' | 'out' | 'reset') => void
  onPrev: () => void
  onNext: () => void
  sampleName: string
  sampleIndex: number
  sampleCount: number
  disabled: boolean
  /** Grow / shrink the selected gate (disabled when nothing resizable is selected). */
  canResize: boolean
  onGrow: () => void
  onShrink: () => void
  /** Events actually drawn and the population size they were drawn from. */
  shown: number | null
  populationTotal: number | null
  /** One large plot, or the 2×2 grid. */
  /** Only one plottable parameter: histogram and range gates only. */
  oneDim?: boolean
  layout: 'single' | 'grid'
  onLayout: (v: 'single' | 'grid') => void
  /** Backgating (events of a nested population shown on its parents' plots): name when on. */
  backgateName: string | null
  /** Whether it can be switched on now (a population is selected). */
  canBackgate: boolean
  onBackgate: () => void
  /** "Export gates as Gating-ML…" (absent: no menu item). */
  onExportGatingMl?: () => void
}

export function Toolbar(p: Props) {
  return (
    <div className="fs-g-toolbar" role="toolbar" aria-label="Gating tools">
      <fieldset className="fs-g-seg" aria-label="Gate tools">
        {TOOLS.filter(
          (t) => !p.oneDim || t.tool === 'select' || t.tool === 'pan' || t.tool === 'range',
        ).map(({ tool, label, key, Icon }) => (
          <button
            type="button"
            key={tool}
            className="fs-g-toolbtn"
            aria-pressed={p.tool === tool}
            aria-label={label}
            title={`${label} (${formatShortcut(key)})`}
            data-testid={`tool-${tool}`}
            disabled={p.disabled}
            onClick={() => p.onTool(tool)}
          >
            <Icon size={15} />
          </button>
        ))}
      </fieldset>
      <fieldset className="fs-g-seg" aria-label="Plot type">
        {KINDS.filter((k) => !p.oneDim || k.kind === 'histogram').map(({ kind, label }) => (
          <button
            type="button"
            key={kind}
            className="fs-g-textbtn"
            aria-pressed={p.kind === kind}
            disabled={p.disabled}
            onClick={() => p.onKind(kind)}
          >
            {label}
          </button>
        ))}
      </fieldset>
      <fieldset className="fs-g-seg" aria-label="Zoom">
        <button
          type="button"
          className="fs-g-toolbtn"
          title={`Zoom out (${formatShortcut('mod+-')}, or ${formatShortcut('mod')}+scroll on the plot)`}
          aria-label="Zoom out"
          data-testid="zoom-out"
          disabled={p.disabled}
          onClick={() => p.onZoom('out')}
        >
          <ZoomOut size={15} />
        </button>
        <button
          type="button"
          className="fs-g-toolbtn"
          title={`Reset zoom (${formatShortcut('mod+0')})`}
          aria-label="Reset zoom"
          data-testid="zoom-reset"
          disabled={p.disabled}
          onClick={() => p.onZoom('reset')}
        >
          Reset
        </button>
        <button
          type="button"
          className="fs-g-toolbtn"
          title={`Zoom in (${formatShortcut('mod+=')}, or ${formatShortcut('mod')}+scroll on the plot)`}
          aria-label="Zoom in"
          data-testid="zoom-in"
          disabled={p.disabled}
          onClick={() => p.onZoom('in')}
        >
          <ZoomIn size={15} />
        </button>
        <button
          type="button"
          className="fs-g-textbtn"
          title="Fit axes to data (F)"
          disabled={p.disabled}
          onClick={p.onFit}
        >
          <Maximize2 size={13} /> Fit
        </button>
      </fieldset>
      <fieldset className="fs-g-seg" aria-label="Backgating">
        <button
          type="button"
          className="fs-g-textbtn"
          aria-pressed={p.backgateName !== null}
          disabled={p.disabled || (p.backgateName === null && !p.canBackgate)}
          title={
            p.backgateName !== null
              ? `Backgating ${p.backgateName}: its events are drawn on the plots of the populations above it. Click to stop (B)`
              : 'Backgating (B): select a population, then click to draw its events on the plots of the populations above it (its parents, up to all events)'
          }
          data-testid="backgate-toggle"
          onClick={p.onBackgate}
        >
          <Crosshair size={13} /> Backgate
          {p.backgateName !== null && (
            <span className="fs-g-bgname">
              : <SignedName name={p.backgateName} />
            </span>
          )}
        </button>
      </fieldset>
      <fieldset className="fs-g-seg" aria-label="Plot layout">
        <button
          type="button"
          className="fs-g-textbtn"
          aria-pressed={p.layout === 'single'}
          title="One large plot of the selected population"
          data-testid="layout-single"
          onClick={() => p.onLayout('single')}
        >
          1 plot
        </button>
        <button
          type="button"
          className="fs-g-textbtn"
          aria-pressed={p.layout === 'grid'}
          title="2×2 grid: the selected population and the populations gated from it"
          data-testid="layout-grid"
          onClick={() => p.onLayout('grid')}
        >
          2×2
        </button>
      </fieldset>
      <fieldset className="fs-g-seg" aria-label="Sample">
        <button
          type="button"
          className="fs-g-toolbtn"
          aria-label="Previous sample"
          title={`Previous sample (${formatShortcut('mod+[')})`}
          disabled={p.disabled || p.sampleIndex <= 0}
          onClick={p.onPrev}
        >
          <ChevronLeft size={15} />
        </button>
        <span className="fs-g-samplename" title={p.sampleName}>
          {p.sampleName}{' '}
          <span className="fs-g-dim fs-num">
            {p.sampleIndex + 1}/{p.sampleCount}
          </span>
        </span>
        <button
          type="button"
          className="fs-g-toolbtn"
          aria-label="Next sample"
          title={`Next sample (${formatShortcut('mod+]')})`}
          disabled={p.disabled || p.sampleIndex >= p.sampleCount - 1}
          onClick={p.onNext}
        >
          <ChevronRight size={15} />
        </button>
      </fieldset>
      <span className="fs-g-spacer" />
      <span
        className="fs-g-dim fs-num fs-g-shown"
        title="Events drawn in this plot of the population's events. Set the most per plot in the inspector; densities and statistics always use every event."
      >
        {p.shown === null || p.populationTotal === null
          ? ''
          : `${p.shown.toLocaleString()} of ${p.populationTotal.toLocaleString()} events`}
      </span>
      <MoreMenu {...p} />
    </div>
  )
}

/** Less-used controls, behind one menu so the toolbar fits two rows. */
function MoreMenu(p: Props) {
  const menu = useMenu()
  return (
    <div className="fs-g-more">
      <button
        type="button"
        className="fs-g-textbtn fs-g-morebtn"
        {...menu.buttonProps}
        data-testid="gating-more"
        title="More gate options"
        disabled={p.disabled}
        onClick={() => menu.setOpen((o) => !o)}
      >
        More <ChevronDown size={13} />
      </button>
      {menu.open && (
        // biome-ignore lint/a11y/useAriaPropsSupportedByRole: menuProps sets role="menu"
        <div className="fs-g-menu" {...menu.menuProps} aria-label="More gate options">
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={p.editForSample}
            title="Edit gates for this sample only (creates a tailored copy)"
            onClick={() => {
              menu.close()
              p.onEditForSample(!p.editForSample)
            }}
          >
            <Link2Off size={13} /> Edit gates for this sample only
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!p.canApplyToGroups}
            title="Copy the selected gates to every other group (replaces the same gate where it exists)"
            onClick={() => {
              menu.close()
              p.onApplyToGroups()
            }}
          >
            <Users size={13} /> Apply selected gates to all groups
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!p.canResize}
            onClick={() => {
              menu.close()
              p.onShrink()
            }}
          >
            <Minus size={13} /> Shrink selected gate
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!p.canResize}
            onClick={() => {
              menu.close()
              p.onGrow()
            }}
          >
            <Plus size={13} /> Grow selected gate
          </button>
          {p.onExportGatingMl && (
            <button
              type="button"
              role="menuitem"
              title="Save the gates as an ISAC Gating-ML 2.0 file for FlowJo, FlowKit and other programs"
              data-testid="gating-export-gml"
              onClick={() => {
                menu.close()
                p.onExportGatingMl?.()
              }}
            >
              <FileDown size={13} /> Export gates as Gating-ML…
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export const MAX_POINTS_RANGE = { min: 1000, max: 10_000_000 } as const

/** Events-per-plot field: commits on Enter / blur, clamping out-of-range values with a notice. */
/** Thousands separators that the parser below reads back (independent of the locale). */
const group = (n: number) => n.toLocaleString('en-US')

export function MaxPointsInput({
  value,
  onChange,
  onMessage,
}: {
  value: number
  onChange: (n: number) => void
  onMessage: (text: string) => void
}) {
  const [text, setText] = useState(group(value))
  useEffect(() => setText(group(value)), [value])
  const { min, max } = MAX_POINTS_RANGE
  const cancelled = useRef(false)
  const commit = () => {
    if (cancelled.current) {
      cancelled.current = false
      return setText(group(value))
    }
    // Shown with en-US separators: read back the same way (misplaced separators are refused).
    const raw = parseNumber(text.replace(/_/g, ''), ',', '.') ?? Number.NaN
    if (!Number.isFinite(raw)) {
      setText(group(value))
      onMessage(
        `Events per plot must be a number between ${min.toLocaleString()} and ${max.toLocaleString()}`,
      )
      return
    }
    const v = Math.min(max, Math.max(min, Math.round(raw)))
    if (v !== Math.round(raw))
      onMessage(
        `Events per plot set to ${v.toLocaleString()} (allowed ${min.toLocaleString()}–${max.toLocaleString()})`,
      )
    setText(group(v))
    if (v !== value) onChange(v)
  }
  return (
    <input
      type="text"
      inputMode="numeric"
      aria-label="Maximum events per plot"
      value={text}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          cancelled.current = true
          e.currentTarget.blur()
        }
      }}
    />
  )
}
