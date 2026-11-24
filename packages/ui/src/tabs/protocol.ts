/**
 * FlowState's own tabs (like a browser's): the host page shows a tab bar and runs each tab as a
 * same-origin <iframe> of the app (`?tab=<id>`), so every tab is a whole, separate instance with its
 * own project, undo history, engine and data. Host and tabs talk through postMessage with these
 * messages (always tagged `fs: 'tabs'`).
 */

/** What a tab tells the host. */
export type FrameMessage =
  /** The tab has restored its project and can take messages (open a file, close). */
  | { fs: 'tabs'; type: 'ready' }
  /** Title and state for the tab bar and the window title. */
  | {
      fs: 'tabs'
      type: 'state'
      /** Project name ("Untitled" when never saved). */
      name: string
      /** The window title the tab would use on its own ("● Name — FlowState"). */
      windowTitle: string
      /** Changes not saved to a file. */
      dirty: boolean
      /** Samples in the project (an empty tab is reused for an opened file). */
      samples: number
      /** The first sample's name, to tell apart projects never saved to a file. */
      firstSample?: string
      /** The project's id (its autosave slot), so the tab comes back with it after a restart. */
      docId: string
      /** The project's file, for the tab's tooltip. */
      path?: string
    }
  /** A tab shortcut pressed inside the tab (the host never sees its key events). */
  | { fs: 'tabs'; type: 'command'; command: TabCommand; index?: number }
  /** Answer to `close`: true when the tab may go (saved, discarded, or nothing to save). */
  | { fs: 'tabs'; type: 'close-answer'; ok: boolean; nonce: number }

/** What the host tells a tab. */
export type HostMessage =
  /** Open a project file (desktop: a double-clicked .flowstate, or the launch file). */
  | { fs: 'tabs'; type: 'open-path'; path: string }
  /** The tab is about to close: ask about unsaved changes, write the autosave, then answer. */
  | { fs: 'tabs'; type: 'close'; nonce: number }
  /** The tab moves to a new window: write the autosave (no question), then answer. */
  | { fs: 'tabs'; type: 'release'; nonce: number }

export type TabCommand = 'new' | 'close' | 'next' | 'prev' | 'goto' | 'focus-bar' | 'detach'

export const isTabsMessage = (d: unknown): d is { fs: 'tabs'; type: string } =>
  typeof d === 'object' && d !== null && (d as { fs?: unknown }).fs === 'tabs'

/**
 * The tab shortcut a key press means, if any. Browsers keep Ctrl+T, Ctrl+W, Ctrl+Tab and Ctrl+1-9
 * for their own tabs, so the web app uses Alt (Option on a Mac) with T, W and Page Up/Down; the
 * desktop app also takes the browser keys. Matched by physical key so Option+T works on a Mac.
 */
export function tabShortcut(
  e: Pick<KeyboardEvent, 'code' | 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>,
  desktop: boolean,
  mac: boolean,
): { command: TabCommand; index?: number } | null {
  const mod = mac ? e.metaKey : e.ctrlKey
  if (e.altKey && !e.ctrlKey && !e.metaKey) {
    if (e.code === 'KeyT' && e.shiftKey) return { command: 'focus-bar' }
    if (e.code === 'KeyT' && !e.shiftKey) return { command: 'new' }
    if (e.code === 'KeyW' && !e.shiftKey) return { command: 'close' }
    if (e.code === 'PageDown') return { command: 'next' }
    if (e.code === 'PageUp') return { command: 'prev' }
    return null
  }
  if (!desktop) return null
  if (e.ctrlKey && e.code === 'Tab') return { command: e.shiftKey ? 'prev' : 'next' }
  if (mod && !e.altKey && !e.shiftKey) {
    if (e.code === 'KeyT') return { command: 'new' }
    // Cmd+W on a Mac stays "close window" (the app menu has it)
    if (e.code === 'KeyW' && !mac) return { command: 'close' }
    const digit = /^Digit([1-9])$/.exec(e.code)?.[1]
    if (digit) return { command: 'goto', index: Number(digit) - 1 }
  }
  return null
}
