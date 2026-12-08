import type { Engine } from '@flowstate/engine'
import { createEngine } from '@flowstate/engine'
import { AppShell, CrashBoundary, EngineProvider, tabId, toastAtom } from '@flowstate/ui'
import { getDefaultStore } from 'jotai'
import { useEffect, useState } from 'react'

export function App() {
  const [engine, setEngine] = useState<Engine | null>(null)
  useEffect(() => {
    let e: Engine | null = null
    // each of FlowState's tabs has its own engine state on the desktop
    const session = tabId()
    // the desktop app said it fell back to the built-in engine: say so, not just in the status bar
    const onFallback = (text: string) =>
      getDefaultStore().set(toastAtom, { id: Date.now(), text, ttl: 15_000 })
    void createEngine(session ? { session, onFallback } : { onFallback }).then((eng) => {
      e = eng
      setEngine(eng)
    })
    return () => e?.dispose()
  }, [])
  return (
    <EngineProvider engine={engine}>
      <CrashBoundary>
        <AppShell />
      </CrashBoundary>
    </EngineProvider>
  )
}
