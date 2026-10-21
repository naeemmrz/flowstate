import { useEffect } from 'react'
import { commands, matchesShortcut } from '../commands/registry'

/** Text entry has focus; checkboxes, radios, buttons and the like do not swallow single-key shortcuts. */
const editable = (t: EventTarget | null) =>
  t instanceof HTMLElement &&
  (t.isContentEditable ||
    /^(TEXTAREA|SELECT)$/.test(t.tagName) ||
    (t instanceof HTMLInputElement &&
      !/^(checkbox|radio|button|submit|reset|range|color|file)$/.test(t.type)))

/** Global keyboard dispatch: every registered shortcut routes to its command. */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = editable(e.target)
      for (const c of commands.list()) {
        if (!c.shortcut) continue
        // Single-key accelerators never fire while typing; chords with a modifier always do.
        const hasMod = /mod|alt/.test(c.shortcut)
        if (typing && !hasMod) continue
        // Text fields keep their own undo/redo.
        if (typing && /^mod\+(shift\+)?[zy]$/.test(c.shortcut)) continue
        if (matchesShortcut(e, c.shortcut)) {
          e.preventDefault()
          void commands.run(c.id)
          return
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
