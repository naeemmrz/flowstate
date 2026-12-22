import { useCallback, useEffect, useState } from 'react'
import { copyTextOrSave } from '../design-system/clipboard'
import {
  addCommand,
  addToClaude,
  type ClaudeClients,
  type DesktopSetup,
  desktopSetup,
} from './setup'

const PROGRAMS = [
  ['desktop', 'Claude Desktop'],
  ['code', 'Claude Code'],
] as const

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Desktop app: add FlowState to the Claude programs on this computer with a click. */
export function ClaudePrograms() {
  const [setup, setSetup] = useState<DesktopSetup | null>(null)
  const [busy, setBusy] = useState<keyof ClaudeClients | null>(null)
  const [note, setNote] = useState<Partial<Record<keyof ClaudeClients, string>>>({})

  const look = useCallback(() => {
    desktopSetup().then(setSetup, (e) => setNote({ desktop: messageOf(e) }))
  }, [])
  useEffect(() => {
    look()
    // Claude may have been installed, or have rewritten its settings, meanwhile
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [look])

  const change = async (id: keyof ClaudeClients, name: string, add: boolean) => {
    setBusy(id)
    try {
      const clients = await addToClaude(id, add)
      setSetup((s) => s && { ...s, clients })
      setNote((n) => ({
        ...n,
        [id]: add
          ? `Added. Quit ${name} completely, then start it again.`
          : `Removed. ${name} forgets FlowState the next time it starts.`,
      }))
    } catch (e) {
      setNote((n) => ({ ...n, [id]: messageOf(e) }))
    } finally {
      setBusy(null)
    }
  }

  return PROGRAMS.map(([id, name]) => {
    const c = setup?.clients[id]
    const hint =
      note[id] ??
      (!c
        ? 'Looking…'
        : !c.found
          ? 'Not found on this computer.'
          : c.added
            ? 'FlowState is added.'
            : 'Adds FlowState to its settings; everything else in them stays.')
    return (
      <div className="fs-set-row" key={id} data-testid={`claude-${id}`}>
        <div>
          <div className="fs-set-label">{name}</div>
          <div className="fs-set-hint" role="status">
            {hint}
          </div>
        </div>
        <div className="fs-set-control">
          {id === 'code' && c && !c.found && setup && (
            <button
              type="button"
              className="fsx-btn"
              data-tip="For a Claude Code that FlowState cannot find: run it in a terminal"
              onClick={() =>
                void copyTextOrSave(addCommand(setup.exe), { fileName: 'claude-command.txt' })
              }
            >
              Copy command
            </button>
          )}
          <button
            type="button"
            className="fsx-btn"
            aria-label={`${c?.added ? 'Remove from' : 'Connect'} ${name}`}
            disabled={!c?.found || busy !== null}
            onClick={() => void change(id, name, !c?.added)}
          >
            {busy === id ? 'Working…' : c?.added ? 'Remove' : 'Connect'}
          </button>
        </div>
      </div>
    )
  })
}
