import { atom, useAtom, useSetAtom } from 'jotai'
import { X } from 'lucide-react'
import { useMemo } from 'react'
import { type CommandDef, commands, formatShortcut } from '../commands/registry'
import { Modal, TabStrip } from '../design-system/components'
import { guideDismissedAtom, guideReopenedAtom, viewAtom } from './atoms'
import { CONCEPTS, openUserGuide } from './help'

/** The Help dialog is open. */
export const shortcutsOpenAtom = atom(false)
/** Which page of Help shows: the concepts guide or the keyboard shortcuts. */
export const helpPageAtom = atom<'guide' | 'keys'>('keys')
/** Open Help at a page (`?`: the shortcuts; F1 and the rail's Help: the guide). */
export const openHelpAtom = atom(null, (_get, set, page: 'guide' | 'keys') => {
  set(helpPageAtom, page)
  set(shortcutsOpenAtom, true)
})

export interface ShortcutRow {
  group: string
  title: string
  keys: string[]
}

const ARROWS = 'Arrow keys'

/** A chord as printed on the keyboard: "Delete", "F1", "Ctrl+K" (never "delete" or "f1"). */
export const keyLabel = (chord: string): string =>
  formatShortcut(chord).replace(/(^|\+)([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase())
const k = keyLabel

/**
 * Keys that are not (only) commands, or that only exist while their view is open: always listed.
 * `covers` are command id prefixes whose registry rows these replace.
 */
export const EXTRA_ROWS: (ShortcutRow & { covers?: string[] })[] = [
  { group: 'Edit', title: 'Undo', keys: [k('mod+z')], covers: ['edit.undo'] },
  { group: 'Edit', title: 'Redo', keys: [k('mod+shift+z'), k('mod+y')], covers: ['edit.redo'] },
  { group: 'Gating', title: 'Fit axes to data', keys: ['F'], covers: ['gating.fit'] },
  {
    group: 'Gating',
    title: 'Previous / next sample',
    keys: [k('mod+['), k('mod+]')],
    covers: ['gating.sample.'],
  },
  { group: 'Gating', title: 'Zoom in / out / reset', keys: [k('mod+='), k('mod+-'), k('mod+0')] },
  { group: 'Gating', title: 'Zoom around the pointer', keys: [`${k('mod')}+wheel`] },
  { group: 'Gating', title: 'Focus the plot', keys: ['F6'], covers: ['gating.focusPlot'] },
  {
    group: 'Gating',
    title: 'Make a gate without the mouse: pick a tool, focus the plot (F6), then Enter',
    keys: ['Enter'],
  },
  { group: 'Gating', title: 'Move the selected gate (Shift: larger steps)', keys: [ARROWS] },
  {
    group: 'Gating',
    title: 'Delete selected gate',
    keys: ['Delete', 'Backspace'],
    covers: ['gating.delete'],
  },
  {
    group: 'Gating',
    title: 'Select all gates on the plot (again: every gate of the sample)',
    keys: [k('mod+a')],
    covers: ['gating.selectAll'],
  },
  { group: 'Gating', title: 'Rename selected gate', keys: ['F2'], covers: ['gating.rename'] },
  {
    group: 'Gating',
    title: 'Copy / paste gates with their child gates',
    keys: [k('mod+c'), k('mod+v')],
    covers: ['gating.copy', 'gating.paste'],
  },
  {
    group: 'Gating',
    title: 'Change X / Y axis parameter',
    keys: ['X', 'Y'],
    covers: ['gating.axis.'],
  },
  { group: 'Population tree', title: 'Move focus and selection up / down', keys: ['↑', '↓'] },
  { group: 'Population tree', title: 'First / last population', keys: ['Home', 'End'] },
  {
    group: 'Population tree',
    title: 'Close a branch or go to its parent / open a branch or go to its first child',
    keys: ['←', '→'],
  },
  { group: 'Population tree', title: 'Jump to a population: type its name', keys: ['A–Z'] },
  { group: 'Population tree', title: 'Plot the focused population', keys: ['Enter'] },
  { group: 'Population tree', title: 'Rename the focused population', keys: ['F2'] },
  {
    group: 'Population tree',
    title: 'Delete the focused population (asks when it has child gates)',
    keys: ['Delete'],
  },
  {
    group: 'Population tree',
    title: 'Cut a gate, then paste it into the selected population (moves it)',
    keys: [k('mod+x'), k('mod+v')],
    covers: ['gating.cut'],
  },
  {
    group: 'Population tree',
    title: 'Move up / down among its sibling gates',
    keys: [`${k('alt')}+↑`, `${k('alt')}+↓`],
  },
  {
    group: 'Layout',
    title: 'Copy / cut / paste / duplicate items',
    keys: [k('mod+c'), k('mod+x'), k('mod+v'), k('mod+d')],
    covers: ['layout.copy', 'layout.cut', 'layout.paste', 'layout.duplicate'],
  },
  { group: 'Layout', title: 'Select all items', keys: [k('mod+a')], covers: ['layout.selectAll'] },
  {
    group: 'Layout',
    title: 'Delete selected items',
    keys: ['Delete', 'Backspace'],
    covers: ['layout.delete.'],
  },
  {
    group: 'Layout',
    title: 'Nudge selection (Shift: 10 pt)',
    keys: [ARROWS],
    covers: ['layout.nudge'],
  },
  {
    group: 'Layout',
    title: 'Resize selection (Shift: 10 pt)',
    keys: [`${k('mod+alt')}+${ARROWS.toLowerCase()}`],
    covers: ['layout.resize'],
  },
  {
    group: 'Layout',
    title: 'Previous / next sample',
    keys: [k('mod+['), k('mod+]')],
    covers: ['layout.sample.'],
  },
  {
    group: 'Layout',
    title: 'Zoom page in / out / fit width',
    keys: [k('mod+='), k('mod+-'), k('mod+0')],
  },
  { group: 'Layout', title: 'Drag without snapping', keys: [k('alt')] },
  { group: 'Layout', title: 'Resize keeping the aspect ratio', keys: [k('shift')] },
  {
    group: 'Tables',
    title: 'Select all rows (Shift+click: a range, Ctrl+click: one more; Esc clears)',
    keys: [k('mod+a')],
    covers: ['tables.selectAll'],
  },
  { group: 'Tables', title: 'Copy the selected rows as tab-separated text', keys: [k('mod+c')] },
  {
    group: 'Tables',
    title: 'Resize a column (its header edge focused; Shift: 40 px)',
    keys: ['← →'],
  },
]

/** Sections in the order the sheet shows them. */
const ORDER = [
  'Navigate',
  'Edit',
  'Gating',
  'Population tree',
  'Layout',
  'Tables',
  'Workspace',
  'View',
  'Help',
]

/** A command's section in the sheet (undo/redo are edits, exporting a population is gating). */
const sheetGroup = (c: CommandDef): string =>
  /^edit\./.test(c.id) ? 'Edit' : /population as FCS/i.test(c.title) ? 'Gating' : c.group

/**
 * Keyboard reference: the fixed rows above plus every registered command with a key (one row per
 * title, all its keys), grouped by section.
 */
export function shortcutRows(list: CommandDef[]): ShortcutRow[] {
  const rows = new Map<string, ShortcutRow>()
  const add = (r: ShortcutRow) => {
    const key = `${r.group}\u0000${r.title}`
    const row = rows.get(key) ?? { group: r.group, title: r.title, keys: [] }
    for (const x of r.keys) if (!row.keys.includes(x)) row.keys.push(x)
    rows.set(key, row)
  }
  for (const { covers: _c, ...r } of EXTRA_ROWS) add(r)
  const covered = EXTRA_ROWS.flatMap((r) => r.covers ?? [])
  for (const c of list) {
    const chord = c.shortcut ?? c.viewKey
    if (!chord) continue
    const id = c.id.replace(/^remote\./, '')
    if (covered.some((p) => id.startsWith(p))) continue
    const title = c.title.replace(/ \((Backspace|Ctrl\+Y)\)$/, '')
    add({ group: sheetGroup(c), title, keys: [keyLabel(chord)] })
  }
  const rank = (g: string) => (ORDER.includes(g) ? ORDER.indexOf(g) : ORDER.length)
  return [...rows.values()].sort((a, b) => rank(a.group) - rank(b.group))
}

export function ShortcutsDialog() {
  const [open, setOpen] = useAtom(shortcutsOpenAtom)
  const [page, setPage] = useAtom(helpPageAtom)
  const setDismissed = useSetAtom(guideDismissedAtom)
  const setReopened = useSetAtom(guideReopenedAtom)
  const setView = useSetAtom(viewAtom)
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read the registry each time it opens
  const groups = useMemo(() => {
    const out = new Map<string, ShortcutRow[]>()
    for (const r of shortcutRows(commands.all())) out.set(r.group, [...(out.get(r.group) ?? []), r])
    return [...out.entries()]
  }, [open])
  if (!open) return null
  return (
    <Modal
      title="Help"
      onClose={() => setOpen(false)}
      wide
      className="fs-keys-modal"
      testId="shortcuts-dialog"
    >
      <button
        type="button"
        className="fs-keys-x"
        aria-label="Close"
        title="Close (Esc)"
        data-testid="shortcuts-close"
        onClick={() => setOpen(false)}
      >
        <X size={15} aria-hidden="true" />
      </button>
      <p className="fs-set-hint fs-keys-note" data-testid="help-links">
        <button
          type="button"
          className="fs-gs-link"
          title="The full user guide, on GitHub (needs a connection)"
          onClick={openUserGuide}
        >
          User guide (online)
        </button>
        {' · '}
        <button
          type="button"
          className="fs-gs-link"
          data-testid="help-getting-started"
          onClick={() => {
            setDismissed(false)
            setReopened(true)
            setView('workspace')
            setOpen(false)
          }}
        >
          Show the getting started card
        </button>
        {' · '}Command palette: {keyLabel('mod+k')}
      </p>
      <TabStrip
        tabs={[
          ['guide', 'Concepts'],
          ['keys', 'Keyboard shortcuts'],
        ]}
        value={page}
        onChange={setPage}
        label="Help pages"
        idPrefix="fs-help"
      />
      {page === 'guide' ? (
        <div
          className="fs-keys fs-help-guide"
          role="tabpanel"
          aria-labelledby="fs-help-guide"
          data-testid="help-concepts"
        >
          <dl>
            {CONCEPTS.map((c) => (
              <div key={c.term}>
                <dt>{c.term}</dt>
                <dd>{c.text}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : (
        <div
          className="fs-keys"
          role="tabpanel"
          aria-labelledby="fs-help-keys"
          data-testid="shortcuts-sheet"
        >
          <div className="fs-keys-cols">
            {groups.map(([group, rows]) => (
              <section key={group} aria-label={group}>
                <h3>{group}</h3>
                <dl>
                  {rows.map((r) => (
                    <div key={r.title}>
                      <dt>{r.title}</dt>
                      <dd>
                        {r.keys.map((k) => (
                          <kbd key={k} className="fs-kbd">
                            {k}
                          </kbd>
                        ))}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </div>
      )}
      <p className="fs-set-hint fs-keys-note">
        {page === 'guide'
          ? 'The user guide has more: the first analysis step by step, the tutorials, saving and exports.'
          : 'Some shortcuts work only in their view (for example gate tools in Gating). Every action is also in the command palette.'}
      </p>
      <div className="fs-modal-actions">
        <span className="fsx-spacer" />
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
          data-autofocus
          // biome-ignore lint/a11y/noAutofocus: closing is the only action
          autoFocus
          onClick={() => setOpen(false)}
        >
          Close
        </button>
      </div>
    </Modal>
  )
}
