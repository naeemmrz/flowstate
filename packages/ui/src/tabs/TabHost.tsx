import { ChevronDown, Plus, X } from 'lucide-react'
import {
  type CSSProperties,
  type DragEvent,
  type MouseEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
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
  firstSample?: string | undefined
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
  open: string | null = null,
): { tabs: HostTab[]; active: string } {
  // a window opened for a tab moved out of another window: that project, alone
  if (open) {
    const id = newTabId()
    return { tabs: [{ id, doc: open }], active: id }
  }
  if (session) {
    const tabs: HostTab[] = session.tabs.map((t) => ({ ...t }))
    const active = tabs.some((t) => t.id === session.active) ? session.active : tabs[0]?.id
    // a reload is a start too: the tab in front asks "Welcome back" when Settings say "Ask me"
    const front = tabs.find((t) => t.id === active)
    if (front) front.start = true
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

/**
 * Label in the tab bar: the project's name; a project never saved to a file goes by its first
 * sample (and how many more), so several such tabs can be told apart.
 */
export function tabLabel(t: HostTab): string {
  if (t.name === undefined) return 'Loading…'
  const untitled = !t.path && /^untitled$/i.test(t.name)
  if (untitled && !t.samples) return 'New tab'
  if (untitled && t.firstSample)
    return t.samples && t.samples > 1 ? `${t.firstSample} +${t.samples - 1}` : t.firstSample
  return t.name
}

/** A tab's full width, and the least it shrinks to before the bar scrolls (px). */
export const TAB_WIDTH = 200
export const TAB_MIN_WIDTH = 120
/** Space between tabs (px, tabs.css). */
export const TAB_GAP = 2

/**
 * Tab width for `n` tabs in a bar `width` px wide: the full width while they fit, then narrower
 * (down to the minimum) as in a browser, then just enough that a whole number of tabs (`fit`)
 * fills the bar exactly, so a scrolled bar never shows part of a tab at either edge.
 */
export function tabWidths(width: number, n: number): { per: number; fit: number } {
  if (n < 1 || width <= 0) return { per: TAB_WIDTH, fit: Math.max(n, 1) }
  const span = (per: number, k: number) => k * (per + TAB_GAP) - TAB_GAP
  if (span(TAB_WIDTH, n) <= width) return { per: TAB_WIDTH, fit: n }
  const shrunk = (width + TAB_GAP) / n - TAB_GAP
  if (shrunk >= TAB_MIN_WIDTH) return { per: shrunk, fit: n }
  const fit = Math.max(1, Math.floor((width + TAB_GAP) / (TAB_MIN_WIDTH + TAB_GAP)))
  return { per: (width + TAB_GAP) / fit - TAB_GAP, fit }
}

/**
 * Where a menu opens for the tab it belongs to: directly under it and left-aligned with it; when
 * that would run past the window's right edge, right-aligned with the tab instead.
 */
export function menuPlacement(
  tab: { left: number; right: number; bottom: number },
  menuWidth: number,
  windowWidth: number,
  margin = 8,
): { left: number; top: number } {
  const left =
    tab.left + menuWidth <= windowWidth - margin
      ? tab.left
      : Math.max(margin, Math.min(tab.right, windowWidth - margin) - menuWidth)
  return { left, top: tab.bottom }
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
      const q = new URLSearchParams(window.location.search)
      const open = q.get('open')
      // the window's own tabs are remembered from here on: a reload must not reopen the moved tab
      if (open) {
        q.delete('open')
        const rest = q.toString()
        history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}`)
      }
      const session = open ? null : read(() => sessionStorage, SESSION_KEY)
      const saved = primary && !open ? read(() => localStorage, SAVED_KEY) : null
      setBoot({ ...initialTabs(session, saved, primary && !open, open), primary: primary && !open })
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
  // a note says its piece and goes
  useEffect(() => {
    if (!note) return
    const t = setTimeout(() => setNote(null), 8000)
    return () => clearTimeout(t)
  }, [note])
  /** A tab asking about its unsaved changes before it closes: the bar waits for the answer. */
  const [asking, setAsking] = useState<string | null>(null)
  const askingRef = useRef(asking)
  askingRef.current = asking
  /**
   * Tab width for the bar's width, and whether more tabs lie beyond its left or right edge (the
   * bar then scrolls, fades at that edge and offers a list of all tabs).
   */
  const [fit, setFit] = useState<{ per: number; fit: number; left: boolean; right: boolean }>({
    per: TAB_WIDTH,
    fit: 1,
    left: false,
    right: false,
  })
  const overflow = fit.fit < tabs.length
  const listRef = useRef<HTMLDivElement>(null)
  /** The list of all tabs is open (from the button beside +). */
  const [allOpen, setAllOpen] = useState(false)
  const allRef = useRef<HTMLButtonElement>(null)
  /** Focus goes to this tab in the bar (keyboard closing) instead of into the app. */
  const barFocus = useRef<string | null>(null)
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
  /** Right-click (or the menu key) on a tab: the menu opens under that tab. */
  const [menu, setMenu] = useState<{ id: string; anchor: TabAnchor } | null>(null)

  // ---------- persistence ----------
  useEffect(() => {
    const keep = (t: HostTab) => ({
      id: t.id,
      ...(t.fresh ? { fresh: true } : {}),
      ...(t.doc ? { doc: t.doc } : {}),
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
    // at once, so quickly repeated Alt+Page Up/Down each move one tab further
    activeRef.current = id
    setActive(id)
  }, [])

  const newTab = useCallback(
    (extra: Partial<HostTab> = {}): string => {
      const id = newTabId()
      setTabs((ts) => {
        if (ts.length >= MAX_TABS)
          setNote(`${ts.length + 1} tabs open, each holding its data in memory: close unused ones.`)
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
      setAsking(id)
      return new Promise<boolean>((resolve) => {
        closing.current.set(n, (ok) => {
          setAsking(null)
          resolve(ok)
        })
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

  /** Close this window (its last tab is gone). False when the page cannot close its own window. */
  const closeWindow = useCallback(async (): Promise<boolean> => {
    if (inTauri()) {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window')
        await getCurrentWindow().destroy()
        return true
      } catch {
        return false
      }
    }
    window.close()
    // still here a moment later: the browser kept the window (it was not opened by FlowState)
    await new Promise((r) => setTimeout(r, 200))
    return false
  }, [])

  /**
   * Close a tab (asking first when it has unsaved changes). `fromBar`: closed from the tab bar's
   * keyboard, where focus stays (on the next tab, or on this one when the close is cancelled).
   */
  const closeTab = useCallback(
    async (id: string, fromBar = false) => {
      if (askingRef.current) return
      // a tab with unsaved changes comes to the front to ask; others close where they are
      const before = activeRef.current
      if (tabsRef.current.find((t) => t.id === id)?.dirty) activate(id)
      if (!(await askClose(id))) {
        if (fromBar) {
          barFocus.current = id
          setActive(id)
          document.getElementById(`fs-tab-${id}`)?.focus()
        } else if (before !== id) activate(before)
        return
      }
      const wasFront = id === activeRef.current
      const after = nextAfterClose(tabsRef.current, id)
      setTabs((ts) => ts.filter((t) => t.id !== id))
      drop(id)
      // the last tab closed: the window closes, as in a browser; a browser tab FlowState did not
      // open cannot be closed by a page, so that one starts again with an empty tab
      if (!after) void closeWindow().then((gone) => !gone && newTab())
      else if (fromBar) {
        barFocus.current = after
        setActive(after)
      } else if (wasFront) activate(after)
    },
    [activate, askClose, closeWindow, drop, newTab],
  )

  // keyboard closing from the bar: focus the tab left in front, in the bar
  useEffect(() => {
    const id = barFocus.current
    if (!id || id !== active) return
    barFocus.current = null
    document.getElementById(`fs-tab-${id}`)?.focus()
  })

  /** Tab width for the bar as it is now, and which edges have tabs beyond them. */
  const measure = useCallback(() => {
    const el = listRef.current
    if (!el) return
    const pad = parseFloat(getComputedStyle(el).paddingLeft) || 0
    const w = tabWidths(el.clientWidth - 2 * pad, tabsRef.current.length)
    const x = el.scrollLeft
    const next = { ...w, left: x > 1, right: x + el.clientWidth < el.scrollWidth - 1 }
    setFit((cur) =>
      cur.per === next.per &&
      cur.fit === next.fit &&
      cur.left === next.left &&
      cur.right === next.right
        ? cur
        : next,
    )
  }, [])

  // the tab in front is always wholly in view in the bar (also after tabs are added, removed or
  // resized): the bar scrolls by whole tabs, so it lands on a tab boundary
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-runs when the tabs or their width change
  useLayoutEffect(() => {
    const el = listRef.current
    const tab = document.getElementById(`fs-tab-${active}`)
    if (!el || !tab) return
    const pad = parseFloat(getComputedStyle(el).paddingLeft) || 0
    const left = tab.offsetLeft - pad
    const view = el.clientWidth - 2 * pad
    if (left < el.scrollLeft) el.scrollLeft = left
    else if (left + tab.offsetWidth > el.scrollLeft + view)
      el.scrollLeft = left + tab.offsetWidth - view
    measure()
  }, [active, tabs.length, fit.per])

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measures when the number of tabs changes
  useLayoutEffect(() => {
    const el = listRef.current
    if (!el) return
    measure()
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    ro?.observe(el)
    el.addEventListener('scroll', measure, { passive: true })
    return () => {
      ro?.disconnect()
      el.removeEventListener('scroll', measure)
    }
  }, [tabs.length])

  /** Open a window on a project: a Tauri window on the desktop, a browser window on the web. */
  const openWindow = useCallback(
    async (docId: string, reserved: Window | null): Promise<boolean> => {
      const path = `${base}?open=${encodeURIComponent(docId)}`
      if (inTauri()) {
        try {
          const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow')
          const label = `win-${newTabId()}`
          const w = new WebviewWindow(label, {
            url: path,
            title: 'FlowState',
            width: 1440,
            height: 900,
            minWidth: 1024,
            minHeight: 600,
            dragDropEnabled: false,
          })
          return await new Promise<boolean>((resolve) => {
            void w.once('tauri://created', () => resolve(true))
            void w.once('tauri://error', () => resolve(false))
          })
        } catch {
          return false
        }
      }
      if (!reserved) return false
      reserved.location.href = path
      return true
    },
    [base],
  )

  /**
   * Move a tab to a window of its own: the project is saved as it is (unsaved changes included, no
   * question), the tab leaves this window and the new window opens on that project.
   */
  const detachTab = useCallback(
    async (id: string) => {
      const t = tabsRef.current.find((x) => x.id === id)
      if (!t?.docId || !ready.current.has(id) || askingRef.current) return
      // the only tab already is a window of its own; moving it would leave an empty one behind
      if (tabsRef.current.length < 2) {
        setNote('This is the only tab in this window, so it already has a window of its own.')
        return
      }
      // a browser only allows a window to open straight from a click or key: reserve it now
      const reserved = inTauri() ? null : window.open('', '_blank')
      if (!inTauri() && !reserved) {
        setNote('Your browser blocked the new window: allow pop-ups for this site and try again.')
        return
      }
      const n = nonce.current++
      const flushed = await new Promise<boolean>((resolve) => {
        closing.current.set(n, resolve)
        send(id, { fs: 'tabs', type: 'release', nonce: n })
      })
      if (!flushed || !(await openWindow(t.docId, reserved))) {
        reserved?.close()
        if (flushed) setNote('The new window could not be opened.')
        return
      }
      const after = nextAfterClose(tabsRef.current, id)
      const wasFront = id === activeRef.current
      setTabs((ts) => ts.filter((x) => x.id !== id))
      drop(id)
      if (after && wasFront) activate(after)
    },
    [activate, drop, openWindow, send],
  )

  const runCommand = useCallback(
    (command: TabCommand, index?: number) => {
      // a tab is asking whether to save before it closes: nothing else happens until it is answered
      if (askingRef.current) return
      const ts = tabsRef.current
      const i = ts.findIndex((t) => t.id === activeRef.current)
      if (command === 'new') newTab()
      else if (command === 'close') void closeTab(activeRef.current)
      else if (command === 'next' || command === 'prev') {
        const n = ts.length
        const t = ts[(i + (command === 'next' ? 1 : n - 1)) % n]
        if (t) activate(t.id)
      } else if (command === 'detach') {
        void detachTab(activeRef.current)
      } else if (command === 'focus-bar') {
        document.getElementById(`fs-tab-${activeRef.current}`)?.focus()
      } else if (command === 'goto' && index !== undefined) {
        // Ctrl+9 is the last tab, as in browsers
        const t = index === 8 ? ts[ts.length - 1] : ts[index]
        if (t) activate(t.id)
      }
    },
    [activate, closeTab, detachTab, newTab],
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
                  firstSample: m.firstSample,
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
      if (hit) {
        e.preventDefault()
        runCommand(hit.command, hit.index)
        return
      }
      // Help keys pressed on the bar (? and F1) open Help in the tab in front
      if ((e.key === '?' || e.key === 'F1') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const f = frames.current.get(activeRef.current)
        const w = f?.contentWindow as (Window & typeof globalThis) | null | undefined
        if (!f || !w) return
        e.preventDefault()
        focusFrame(f)
        w.dispatchEvent(
          new w.KeyboardEvent('keydown', { key: e.key, shiftKey: e.shiftKey, cancelable: true }),
        )
      }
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
  const title =
    front?.name === undefined
      ? 'FlowState'
      : `${front.dirty ? '• ' : ''}${tabLabel(front)} — FlowState`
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
      // files from a second launch and the launch file belong to the first window only
      if (getCurrentWindow().label !== 'main') return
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
    else if (e.key === 'Delete') void closeTab(id, true)
    else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))
      setMenu({ id, anchor: anchorOf(e.currentTarget as HTMLElement) })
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
      <div className="fs-tabbar" data-testid="tabbar" inert={asking !== null}>
        <div
          className="fs-tablist-wrap"
          data-testid="tablist-wrap"
          data-left={fit.left || undefined}
          data-right={fit.right || undefined}
          style={{ '--fs-tab-w': `${fit.per}px`, '--fs-tab-n': tabs.length } as CSSProperties}
        >
          <div
            ref={listRef}
            className="fs-tablist"
            role="tablist"
            aria-label="Open projects"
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
                  aria-labelledby={`fs-tablabel-${t.id}`}
                  aria-describedby={t.dirty ? `fs-tabdot-${t.id}` : undefined}
                  aria-keyshortcuts="Delete"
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
                  onDragEnd={(e) => {
                    dragFrom.current = null
                    // dropped away from the bar (outside it or the window): a window of its own
                    if (
                      e.dataTransfer.dropEffect === 'none' &&
                      (e.clientY > 80 ||
                        e.clientY < -8 ||
                        e.clientX < -8 ||
                        e.clientX > window.innerWidth + 8)
                    )
                      void detachTab(t.id)
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    setMenu({ id: t.id, anchor: anchorOf(e.currentTarget) })
                  }}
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
                  <span className="fs-tab-label" id={`fs-tablabel-${t.id}`}>
                    {label}
                  </span>
                  {t.dirty && (
                    <span className="fs-tab-dot" id={`fs-tabdot-${t.id}`}>
                      <span className="fs-sr-only">Changes not saved to a file</span>
                    </span>
                  )}
                  <button
                    type="button"
                    className="fs-tab-close"
                    tabIndex={-1}
                    aria-label={`Close tab ${label}`}
                    title={`Close tab (${keyClose}, or Delete in the tab bar)`}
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
          </div>
        </div>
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
        {overflow && (
          <button
            ref={allRef}
            type="button"
            className="fs-tab-all"
            aria-label={`All tabs (${tabs.length})`}
            aria-haspopup="menu"
            aria-expanded={allOpen}
            title="All tabs: pick one to bring it to the front"
            data-testid="tab-all"
            onClick={() => setAllOpen((o) => !o)}
          >
            <span className="fs-num">{tabs.length}</span>
            <ChevronDown size={13} aria-hidden="true" />
          </button>
        )}
        {note && (
          <output className="fs-tab-note" data-testid="tab-note">
            <span className="fs-tab-note-text" title={note}>
              {note}
            </span>
            <button type="button" aria-label="Dismiss" onClick={() => setNote(null)}>
              <X size={12} aria-hidden="true" />
            </button>
          </output>
        )}
      </div>
      {menu && (
        <BarMenu
          anchor={menu.anchor}
          label="Tab"
          items={[
            ...(tabs.length > 1 && tabs.find((t) => t.id === menu.id)?.docId
              ? [
                  {
                    id: 'tab-move-window',
                    label: 'Move to new window',
                    run: () => void detachTab(menu.id),
                  },
                ]
              : []),
            { id: 'tab-menu-close', label: 'Close tab', run: () => void closeTab(menu.id) },
          ]}
          onDismiss={() => {
            setMenu(null)
            document.getElementById(`fs-tab-${menu.id}`)?.focus()
          }}
          onDone={() => setMenu(null)}
        />
      )}
      {allOpen && allRef.current && (
        <BarMenu
          anchor={anchorOf(allRef.current)}
          label="All tabs"
          testId="tab-all-menu"
          items={tabs.map((t, i) => ({
            id: `tab-all-${t.id}`,
            label: `${i + 1}. ${tabLabel(t)}${t.dirty ? ' •' : ''}`,
            current: t.id === active,
            run: () => activate(t.id),
          }))}
          onDismiss={() => {
            setAllOpen(false)
            allRef.current?.focus()
          }}
          onDone={() => setAllOpen(false)}
        />
      )}
      <div className="fs-tabframes">
        {tabs.map((t) => {
          const on = t.id === active
          return (
            <div
              key={t.id}
              id={`fs-tabpanel-${t.id}`}
              role="tabpanel"
              aria-labelledby={`fs-tablabel-${t.id}`}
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

/** A tab's box on screen: where its menu opens. */
type TabAnchor = { left: number; right: number; bottom: number }
const anchorOf = (el: HTMLElement): TabAnchor => {
  const r = el.getBoundingClientRect()
  return { left: r.left, right: r.right, bottom: r.bottom }
}

interface BarMenuItem {
  id: string
  label: string
  run: () => void
  /** The item that is the case now (the tab in front in the list of all tabs). */
  current?: boolean
}

/**
 * A menu under a tab or button of the bar (the tab's context menu; the list of all tabs): left-
 * aligned with it, or right-aligned when it would run out of the window.
 */
function BarMenu({
  anchor,
  label,
  items,
  testId,
  onDismiss,
  onDone,
}: {
  anchor: TabAnchor
  label: string
  items: BarMenuItem[]
  testId?: string
  /** Closed without choosing (Escape): focus goes back to where the menu came from. */
  onDismiss: () => void
  onDone: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const w = ref.current?.offsetWidth ?? 0
    setPos(menuPlacement(anchor, w, window.innerWidth))
  }, [anchor])
  // placed: the front tab's row is scrolled into view in a list taller than the window
  useLayoutEffect(() => {
    if (!pos) return
    const at = ref.current?.querySelector<HTMLElement>('button[aria-checked="true"]')
    at?.scrollIntoView({ block: 'nearest' })
    at?.focus({ preventScroll: true })
  }, [pos])
  useEffect(() => {
    const el = ref.current
    const focusAt = el?.querySelector<HTMLElement>('button[aria-checked="true"]')
    ;(focusAt ?? el?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus()
    const down = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onDone()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss()
    }
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('keydown', key)
    }
  }, [onDone, onDismiss])
  const radio = items.some((it) => it.current !== undefined)
  return (
    <div
      ref={ref}
      className="fs-tab-menu"
      role="menu"
      aria-label={label}
      data-testid={testId}
      style={
        pos
          ? // ends 8 px above the window's foot and scrolls inside (150 % zoom, many tabs)
            { left: pos.left, top: pos.top, maxHeight: `calc(100vh - ${pos.top + 8}px)` }
          : { left: 0, top: 0, visibility: 'hidden' }
      }
      onKeyDown={(e) => {
        const bs = [...(ref.current?.querySelectorAll<HTMLElement>('button') ?? [])]
        const i = bs.indexOf(document.activeElement as HTMLElement)
        if (e.key === 'ArrowDown') bs[(i + 1) % bs.length]?.focus()
        else if (e.key === 'ArrowUp') bs[(i - 1 + bs.length) % bs.length]?.focus()
        else if (e.key === 'Home') bs[0]?.focus()
        else if (e.key === 'End') bs.at(-1)?.focus()
        else return
        e.preventDefault()
      }}
    >
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          {...(radio
            ? { role: 'menuitemradio' as const, 'aria-checked': !!it.current }
            : { role: 'menuitem' as const })}
          data-testid={it.id}
          title={it.label}
          onClick={() => {
            onDone()
            it.run()
          }}
        >
          {it.label}
        </button>
      ))}
    </div>
  )
}
