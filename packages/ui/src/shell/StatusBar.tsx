import { useWorkspace } from '@flowstate/state'
import { useAtomValue } from 'jotai'
import { useEffect, useState } from 'react'
import { toastAtom } from './atoms'
import { useEngine } from './EngineProvider'

export function StatusBar() {
  const engine = useEngine()
  const [version, setVersion] = useState<string | null>(null)
  const doc = useWorkspace((s) => s.doc)
  const toast = useAtomValue(toastAtom)
  useEffect(() => {
    if (!engine) return
    let live = true
    void engine.engineVersion().then((v) => live && setVersion(v))
    return () => {
      live = false
    }
  }, [engine])
  const nSamples = doc.sampleOrder.length
  const nEvents = doc.sampleOrder.reduce((n, id) => n + (doc.samples[id]?.eventCount ?? 0), 0)
  return (
    <footer className="fs-status" aria-live="polite">
      <span className="fs-num">
        {nSamples} sample{nSamples === 1 ? '' : 's'} · {nEvents.toLocaleString()} events
      </span>
      <span className="fs-status-spacer" />
      {toast && (
        <span className="fs-toast" data-testid="toast" key={toast.id}>
          {toast.text}
        </span>
      )}
      <span data-testid="engine-status" className="fs-status-engine">
        {engine ? (
          version ? (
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
