import { Plus, X } from 'lucide-react'
import {
  type DragEvent,
  type MouseEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import { isMac } from '../commands/registry'
import { loadTheme } from '../design-system/themes'
import { inTauri } from '../project/download'
import { applyUiSettings, useSettings } from '../shell/settings'
import {
  type FrameMessage,
  type HostMessage,
  isTabsMessage,
  type TabCommand,
  tabShortcut,
} from './protocol'
import './tabs.css'

/** A tab as the host keeps it. */
export interface HostTab {
  id: string
  /** Opened empty (a new tab), not with the last session. */
  fresh?: boolean
  /** Project to bring back (a tab restored after a restart). */
  doc?: string
  /** This tab asks "Welcome back" when it opens with a session. */
  start?: boolean
  name?: string
  windowTitle?: string
  dirty?: boolean
  samples?: number
  docId?: string
  path?: string | undefined
}

/** Tabs open in this browser tab (reload) and, for the main window, across restarts. */
const SESSION_KEY = 'flowstate.tabs'
const SAVED_KEY = 'flowstate.tabs.saved'
/** More tabs than this each hold their own data in memory: the host says so. */
export const MAX_TABS = 12

const newTabId = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`

interface Saved {
  tabs: { id: string; fresh?: boolean; doc?: string; docId?: string; start?: boolean }[]
  active: string
}

function read(store: () => Storage, key: string): Saved | null {
  try {
    const v = JSON.parse(store().getItem(key) ?? 'null') as Saved | null
    return v && Array.isArray(v.tabs) && v.tabs.length > 0 ? v : null
  } catch {
    return null
  }
}

/**
 * The tabs to open: this browser tab's own after a reload; for the first FlowState window, the ones
 * open when it was last closed (each brings back its project); otherwise one tab with the last
 * session, as FlowState always started.
 */
export function initialTabs(
  session: Saved | null,
  saved: Saved | null,
  primary: boolean,
): { tabs: HostTab[]; active: string } {
  if (session) {
    const tabs = session.tabs.map((t) => ({ ...t }))
    const active = tabs.some((t) => t.id === session.active) ? session.active : tabs[0]?.id
    return { tabs, active: active ?? '' }
  }
  if (primary && saved?.tabs.some((t) => t.docId)) {
    const tabs: HostTab[] = saved.tabs.map((t) =>
      t.docId ? { id: newTabId(), doc: t.docId } : { id: newTabId(), fresh: true },
    )
    const at = Math.max(
      0,
      saved.tabs.findIndex((t) => t.id === saved.active),
    )
    const active = tabs[at] ?? tabs[0]
    if (active) active.start = true
    return { tabs, active: active?.id ?? '' }
  }
  const id = newTabId()
  return { tabs: [{ id, start: true }], active: id }
}

/** The page a tab runs: this app with the tab's id (and how it should start). */
export function tabSrc(t: HostTab, base: string): string {
  const q = new URLSearchParams({ tab: t.id })
  if (t.fresh) q.set('fresh', '1')
  if (t.doc) q.set('doc', t.doc)
  if (t.start) q.set('start', '1')
  return `${base}?${q.toString()}`
}

/** Label in the tab bar. */
export function tabLabel(t: HostTab): string {
  if (t.name === undefined) return 'Loading…'
  if (!t.samples && !t.path && /^untitled$/i.test(t.name)) return 'New tab'
  return t.name
}

/** Where focus and the front tab go when `id` closes: the tab to its right, else to its left. */
export function nextAfterClose(tabs: readonly HostTab[], id: string): string | null {
  const i = tabs.findIndex((t) => t.id === id)
  if (i < 0) return null
  return (tabs[i + 1] ?? tabs[i - 1])?.id ?? null
}

/** Keyboard focus into a tab: the iframe element, then its page. */
function focusFrame(f: HTMLIFrameElement | undefined): void {
  f?.focus()
  f?.contentWindow?.focus()
}

/** Whether this is the first FlowState window: it holds a lock for its lifetime. */
async function claimPrimary(): Promise<boolean> {
  const locks = (navigator as Navigator & { locks?: LockManager }).locks
  if (!locks) return true
  return new Promise<boolean>((resolve) => {
    void locks
      .request('flowstate-tab-host', { ifAvailable: true }, (lock) => {
        resolve(!!lock)
        // held until the page goes
        return lock ? new Promise<void>(() => undefined) : undefined
      })
      .catch(() => resolve(true))
  })
}

/**
 * FlowState with tabs, as in a browser: each tab a whole app (own project, undo, engine, data) in a
 * same-origin <iframe>; the bar on top opens, closes, switches and reorders them.
 */
export function TabHost() {
  const [boot, setBoot] = useState<{ tabs: HostTab[]; active: string; primary: boolean } | null>(
    null,
  )
  useEffect(() => {
    void claimPrimary().then((primary) => {
      const session = read(() => sessionStorage, SESSION_KEY)
      const saved = primary ? read(() => localStorage, SAVED_KEY) : null
      setBoot({ ...initialTabs(session, saved, primary), primary })
    })
  }, [])
  if (!boot) return <div className="fs-tabs-host" />
  return <Tabs initial={boot.tabs} initialActive={boot.active} primary={boot.primary} />
}

function Tabs({
  initial,
  initialActive,
  primary,
}: {
  initial: HostTab[]
  initialActive: string
  primary: boolean
}) {
  const [tabs, setTabs] = useState<HostTab[]>(initial)
  const [active, setActive] = useState(initialActive)
  const [note, setNote] = useState<string | null>(null)
  const frames = useRef(new Map<string, HTMLIFrameElement>())
  const ready = useRef(new Set<string>())
  const queue = useRef(new Map<string, HostMessage[]>())
  const closing = useRef(new Map<number, (ok: boolean) => void>())
  const nonce = useRef(1)
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const activeRef = useRef(active)
  activeRef.current = active
  const base = window.location.pathname
  const dragFrom = useRef<string | null>(null)

  // ---------- persistence ----------
  useEffect(() => {
    const keep = (t: HostTab) => ({
      id: t.id,
      ...(t.fresh ? { fresh: true } : {}),
      ...(t.doc ? { doc: t.doc } : {}),
      ...(t.start ? { start: true } : {}),
      ...(t.docId ? { docId: t.docId } : {}),
    })
    const state: Saved = { tabs: tabs.map(keep), active }
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(state))
      if (primary) localStorage.setItem(SAVED_KEY, JSON.stringify(state))
    } catch {
      // storage blocked: tabs last for this page only
    }
  }, [tabs, active, primary])

  // ---------- talking to the tabs ----------
  const send = useCallback((id: string, m: HostMessage) => {
    const f = frames.current.get(id)
    if (f?.contentWindow && ready.current.has(id))
      f.contentWindow.postMessage(m, window.location.origin)
    else queue.current.set(id, [...(queue.current.get(id) ?? []), m])
  }, [])

  const wantFocus = useRef(false)
  const focusTab = useCallback((id: string) => {
    if (id === activeRef.current) focusFrame(frames.current.get(id))
    else wantFocus.current = true
  }, [])
  // a tab brought to the front takes the keyboard once it is shown
  useEffect(() => {
    if (!wantFocus.current) return
    wantFocus.current = false
    focusFrame(frames.current.get(active))
  }, [active])

  const activate = useCallback((id: string) => {
    if (id === activeRef.current) return focusFrame(frames.current.get(id))
    wantFocus.current = true
    setActive(id)
  }, [])

  const newTab = useCallback(
    (extra: Partial<HostTab> = {}): string => {
      const id = newTabId()
      setTabs((ts) => {
        if (ts.length >= MAX_TABS)
          setNote(
            `${ts.length + 1} tabs open: each keeps its own data in memory. Close tabs you are not using if the computer slows down.`,
          )
        const i = ts.findIndex((t) => t.id === activeRef.current)
        const next = [...ts]
        next.splice(i < 0 ? ts.length : i + 1, 0, { id, fresh: true, ...extra })
        return next
      })
      activate(id)
      return id
    },
    [activate],
  )

  /** Ask the tab (unsaved changes), then remove it. A tab still loading just goes. */
  const askClose = useCallback(
    (id: string): Promise<boolean> => {
      if (!ready.current.has(id)) return Promise.resolve(true)
      const n = nonce.current++
      return new Promise<boolean>((resolve) => {
        closing.current.set(n, resolve)
        send(id, { fs: 'tabs', type: 'close', nonce: n })
      })
    },
    [send],
  )

  const drop = useCallback((id: string) => {
    frames.current.delete(id)
    ready.current.delete(id)
    queue.current.delete(id)
    if (inTauri())
      void import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke('close_session', { session: id }))
        .catch(() => undefined)
  }, [])

  const closeTab = useCallback(
    async (id: string) => {
      // a tab with unsaved changes comes to the front to ask; others close where they are
      if (tabsRef.current.find((t) => t.id === id)?.dirty) activate(id)
      if (!(await askClose(id))) return
      const wasFront = id === activeRef.current
      const after = nextAfterClose(tabsRef.current, id)
      setTabs((ts) => ts.filter((t) => t.id !== id))
      drop(id)
      // the last tab closed: start again with an empty one, as an app window stays open
      if (!after) newTab()
      else if (wasFront) activate(after)
    },
    [activate, askClose, drop, newTab],
  )

  const runCommand = useCallback(
    (command: TabCommand, index?: number) => {
      const ts = tabsRef.current
      const i = ts.findIndex((t) => t.id === activeRef.current)
      if (command === 'new') newTab()
      else if (command === 'close') void closeTab(activeRef.current)
      else if (command === 'next' || command === 'prev') {
        const n = ts.length
        const t = ts[(i + (command === 'next' ? 1 : n - 1)) % n]
        if (t) activate(t.id)
      } else if (command === 'goto' && index !== undefined) {
        // Ctrl+9 is the last tab, as in browsers
        const t = index === 8 ? ts[ts.length - 1] : ts[index]
        if (t) activate(t.id)
      }
    },
    [activate, closeTab, newTab],
  )

  /** A project file to open: in the front tab when it is empty, else in a new tab. */
  const openPathInTab = useCallback(
    (path: string) => {
      const front = tabsRef.current.find((t) => t.id === activeRef.current)
      const empty = front && !front.samples && !front.path && !front.dirty
      const id = empty && front ? front.id : newTab()
      if (id === activeRef.current) focusTab(id)
      send(id, { fs: 'tabs', type: 'open-path', path })
    },
    [focusTab, newTab, send],
  )

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || !isTabsMessage(e.data)) return
      const id = [...frames.current.entries()].find(([, f]) => f.contentWindow === e.source)?.[0]
      if (!id) return
      const m = e.data as FrameMessage
      if (m.type === 'ready') {
        ready.current.add(id)
        const f = frames.current.get(id)
        for (const q of queue.current.get(id) ?? [])
          f?.contentWindow?.postMessage(q, window.location.origin)
        queue.current.delete(id)
      } else if (m.type === 'state') {
        setTabs((ts) =>
          ts.map((t) =>
            t.id === id
              ? {
                  ...t,
                  name: m.name,
                  windowTitle: m.windowTitle,
                  dirty: m.dirty,
                  samples: m.samples,
                  docId: m.docId,
                  ...(m.path ? { path: m.path } : { path: undefined }),
                }
              : t,
          ),
        )
      } else if (m.type === 'command') runCommand(m.command, m.index)
      else if (m.type === 'close-answer') {
        closing.current.get(m.nonce)?.(m.ok)
        closing.current.delete(m.nonce)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [runCommand])

  // Shortcuts while the tab bar itself has focus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const hit = tabShortcut(e, inTauri(), isMac)
      if (!hit) return
      e.preventDefault()
      runCommand(hit.command, hit.index)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [runCommand])

  // Theme and text size follow changes made in any tab.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'flowstate.theme') {
        const t = loadTheme()
        if (t === 'system') document.documentElement.removeAttribute('data-theme')
        else document.documentElement.setAttribute('data-theme', t)
      }
      if (e.key === 'flowstate.settings')
        void Promise.resolve(useSettings.persist.rehydrate()).then(() => applyUiSettings())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  // Window title from the tab in front.
  const front = tabs.find((t) => t.id === active)
  const title = front?.windowTitle ?? 'FlowState'
  useEffect(() => {
    document.title = title
    if (inTauri())
      void import('@tauri-apps/api/window')
        .then((m) => m.getCurrentWindow().setTitle(title))
        .catch(() => undefined)
  }, [title])

  // Desktop: the close button asks each tab with unsaved changes; a file handed over by a second
  // launch (double-click) or the launch file opens in a tab.
  useEffect(() => {
    if (!inTauri()) return
    let live = true
    const offs: (() => void)[] = []
    const keep = (off: () => void) => (live ? offs.push(off) : off())
    void (async () => {
      const { invoke } = await import('@tauri-apps/api/core')
      const { listen } = await import('@tauri-apps/api/event')
      const { getCurrentWindow } = await import('@tauri-apps/api/window')
      if (!live) return
      keep(await listen<string>('open-file', (e) => openPathInTab(e.payload)))
      keep(
        await getCurrentWindow().onCloseRequested(async (e) => {
          for (const t of tabsRef.current.filter((x) => x.dirty)) {
            activate(t.id)
            if (!(await askClose(t.id))) {
              e.preventDefault()
              return
            }
          }
        }),
      )
      const path = await invoke<string | null>('initial_file')
      if (path && live) openPathInTab(path)
    })().catch(() => undefined)
    return () => {
      live = false
      for (const off of offs) off()
    }
  }, [activate, askClose, openPathInTab])

  // ---------- tab bar ----------
  const onTabKey = (e: ReactKeyboardEvent, id: string) => {
    const i = tabs.findIndex((t) => t.id === id)
    const go = (j: number) => {
      const t = tabs[(j + tabs.length) % tabs.length]
      if (!t) return
      setActive(t.id)
      document.getElementById(`fs-tab-${t.id}`)?.focus()
    }
    if (e.key === 'ArrowRight') go(i + 1)
    else if (e.key === 'ArrowLeft') go(i - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(tabs.length - 1)
    else if (e.key === 'Delete') void closeTab(id)
    else if (e.key === 'Enter' || e.key === ' ') focusTab(id)
    else return
    e.preventDefault()
  }
  const onDrop = (e: DragEvent, to: string) => {
    e.preventDefault()
    const from = dragFrom.current
    dragFrom.current = null
    if (!from || from === to) return
    setTabs((ts) => {
      const moving = ts.find((t) => t.id === from)
      if (!moving) return ts
      const rest = ts.filter((t) => t.id !== from)
      const at = rest.findIndex((t) => t.id === to)
      const fromI = ts.findIndex((t) => t.id === from)
      const toI = ts.findIndex((t) => t.id === to)
      rest.splice(fromI < toI ? at + 1 : at, 0, moving)
      return rest
    })
  }
  const keyNew = inTauri() ? (isMac ? '⌘T' : 'Ctrl+T') : isMac ? '⌥T' : 'Alt+T'
  const keyClose = inTauri() && !isMac ? 'Ctrl+W' : isMac ? '⌥W' : 'Alt+W'

  return (
    <div className="fs-tabs-host">
      <div
        className="fs-tabbar"
        role="tablist"
        aria-label="Open projects"
        data-testid="tabbar"
        onDoubleClick={(e: MouseEvent) => {
          if (e.target === e.currentTarget) newTab()
        }}
      >
        {tabs.map((t) => {
          const label = tabLabel(t)
          const on = t.id === active
          return (
            <div
              key={t.id}
              id={`fs-tab-${t.id}`}
              role="tab"
              className={`fs-tab${on ? ' is-active' : ''}${t.dirty ? ' is-dirty' : ''}`}
              aria-selected={on}
              aria-controls={`fs-tabpanel-${t.id}`}
              tabIndex={on ? 0 : -1}
              data-testid="tab"
              data-tab={t.id}
              title={`${label}${t.path ? `\n${t.path}` : ''}${t.dirty ? '\nChanges not saved to a file' : ''}`}
              draggable
              onDragStart={(e) => {
                dragFrom.current = t.id
                e.dataTransfer.effectAllowed = 'move'
              }}
              onDragOver={(e) => {
                if (dragFrom.current) e.preventDefault()
              }}
              onDrop={(e) => onDrop(e, t.id)}
              onMouseDown={(e) => {
                // middle click closes, as in a browser
                if (e.button === 1) {
                  e.preventDefault()
                  void closeTab(t.id)
                }
              }}
              onClick={() => activate(t.id)}
              onKeyDown={(e) => onTabKey(e, t.id)}
            >
              <span className="fs-tab-label">{label}</span>
              {t.dirty && (
                <span className="fs-tab-dot" role="img" aria-label="Changes not saved to a file" />
              )}
              <button
                type="button"
                className="fs-tab-close"
                tabIndex={-1}
                aria-label={`Close tab ${label}`}
                title={`Close tab (${keyClose})`}
                data-testid="tab-close"
                onClick={(e) => {
                  e.stopPropagation()
                  void closeTab(t.id)
                }}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          )
        })}
        <button
          type="button"
          className="fs-tab-new"
          aria-label="New tab"
          title={`New tab (${keyNew}): another project, side by side with this one`}
          data-testid="tab-new"
          onClick={() => newTab()}
        >
          <Plus size={15} aria-hidden="true" />
        </button>
        {note && (
          <output className="fs-tab-note" data-testid="tab-note">
            {note}
            <button type="button" aria-label="Dismiss" onClick={() => setNote(null)}>
              <X size={12} aria-hidden="true" />
            </button>
          </output>
        )}
      </div>
      <div className="fs-tabframes">
        {tabs.map((t) => {
          const on = t.id === active
          return (
            <div
              key={t.id}
              id={`fs-tabpanel-${t.id}`}
              role="tabpanel"
              aria-labelledby={`fs-tab-${t.id}`}
              className={`fs-tabpanel${on ? ' is-active' : ''}`}
              inert={!on}
            >
              <iframe
                ref={(el) => {
                  if (el) frames.current.set(t.id, el)
                }}
                src={tabSrc(t, base)}
                title={`FlowState: ${tabLabel(t)}`}
                data-testid="tab-frame"
                data-tab={t.id}
                allow="clipboard-read; clipboard-write; fullscreen"
                onLoad={() => {
                  if (t.id === activeRef.current) focusTab(t.id)
                }}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}
