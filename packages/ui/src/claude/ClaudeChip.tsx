import { useSetAtom } from 'jotai'
import { viewAtom } from '../shell/atoms'
import { useSettings } from '../shell/settings'
import { useLinkStatus } from './link'

const say = (tool: string) => tool.replaceAll('_', ' ')

/** Status bar: Claude Code is connected, and what it is doing now. */
export function ClaudeChip() {
  const access = useSettings((s) => s.claude)
  const { connected, running } = useLinkStatus()
  const setView = useSetAtom(viewAtom)
  if (access === 'off' || connected === 0) return null
  const now = running.at(-1)
  return (
    <button
      type="button"
      className="fs-status-btn fs-status-claude"
      data-testid="claude-chip"
      data-tip={`Claude Code can ${access === 'edit' ? 'read and change' : 'read'} this project. Click for its settings`}
      onClick={() => setView('settings')}
    >
      <span className={`fs-dot ${now ? 'fs-dot-busy' : 'fs-dot-ok'}`} />
      {now ? `Claude: ${say(now.name)}` : 'Claude connected'}
    </button>
  )
}
