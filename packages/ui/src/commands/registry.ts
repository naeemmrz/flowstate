/**
 * Single command registry. Toolbars, context menus, the ⌘K palette, the shortcut reference
 * and the docs all read from here, so the palette is a complete keyboard interface.
 */
export interface CommandDef {
  id: string
  title: string
  group: 'Navigate' | 'Workspace' | 'Gating' | 'Analysis' | 'View' | 'Help' | 'Debug'
  /** Platform-neutral chord: "mod" = ⌘ on macOS, Ctrl elsewhere. e.g. "mod+k", "shift+r", "1". */
  shortcut?: string
  run: () => void | Promise<void>
  when?: () => boolean
}

type Listener = () => void

class CommandRegistry {
  private commands = new Map<string, CommandDef>()
  private listeners = new Set<Listener>()

  register(cmd: CommandDef): () => void {
    this.commands.set(cmd.id, cmd)
    this.emit()
    return () => {
      this.commands.delete(cmd.id)
      this.emit()
    }
  }
  registerAll(cmds: CommandDef[]): () => void {
    const offs = cmds.map((c) => this.register(c))
    return () => {
      for (const off of offs) off()
    }
  }
  get(id: string) {
    return this.commands.get(id)
  }
  list(): CommandDef[] {
    return [...this.commands.values()].filter((c) => !c.when || c.when())
  }
  async run(id: string) {
    const c = this.commands.get(id)
    if (!c || (c.when && !c.when())) return false
    await c.run()
    return true
  }
  subscribe(l: Listener): () => void {
    this.listeners.add(l)
    return () => {
      this.listeners.delete(l)
    }
  }
  private emit() {
    for (const l of this.listeners) l()
  }
}

export const commands = new CommandRegistry()

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/** Render a chord for display: "mod+k" → "⌘K" / "Ctrl+K". */
export function formatShortcut(chord: string): string {
  return chord
    .split('+')
    .map((k) => {
      switch (k) {
        case 'mod':
          return isMac ? '⌘' : 'Ctrl'
        case 'shift':
          return isMac ? '⇧' : 'Shift'
        case 'alt':
          return isMac ? '⌥' : 'Alt'
        default:
          return k.length === 1 ? k.toUpperCase() : k
      }
    })
    .join(isMac ? '' : '+')
}

/** Does a keyboard event match a chord? */
export function matchesShortcut(e: KeyboardEvent, chord: string): boolean {
  const parts = chord.toLowerCase().split('+')
  const key = parts[parts.length - 1] ?? ''
  const wantMod = parts.includes('mod')
  const wantShift = parts.includes('shift')
  const wantAlt = parts.includes('alt')
  const mod = isMac ? e.metaKey : e.ctrlKey
  if (mod !== wantMod || e.shiftKey !== wantShift || e.altKey !== wantAlt) return false
  return e.key.toLowerCase() === key
}
