import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { inTauri } from '../project/download'
import { safeStorage } from '../shell/settings'
import { normalCode } from './hmac'

/** What the user can let Claude Code do. */
export type ClaudeAccess = 'off' | 'read' | 'edit'

const CODE_KEY = 'flowstate.claudeCode'

/**
 * The connection code typed into the browser version. It is kept apart from the settings, so a
 * reset turns access off without losing the code.
 */
export const useTypedCode = create<{ code: string; setCode: (code: string) => void }>()(
  persist((set) => ({ code: '', setCode: (code) => set({ code }) }), {
    name: CODE_KEY,
    storage: safeStorage,
    partialize: ({ code }) => ({ code }) as never,
  }),
)

/** Follow a code typed in another tab. */
export function onCodeStorage(e: StorageEvent): void {
  if (e.key === CODE_KEY) void useTypedCode.persist.rehydrate()
}

export const isWholeCode = (code: string): boolean => normalCode(code).length === 24

export interface DesktopSetup {
  code: string
  /** Full path of the running app, which is also the bridge. */
  exe: string
}

/** The desktop app reads the code itself (it is on the same computer as the bridge). */
export async function desktopSetup(): Promise<DesktopSetup | null> {
  if (!inTauri()) return null
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<DesktopSetup>('claude_setup')
}

/** The line that registers the bridge with Claude Code. */
export const addCommand = (exe: string | null): string =>
  exe
    ? `claude mcp add --scope user flowstate -- "${exe}" --mcp`
    : 'claude mcp add --scope user flowstate -- <path to flowstate-mcp>'
