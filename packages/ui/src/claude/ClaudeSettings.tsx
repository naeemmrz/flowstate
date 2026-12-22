import { inTauri } from '../project/download'
import { useSettings } from '../shell/settings'
import { REPO_URL } from '../shell/version'
import { ClaudePrograms } from './ClaudePrograms'
import { useLinkStatus } from './link'
import { type ClaudeAccess, isWholeCode, useTypedCode } from './setup'

const ACCESS: readonly (readonly [ClaudeAccess, string])[] = [
  ['off', 'Off'],
  ['read', 'Read only'],
  ['edit', 'Read and edit'],
]
const GUIDE = `${REPO_URL}/blob/main/docs/guide/claude.md`

/** Settings > Claude: what it may do, and how to connect it. */
export function ClaudeSettings() {
  const access = useSettings((s) => s.claude)
  const set = useSettings((s) => s.set)
  const { connected, problem } = useLinkStatus()
  const { code, setCode } = useTypedCode()
  const desktop = inTauri()
  const on = access !== 'off'

  const status = connected
    ? 'Connected'
    : problem
      ? problem
      : !desktop && !isWholeCode(code)
        ? 'Enter the connection code below'
        : 'Waiting for Claude'

  return (
    <section aria-labelledby="set-claude">
      <h3 id="set-claude">Claude</h3>
      <div className="fs-set-row">
        <div>
          <div className="fs-set-label">Access for Claude</div>
          <div className="fs-set-hint" id="set-claude-hint">
            Lets Claude Desktop or Claude Code on this computer work in the open project. What it
            reads (sample names, keywords, statistics, pictures of plots) is sent to Anthropic.
            Leave this off for data that must not leave this computer.
          </div>
        </div>
        <div className="fs-set-control">
          <fieldset
            className="fs-seg"
            aria-label="Access for Claude"
            aria-describedby="set-claude-hint"
          >
            {ACCESS.map(([v, label]) => (
              <button
                type="button"
                key={v}
                aria-pressed={access === v}
                onClick={() => set({ claude: v })}
              >
                {label}
              </button>
            ))}
          </fieldset>
        </div>
      </div>
      {on && (
        <>
          <div className="fs-set-row">
            <div>
              <div className="fs-set-label">Connection</div>
              <div className="fs-set-hint">
                Every change Claude makes is one step to undo, marked “Claude:” in the history.{' '}
                <a href={GUIDE} target="_blank" rel="noreferrer">
                  Guide
                </a>
              </div>
            </div>
            <div className="fs-set-control" data-testid="claude-status" role="status">
              <span className={`fs-dot ${connected ? 'fs-dot-ok' : 'fs-dot-busy'}`} /> {status}
            </div>
          </div>
          {desktop && <ClaudePrograms />}
          {!desktop && (
            <div className="fs-set-row">
              <div>
                <div className="fs-set-label">Connection code</div>
                <div className="fs-set-hint" id="set-claude-code">
                  In the claude folder of the download, double-click connect-claude.bat (Windows) or
                  run <code>flowstate-mcp setup</code> (Linux). It adds FlowState to Claude and
                  prints this code.
                </div>
              </div>
              <div className="fs-set-control">
                <input
                  className="fsx-input fs-set-codefield"
                  aria-label="Connection code"
                  aria-describedby="set-claude-code"
                  placeholder="XXXXXX-XXXXXX-XXXXXX-XXXXXX"
                  spellCheck={false}
                  autoComplete="off"
                  value={code}
                  onChange={(e) => setCode(e.target.value.trim())}
                />
              </div>
            </div>
          )}
        </>
      )}
    </section>
  )
}
