import { v7 as uuidv7 } from 'uuid'

/**
 * The saved document. Everything here is persisted; ephemeral UI state lives in Jotai atoms.
 * Entities are addressed by UUIDv7 and referenced by id, never by index (CRDT-ready).
 */
export interface WorkspaceDoc {
  schemaVersion: 1
  id: string
  name: string
  rev: number
  samples: Record<string, SampleDoc>
  sampleOrder: string[]
}

export interface SampleDoc {
  id: string
  name: string
  eventCount: number
  parameterNames: string[]
  keywords: Record<string, string>
}

export function newWorkspace(name = 'Untitled'): WorkspaceDoc {
  return { schemaVersion: 1, id: uuidv7(), name, rev: 0, samples: {}, sampleOrder: [] }
}

export const newId = (): string => uuidv7()
