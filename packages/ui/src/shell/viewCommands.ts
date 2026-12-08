import { type CommandDef, commands } from '../commands/registry'
import { installChartCommands } from '../views/charts/commands'
import type { View } from './atoms'

/** Commands that live in one view, offered from everywhere: go there, then run them. */
interface Remote {
  id: string
  title: string
  group: CommandDef['group']
  view: View
  /** Said when the view's command stays unavailable (e.g. nothing to export yet). */
  unavailable: string
  viewKey?: string
}

const GATE_TOOLS: [string, string, string][] = [
  ['select', 'Select and edit gates', 'v'],
  ['pan', 'Pan the plot (gates stay put)', 'h'],
  ['rect', 'Rectangle gate tool', 'r'],
  ['polygon', 'Polygon gate tool', 'p'],
  ['ellipse', 'Ellipse gate tool', 'e'],
  ['quadrant', 'Quadrant gate tool', 'q'],
  ['range', 'Range gate tool', 'g'],
  ['magnetic', 'Magnetic gate tool', 'm'],
]

const NEED_SAMPLES = 'Import samples in the Workspace first'

export const REMOTE_COMMANDS: Remote[] = [
  ...GATE_TOOLS.map(([t, title, key]) => ({
    id: `gating.tool.${t}`,
    title,
    group: 'Gating' as const,
    view: 'gating' as const,
    unavailable: NEED_SAMPLES,
    viewKey: key,
  })),
  {
    id: 'gating.fit',
    title: 'Fit axes to data',
    group: 'Gating',
    view: 'gating',
    unavailable: NEED_SAMPLES,
    viewKey: 'f',
  },
  {
    id: 'gating.sample.next',
    title: 'Next sample',
    group: 'Gating',
    view: 'gating',
    unavailable: NEED_SAMPLES,
    viewKey: 'mod+]',
  },
  {
    id: 'gating.sample.prev',
    title: 'Previous sample',
    group: 'Gating',
    view: 'gating',
    unavailable: NEED_SAMPLES,
    viewKey: 'mod+[',
  },
  {
    id: 'gating.delete',
    title: 'Delete selected gate',
    group: 'Gating',
    view: 'gating',
    unavailable: 'Select a gate in Gating first',
    viewKey: 'delete',
  },
  {
    id: 'gating.overlay',
    title: 'Gating: overlay samples',
    group: 'Gating',
    view: 'gating',
    unavailable: NEED_SAMPLES,
  },
  {
    id: 'gating.boolean',
    title: 'Combine populations (AND / OR / NOT)…',
    group: 'Gating',
    view: 'gating',
    unavailable: NEED_SAMPLES,
  },
  {
    id: 'gating.focusPlot',
    title: 'Focus the plot',
    group: 'Gating',
    view: 'gating',
    unavailable: NEED_SAMPLES,
    viewKey: 'F6',
  },
  {
    id: 'gating.newGateCoords',
    title: 'New gate from coordinates…',
    group: 'Gating',
    view: 'gating',
    unavailable: NEED_SAMPLES,
  },
  {
    id: 'tables.create',
    title: 'Create table (Counts and % parent)',
    group: 'Tables',
    view: 'tables',
    unavailable: NEED_SAMPLES,
  },
  {
    id: 'tables.exportCsv',
    title: 'Export table as CSV',
    group: 'Tables',
    view: 'tables',
    unavailable: 'Create or select a table first',
  },
  {
    id: 'charts.new',
    title: 'New statistics chart (box / bar / strip, with tests)',
    group: 'Tables',
    view: 'tables',
    unavailable: 'Create or select a table first',
  },
  {
    id: 'layout.create',
    title: 'Create layout from current gating plot',
    group: 'Layout',
    view: 'layout',
    unavailable: NEED_SAMPLES,
  },
  {
    id: 'layout.strategy',
    title: 'Gating strategy page…',
    group: 'Layout',
    view: 'layout',
    unavailable: NEED_SAMPLES,
  },
  {
    id: 'layout.export.pdf-all',
    title: 'Layout: export all pages and samples as one PDF',
    group: 'Layout',
    view: 'layout',
    unavailable: 'Create a layout first',
  },
  {
    id: 'layout.export.pdf',
    title: 'Layout: export all pages as PDF',
    group: 'Layout',
    view: 'layout',
    unavailable: 'Create a layout first',
  },
  {
    id: 'layout.export.png',
    title: 'Layout: export page as PNG',
    group: 'Layout',
    view: 'layout',
    unavailable: 'Create a layout first',
  },
  {
    id: 'layout.export.svg',
    title: 'Layout: export page as SVG',
    group: 'Layout',
    view: 'layout',
    unavailable: 'Create a layout first',
  },
  {
    id: 'qc.run',
    title: 'Run QC on selected sample',
    group: 'QC',
    view: 'qc',
    unavailable: NEED_SAMPLES,
  },
]

installChartCommands()

/** Switch view, wait for its command to be registered and available, then run it. */
export function runInView(
  go: () => void,
  id: string,
  unavailable: string,
  toast: (t: string) => void,
  timeoutMs = 4000,
): void {
  go()
  const t0 = Date.now()
  const tick = () => {
    const c = commands.get(id)
    if (c && (!c.when || c.when())) {
      void commands.run(id)
      return
    }
    if (Date.now() - t0 > timeoutMs) {
      toast(unavailable)
      return
    }
    window.setTimeout(tick, 50)
  }
  window.setTimeout(tick, 0)
}

/** Palette entries for REMOTE_COMMANDS, shown while the view's own command is not registered. */
export function remoteCommandDefs(
  setView: (v: View) => void,
  toast: (t: string) => void,
): CommandDef[] {
  return REMOTE_COMMANDS.map((r) => ({
    id: `remote.${r.id}`,
    title: r.title,
    group: r.group,
    ...(r.viewKey ? { viewKey: r.viewKey } : {}),
    when: () => !commands.get(r.id),
    run: () => runInView(() => setView(r.view), r.id, r.unavailable, toast),
  }))
}
