import type { Engine } from '@flowstate/engine'
import { createContext, type ReactNode, useContext } from 'react'

const EngineCtx = createContext<Engine | null>(null)

export function EngineProvider({
  engine,
  children,
}: {
  engine: Engine | null
  children: ReactNode
}) {
  return <EngineCtx.Provider value={engine}>{children}</EngineCtx.Provider>
}

/** `null` while the engine is booting; views must render a sensible state without it. */
export function useEngine(): Engine | null {
  return useContext(EngineCtx)
}
