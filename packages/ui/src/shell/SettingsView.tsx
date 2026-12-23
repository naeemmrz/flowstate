import type { PointShape } from '@flowstate/plot-engine'
import type { ColorMapName } from '@flowstate/state'
import { useAtom, useSetAtom } from 'jotai'
import type { ReactNode } from 'react'
import { ClaudeSettings } from '../claude/ClaudeSettings'
import { THEMES } from '../design-system/themes'
import { COLOR_MAP_LABELS, normalizeColorMap } from '../export/colormaps'
import { DOT_SIZE_RANGE, dotSizeAtom, maxPointsAtom, pointShapeAtom } from '../views/gating/atoms'
import { themeAtom } from './atoms'
import { Logo } from './Logo'
import {
  DEFAULT_SETTINGS,
  type EdgeGates,
  type FluorTransform,
  type ScatterTransform,
  type Settings,
  type UiDensity,
  useSettings,
} from './settings'

const EVENT_PRESETS = [10_000, 50_000, 100_000, 250_000, 500_000, 1_000_000, 2_000_000, 5_000_000]
const AUTOSAVE = [
  [300, 'Immediately (0.3 s)'],
  [800, 'After 0.8 seconds'],
  [3000, 'After 3 seconds'],
  [10000, 'After 10 seconds'],
] as const

function Row({
  label,
  hint,
  hintId,
  children,
}: {
  label: string
  hint: string
  hintId?: string
  children: ReactNode
}) {
  return (
    <div className="fs-set-row">
      <div>
        <div className="fs-set-label">{label}</div>
        <div className="fs-set-hint" id={hintId}>
          {hint}
        </div>
      </div>
      <div className="fs-set-control">{children}</div>
    </div>
  )
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T
  options: readonly (readonly [T, string])[]
  onChange: (v: T) => void
  label: string
}) {
  return (
    <fieldset className="fs-seg" aria-label={label}>
      {options.map(([v, text]) => (
        <button
          type="button"
          key={v}
          aria-pressed={value === v}
          onClick={() => onChange(v)}
          data-tip={`${label}: ${text}`}
        >
          {text}
        </button>
      ))}
    </fieldset>
  )
}

