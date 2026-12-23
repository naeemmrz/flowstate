import { useWorkspace } from '@flowstate/state'
import { useAtom, useAtomValue } from 'jotai'
import { ChevronUp } from 'lucide-react'
import { useEffect, useState } from 'react'
import { ClaudeChip } from '../claude/ClaudeChip'
import { commands, formatShortcut } from '../commands/registry'
import { useMenu } from '../design-system/components'
import { saveProject } from '../project/commands'
import { savePromptAtom } from '../project/dialogs'
import { projectName, useDirty, useProjectFile } from '../project/fileState'
import { cancelImport, useRuntime } from '../runtime'
import { lastAutosaveAtom } from './atoms'
import { useEngine } from './EngineProvider'
import { ResourceMeter } from './ResourceMeter'
import { APP_VERSION } from './version'

/** "Autosaved just now / 12 s ago / 3 min ago". */
export function autosaveText(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 5) return 'Autosaved just now'
  if (s < 60) return `Autosaved ${s} s ago`
  if (s < 3600) return `Autosaved ${Math.round(s / 60)} min ago`
  return `Autosaved ${Math.round(s / 3600)} h ago`
}

function AutosaveStatus() {
  const at = useAtomValue(lastAutosaveAtom)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (at === null) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 5000)
    return () => clearInterval(t)
  }, [at])
  if (at === null) return null
  return (
    <span className="fs-status-autosave" data-testid="autosave-status">
      {autosaveText(at, now)}
    </span>
  )
}

export function StatusBar() {
  const engine = useEngine()
  const [version, setVersion] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const doc = useWorkspace((s) => s.doc)
  const menu = useMenu()
  const dirty = useDirty()
  const file = useProjectFile((s) => s.file)
  const [savePrompt, setSavePrompt] = useAtom(savePromptAtom)
  const progress = useRuntime((s) => s.importProgress)
  const cancelling = useRuntime((s) => s.importCancel)
  const loading = useRuntime((s) => s.loading)
  useEffect(() => {
    if (!engine) return
    let live = true
    void engine
      .engineVersion()
      .then((v) => live && setVersion(v))
      .catch((e) => live && setFailure(e instanceof Error ? e.message : String(e)))
    return () => {
      live = false
    }
  }, [engine])
  const nSamples = doc.sampleOrder.length
  const nEvents = doc.sampleOrder.reduce((n, id) => n + (doc.samples[id]?.nEvents ?? 0), 0)
  return (
    <footer className="fs-status">
      <span className="fs-status-projectwrap">
        <button
          type="button"
          className="fs-status-project"
          data-testid="project-name"
          data-dirty={dirty}
          title={
            file
              ? (file.path ??
                (file.handle
                  ? file.name
                  : `${file.name}: saved as a download, not linked to a file`))
              : 'Not saved to a file yet. Click for the project menu'
          }
          {...menu.buttonProps}
          onClick={() => menu.setOpen((o) => !o)}
        >
          {dirty && (
            <span className="fs-dot fs-dot-dirty" role="img" aria-label="Unsaved changes" />
          )}
          <span className="fs-status-pname">{projectName(file, doc)}</span>
          <ChevronUp size={12} aria-hidden="true" />
        </button>
        {file && !dirty && (
          <span className="fs-status-saved" data-testid="save-state">
            saved
          </span>
        )}
        {menu.open && (
          // biome-ignore lint/a11y/useAriaPropsSupportedByRole: menuProps sets role="menu"
          <div className="fs-status-menu" {...menu.menuProps} aria-label="Project">
            {(
              [
                ['project.new', 'New project'],
                ['project.open', 'Open project…'],
                ['project.recent', 'Open recent…'],
                ['project.save', 'Save project'],
                ['project.saveAs', 'Save project as…'],
              ] as const
            ).map(([id, label]) => {
              const chord = commands.get(id)?.shortcut
              return (
                <button
                  key={id}
                  type="button"
                  role="menuitem"
                  aria-label={label}
                  onClick={() => {
                    menu.close(false)
                    void commands.get(id)?.run()
                  }}
                >
                  {label}
                  {chord && <kbd className="fs-status-kbd">{formatShortcut(chord)}</kbd>}
                </button>
              )
            })}
          </div>
        )}
      </span>
      {progress && (
        <span className="fs-status-prompt" data-testid="import-status" aria-live="polite">
          <span className="fs-dot fs-dot-busy" />
          <span className="fs-status-ptext">
            {cancelling
              ? `Stopping after ${progress.name}…`
              : `Importing ${progress.index} of ${progress.total}: ${progress.name}`}
          </span>
          {!cancelling && progress.index < progress.total && (
            <button type="button" className="fs-status-btn" onClick={cancelImport}>
              Cancel
            </button>
          )}
        </span>
      )}
      {loading && !progress && (
        <span className="fs-status-prompt" data-testid="load-status" aria-live="polite">
          <span className="fs-dot fs-dot-busy" />
          <span className="fs-status-ptext">
            Loading {loading.name}
            {loading.total > 1 ? ` (${loading.index} of ${loading.total})` : ''}…
            {loading.fraction > 0 ? ` ${Math.round(loading.fraction * 100)}%` : ''}
          </span>
        </span>
      )}
      {savePrompt && (
        <span className="fs-status-prompt" data-testid="save-prompt">
          <span className="fs-status-hint">Keep this project in a file:</span>
          <button type="button" className="fs-status-btn" onClick={() => void saveProject(true)}>
            Save project…
          </button>
          <button
            type="button"
            className="fs-status-btn"
            aria-label="Dismiss"
            onClick={() => setSavePrompt(false)}
          >
            ×
          </button>
        </span>
      )}
      <span className="fs-num fs-status-counts">
        {nSamples} sample{nSamples === 1 ? '' : 's'} ·{' '}
        {`${nEvents.toLocaleString()} event${nEvents === 1 ? '' : 's'}`}
      </span>
      <span className="fs-status-spacer" />
      <ClaudeChip />
      <ResourceMeter />
      <AutosaveStatus />
      <span
        data-testid="engine-status"
        className="fs-status-engine"
        data-tip="The analysis engine: it reads the files and computes plots and statistics on this computer (nothing is uploaded)"
      >
        {engine ? (
          failure ? (
            <>
              <span className="fs-dot" style={{ background: 'var(--fs-danger, #c0392b)' }} /> engine
              failed: {failure}
            </>
          ) : version ? (
            <>
              <span className="fs-dot fs-dot-ok" /> {engine.kind} engine v
              {APP_VERSION === 'dev' ? version : APP_VERSION}
            </>
          ) : (
            <>
              <span className="fs-dot fs-dot-busy" /> starting {engine.kind} engine…
            </>
          )
        ) : (
          <>
            <span className="fs-dot fs-dot-busy" /> booting…
          </>
        )}
      </span>
    </footer>
  )
}
