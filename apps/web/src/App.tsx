import type { Engine } from '@flowstate/engine'
import { createEngine } from '@flowstate/engine'
import { AppShell, CrashBoundary, EngineProvider, tabId } from '@flowstate/ui'
import { useEffect, useState } from 'react'

export function App() {
  const [engine, setEngine] = useState<Engine | null>(null)
  useEffect(() => {
    let e: Engine | null = null
    // each of FlowState's tabs has its own engine state on the desktop
    const session = tabId()
    void createEngine(session ? { session } : {}).then((eng) => {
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