export function SettingsView() {
  const [theme, setTheme] = useAtom(themeAtom)
  const s = useSettings()
  const setMaxPoints = useSetAtom(maxPointsAtom)
  const setDotSize = useSetAtom(dotSizeAtom)
  const setShape = useSetAtom(pointShapeAtom)

  /** Update a preference; plot defaults also apply to the open gating view straight away. */
  const update = (patch: Partial<Settings>) => {
    s.set(patch)
    if (patch.maxEvents !== undefined) setMaxPoints(patch.maxEvents)
    if (patch.pointSize !== undefined) setDotSize(patch.pointSize)
    if (patch.pointShape !== undefined) setShape(patch.pointShape)
  }
  const resetAll = () => {
    s.reset()
    setMaxPoints(DEFAULT_SETTINGS.maxEvents)
    setDotSize(DEFAULT_SETTINGS.pointSize)
    setShape(DEFAULT_SETTINGS.pointShape)
    setTheme('flowstate-dark')
  }

  const cards = [
    ...THEMES,
    {
      id: 'system' as const,
      label: 'Match system',
      blurb: 'Graphite or Slate, following your system',
      swatch: ['#f4f5f7', '#0f6f8f', '#15181c', '#4cc3dc'],
    },
  ]
  return (
    <div className="fs-settings">
      <header className="fs-settings-head">
        <Logo size={44} />
        <div>
          <h2>Your preferences</h2>
          <p className="fs-set-hint">
            Saved on this computer and applied immediately. Plot defaults apply to new plots.
          </p>
        </div>
      </header>

      <section aria-labelledby="set-appearance">
        <h3 id="set-appearance">Appearance</h3>
        <fieldset className="fs-theme-grid" aria-label="Theme">
          {cards.map((t) => (
            <button
              type="button"
              key={t.id}
              className="fs-theme-card"
              aria-pressed={theme === t.id}
              data-tip={t.blurb}
              onClick={() => setTheme(t.id)}
            >
              <span className="fs-theme-swatch" aria-hidden="true">
                {t.swatch.map((c) => (
                  <i key={c} style={{ background: c }} />
                ))}
              </span>
              <strong>{t.label}</strong>
              <small>{t.blurb}</small>
            </button>
          ))}
        </fieldset>
        <Row label="Interface density" hint="Row height in lists, trees and tables">
          <Segmented<UiDensity>
            label="Interface density"
            value={s.density}
            options={[
              ['compact', 'Compact'],
              ['default', 'Default'],
              ['comfortable', 'Comfortable'],
            ]}
            onChange={(density) => update({ density })}
          />
        </Row>
        <Row label="Text size" hint="Base font size of the interface">
          <input
            type="range"
            min={11}
            max={16}
            step={1}
            value={s.fontSize}
            aria-label="Text size"
            data-tip="Base font size"
            onChange={(e) => update({ fontSize: Number(e.target.value) })}
          />
          <span className="fs-num fs-set-value">{s.fontSize}px</span>
        </Row>
      </section>

      <section aria-labelledby="set-plots">
        <h3 id="set-plots">Plots</h3>
        <Row label="Point shape" hint="Markers in dot and density plots">
          <Segmented<PointShape>
            label="Point shape"
            value={s.pointShape}
            options={[
              ['circle', 'Circle'],
              ['square', 'Square'],
            ]}
            onChange={(pointShape) => update({ pointShape })}
          />
        </Row>
        <Row label="Point size" hint="Default marker size in the gating view">
          <input
            type="range"
            min={DOT_SIZE_RANGE.min}
            max={DOT_SIZE_RANGE.max}
            step={DOT_SIZE_RANGE.step}
            value={s.pointSize}
            aria-label="Point size"
            data-tip="Default point size"
            onChange={(e) => update({ pointSize: Number(e.target.value) })}
          />
          <span className="fs-num fs-set-value">{s.pointSize.toFixed(1)}</span>
        </Row>
        <Row
          label="When FlowState starts"
          hint="With a session from last time: ask whether to continue it, start a new project or open a file"
        >
          <select
            className="fsx-select"
            aria-label="When FlowState starts"
            value={s.startup}
            onChange={(e) => update({ startup: e.target.value as 'ask' | 'continue' })}
          >
            <option value="ask">Ask me</option>
            <option value="continue">Continue where I left off</option>
          </select>
        </Row>
        <Row label="Events per plot" hint="Most events drawn in a dot plot (density plots bin all)">
          <select
            className="fsx-select"
            aria-label="Events per plot"
            value={s.maxEvents}
            onChange={(e) => update({ maxEvents: Number(e.target.value) })}
          >
            {EVENT_PRESETS.map((n) => (
              <option key={n} value={n}>
                {n.toLocaleString()}
              </option>
            ))}
          </select>
        </Row>
        <Row
          label="Gates drawn to the axis"
          hintId="set-edge-hint"
          hint="A gate drawn or dragged onto the end of an axis stays there; the Inspector can still include the events beyond the axis. FlowJo style includes them straight away."
        >
          <select
            className="fsx-select"
            aria-label="Gates drawn to the axis"
            aria-describedby="set-edge-hint"
            data-testid="set-edge-gates"
            value={s.edgeGates}
            onChange={(e) => update({ edgeGates: e.target.value as EdgeGates })}
          >
            <option value="stay">Stay at the axis</option>
            <option value="open">Include events beyond the axis (FlowJo style)</option>
          </select>
        </Row>
        <Row
          label="Raised + and − in names"
          hintId="set-sign-hint"
          hint="Population names such as CD3+ CD4- show their signs as superscripts in the tree and on plots"
        >
          <label className="fs-switch" data-tip="Raise + and − in population names">
            <input
              type="checkbox"
              role="switch"
              aria-checked={s.superscriptSigns}
              aria-label="Raised plus and minus signs in names"
              aria-describedby="set-sign-hint"
              checked={s.superscriptSigns}
              onChange={(e) => update({ superscriptSigns: e.target.checked })}
            />
            <span>{s.superscriptSigns ? 'On' : 'Off'}</span>
          </label>
        </Row>
        <Row
          label="Density colours"
          hint="Colour map for density plots; Automatic follows the theme"
        >
          <select
            className="fsx-select"
            aria-label="Density colour map"
            value={s.colorMap === 'auto' ? 'auto' : normalizeColorMap(s.colorMap)}
            onChange={(e) => update({ colorMap: e.target.value as 'auto' | ColorMapName })}
          >
            <option value="auto">Automatic (theme)</option>
            {Object.entries(COLOR_MAP_LABELS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </Row>
      </section>

      <section aria-labelledby="set-data">
        <h3 id="set-data">Data</h3>
        <Row
          label="Fluorescence scale"
          hint="Default axis transform for fluorescence channels of newly imported files"
        >
          <select
            className="fsx-select"
            aria-label="Default fluorescence transform"
            value={s.fluorTransform}
            onChange={(e) => update({ fluorTransform: e.target.value as FluorTransform })}
          >
            <option value="logicle">Logicle</option>
            <option value="biex">Biexponential</option>
            <option value="asinh">Arcsinh</option>
            <option value="log">Log</option>
          </select>
        </Row>
        <Row
          label="Scatter scale"
          hint="Default axis transform for FSC/SSC of newly imported files"
        >
          <Segmented<ScatterTransform>
            label="Scatter scale"
            value={s.scatterTransform}
            options={[
              ['linear', 'Linear'],
              ['log', 'Log'],
            ]}
            onChange={(scatterTransform) => update({ scatterTransform })}
          />
        </Row>
      </section>

      <section aria-labelledby="set-workspace">
        <h3 id="set-workspace">Workspace</h3>
        <Row label="Autosave" hint="How soon after a change the workspace is saved">
          <select
            className="fsx-select"
            aria-label="Autosave delay"
            value={s.autosaveMs}
            onChange={(e) => update({ autosaveMs: Number(e.target.value) })}
          >
            {AUTOSAVE.map(([ms, label]) => (
              <option key={ms} value={ms}>
                {label}
              </option>
            ))}
          </select>
        </Row>
        <Row
          label="Confirm deletions"
          hintId="set-confirm-hint"
          hint="Ask before deleting samples or gates (undo always works)"
        >
          <label className="fs-switch" data-tip="Ask before deleting">
            <input
              type="checkbox"
              role="switch"
              aria-checked={s.confirmDelete}
              aria-label="Confirm deletions"
              aria-describedby="set-confirm-hint"
              checked={s.confirmDelete}
              onChange={(e) => update({ confirmDelete: e.target.checked })}
            />
            <span>{s.confirmDelete ? 'On' : 'Off'}</span>
          </label>
        </Row>
      </section>

      <ClaudeSettings />

      <div className="fs-set-footer">
        <button
          type="button"
          className="fsx-btn"
          onClick={resetAll}
          data-tip="Restore every setting, including the theme, to its default"
        >
          Reset to defaults
        </button>
      </div>
    </div>
  )
}
