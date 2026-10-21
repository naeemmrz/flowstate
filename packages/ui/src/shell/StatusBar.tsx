import { useWorkspace } from '@flowstate/state'
import { useAtom, useAtomValue } from 'jotai'
import { useEffect, useState } from 'react'
import { saveProject } from '../project/commands'
import { savePromptAtom } from '../project/dialogs'
import { projectName, useDirty, useProjectFile } from '../project/fileState'
import { cancelImport, useRuntime } from '../runtime'
import { toastAtom } from './atoms'
import { useEngine } from './EngineProvider'

export function StatusBar() {
  const engine = useEngine()
  const [version, setVersion] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const doc = useWorkspace((s) => s.doc)
  const toast = useAtomValue(toastAtom)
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
    <footer className="fs-status" aria-live="polite">
      <span
        className="fs-status-project"
        data-testid="project-name"
        data-dirty={dirty}
        title={file?.path ?? file?.name ?? 'Not saved to a file yet'}
      >
        {dirty && <span className="fs-dot fs-dot-dirty" role="img" aria-label="Unsaved changes" />}
        {projectName(file, doc)}
      </span>
      {progress && (
        <span className="fs-status-prompt" data-testid="import-status">
          <span className="fs-dot fs-dot-busy" />
          {cancelling
            ? `Stopping after ${progress.name}…`
            : `Importing ${progress.index} of ${progress.total}: ${progress.name}`}
          {!cancelling && progress.index < progress.total && (
            <button type="button" className="fs-status-btn" onClick={cancelImport}>
              Cancel
            </button>
          )}
        </span>
      )}
      {loading && !progress && (
        <span className="fs-status-prompt" data-testid="load-status">
          <span className="fs-dot fs-dot-busy" />
          Loading {loading.name}
          {loading.total > 1 ? ` (${loading.index} of ${loading.total})` : ''}…
          {loading.fraction > 0 ? ` ${Math.round(loading.fraction * 100)}%` : ''}
        </span>
      )}
      {savePrompt && (
        <span className="fs-status-prompt" data-testid="save-prompt">
          Keep this project in a file:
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
      <span className="fs-num">
        {nSamples} sample{nSamples === 1 ? '' : 's'} ·{' '}
        {`${nEvents.toLocaleString()} event${nEvents === 1 ? '' : 's'}`}
      </span>
      <span className="fs-status-spacer" />
      {toast && (
        <span className="fs-toast" data-testid="toast" key={toast.id}>
          {toast.text}
        </span>
      )}
      <span data-testid="engine-status" className="fs-status-engine">
        {engine ? (
          failure ? (
            <>
              <span className="fs-dot" style={{ background: 'var(--fs-danger, #c0392b)' }} /> engine
              failed: {failure}
            </>
          ) : version ? (
            <>
              <span className="fs-dot fs-dot-ok" /> {engine.kind} engine v{version}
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
