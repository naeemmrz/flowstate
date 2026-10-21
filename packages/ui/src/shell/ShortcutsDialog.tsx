import { atom, useAtom } from 'jotai'
import { useMemo } from 'react'
import { type CommandDef, commands, formatShortcut } from '../commands/registry'
import { Modal } from '../design-system/components'

export const shortcutsOpenAtom = atom(false)

export interface ShortcutRow {
  group: string
  title: string
  keys: string[]
}

/** Keyboard reference generated from the command registry (one row per title, all its keys). */
export function shortcutRows(list: CommandDef[]): ShortcutRow[] {
  const rows = new Map<string, ShortcutRow>()
  for (const c of list) {
    const chord = c.shortcut ?? c.viewKey
    if (!chord) continue
    const title = c.title.replace(/ \((Backspace|Ctrl\+Y)\)$/, '')
    const k = `${c.group}\u0000${title}`
    const row = rows.get(k) ?? { group: c.group, title, keys: [] }
    const key = formatShortcut(chord)
    if (!row.keys.includes(key)) row.keys.push(key)
    rows.set(k, row)
  }
  return [...rows.values()]
}

export function ShortcutsDialog() {
  const [open, setOpen] = useAtom(shortcutsOpenAtom)
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read the registry each time it opens
  const groups = useMemo(() => {
    const out = new Map<string, ShortcutRow[]>()
    for (const r of shortcutRows(commands.all())) out.set(r.group, [...(out.get(r.group) ?? []), r])
    return [...out.entries()]
  }, [open])
  if (!open) return null
  return (
    <Modal title="Keyboard shortcuts" onClose={() => setOpen(false)} wide>
      <div className="fs-keys" data-testid="shortcuts-sheet">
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
      <p className="fs-set-hint">
        Some shortcuts work only in their view (for example gate tools in Gating). Every action is
        also in the command palette.
      </p>
      <div className="fs-modal-actions">
        <span className="fsx-spacer" />
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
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
