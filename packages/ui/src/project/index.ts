import { useEffect } from 'react'
import { ensureProjectCommands } from './commands'

export * from './commands'
export * from './download'

/** Mount from any view; the commands stay registered for the whole session. */
export function useProjectCommands(): void {
  useEffect(() => {
    ensureProjectCommands()
  }, [])
}
