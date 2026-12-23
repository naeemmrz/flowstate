/**
 * Single command registry. Toolbars, context menus, the ⌘K palette, the shortcut reference
 * and the docs all read from here, so the palette is a complete keyboard interface.
 */
export interface CommandDef {
  id: string
  title: string
  /** Other words people type for this in the palette ("umap" for the Analysis screen). */
  keywords?: string | undefined
  group:
    | 'Navigate'
    | 'Workspace'
    | 'Gating'
    | 'Tables'
    | 'Layout'
    | 'Analysis'
    | 'QC'
    | 'View'
    | 'Help'
    | 'Debug'
  /** Platform-neutral chord: "mod" = ⌘ on macOS, Ctrl elsewhere. e.g. "mod+k", "shift+r", "1". */
  shortcut?: string
  run: () => void | Promise<void>
  /** Not available at all right now (hidden from the palette, shortcut ignored). */
  when?: () => boolean
  /** Shown but greyed out in the palette when false; the shortcut still runs (e.g. to say why). */
  enabled?: () => boolean
  /** An alternative binding of another command: not listed in the palette. */
  hidden?: boolean
  /** Key shown in the palette and shortcut sheet that only works inside its view (not bound here). */
  viewKey?: string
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
  /** Every registered command, available now or not. */
  all(): CommandDef[] {
    return [...this.commands.values()]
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

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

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
  // Symbols such as "?" need Shift on some layouts and not on others.
  const symbol = key.length === 1 && !/[a-z0-9]/.test(key)
  if (mod !== wantMod || e.altKey !== wantAlt) return false
  if (!symbol && e.shiftKey !== wantShift) return false
  return e.key.toLowerCase() === key
}

/**
 * Palette ranking: whole-title prefix, then every query word starting a title word in order,
 * then a plain substring. Letters scattered across words never match.
 */
export function paletteScore(title: string, query: string): number {
  const q = query.trim().toLowerCase()
  if (!q) return 1
  const t = title.toLowerCase()
  if (t.startsWith(q)) return 1
  const words = t.split(/[^a-z0-9%]+/).filter(Boolean)
  const parts = q.split(/\s+/).filter(Boolean)
  let w = 0
  let ok = true
  for (const p of parts) {
    while (w < words.length && !words[w]?.startsWith(p)) w++
    if (w >= words.length) {
      ok = false
      break
    }
    w++
  }
  if (ok) return 0.8
  if (q.length >= 3 && t.includes(q)) return 0.5
  return 0
}
