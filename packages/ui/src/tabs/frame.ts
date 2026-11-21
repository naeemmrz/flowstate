import type { FrameMessage } from './protocol'

/**
 * This page's tab id when it runs as one of FlowState's own tabs (an iframe with `?tab=<id>` inside
 * the tab host), else null.
 */
export function tabId(): string | null {
  if (typeof window === 'undefined' || window.parent === window) return null
  try {
    // only a same-origin parent is our tab host
    void window.parent.location.href
  } catch {
    return null
  }
  return new URLSearchParams(window.location.search).get('tab')
}

export const inTabFrame = (): boolean => tabId() !== null

export function postToHost(m: FrameMessage): void {
  if (!inTabFrame()) return
  window.parent.postMessage(m, window.location.origin)
}

type TauriInternals = {
  invoke: (cmd: string, payload?: unknown, options?: unknown) => Promise<unknown>
  [k: string]: unknown
}
type TauriWindow = Window & {
  __TAURI_INTERNALS__?: TauriInternals
  __TAURI_EVENT_PLUGIN_INTERNALS__?: unknown
}

const tag = (v: unknown) => Object.prototype.toString.call(v)

/** A value from the host page's realm made a native one of this page (binary data is copied). */
function localize(v: unknown): unknown {
  if (tag(v) === '[object ArrayBuffer]' && !(v instanceof ArrayBuffer))
    return new Uint8Array(v as ArrayBuffer).slice().buffer
  return v
}

/** Typed arrays nested in an object payload, as plain arrays (the host realm can't tell them). */
function portable(payload: unknown): unknown {
  if (payload === null || typeof payload !== 'object') return payload
  if (ArrayBuffer.isView(payload) || payload instanceof ArrayBuffer || Array.isArray(payload))
    return payload
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(payload as Record<string, unknown>))
    out[k] =
      v instanceof Uint8Array
        ? Array.from(v)
        : v instanceof ArrayBuffer
          ? Array.from(new Uint8Array(v))
          : v
  return out
}

/**
 * The desktop app injects its IPC bridge into the main page only, so a tab borrows the host's. Calls
 * run in the host page and come back to this one; binary results are copied into this page's realm
 * (plugin code checks `instanceof ArrayBuffer`). Call before anything uses `@tauri-apps/api`.
 */
export function borrowParentTauri(): void {
  if (!inTabFrame()) return
  const w = window as TauriWindow
  if (w.__TAURI_INTERNALS__) return
  const p = window.parent as TauriWindow
  const host = p.__TAURI_INTERNALS__
  if (!host) return
  const invoke = (cmd: string, payload?: unknown, options?: unknown) =>
    host.invoke(cmd, portable(payload), options).then(localize)
  w.__TAURI_INTERNALS__ = new Proxy(host, {
    get: (t, k) => (k === 'invoke' ? invoke : Reflect.get(t, k)),
  })
  if (p.__TAURI_EVENT_PLUGIN_INTERNALS__)
    w.__TAURI_EVENT_PLUGIN_INTERNALS__ = p.__TAURI_EVENT_PLUGIN_INTERNALS__
}
