import type { Engine } from '@flowstate/engine'
import { createEngine } from '@flowstate/engine'
import { AppShell, EngineProvider } from '@flowstate/ui'
import { useEffect, useState } from 'react'

export function App() {
  const [engine, setEngine] = useState<Engine | null>(null)
  useEffect(() => {
    let e: Engine | null = null
    void createEngine().then((eng) => {
      e = eng
      setEngine(eng)
    })
    return () => e?.dispose()
  }, [])
  return (
    <EngineProvider engine={engine}>
      <AppShell />
    </EngineProvider>
  )
}
