import type {
  CompSpec,
  Dim,
  Gate,
  ParamInfo,
  Shape,
  StatName,
  TransformSpec,
} from '@flowstate/schemas'
import { v7 as uuidv7 } from 'uuid'

export const newId = (): string => uuidv7()
export const DEFAULT_GROUP_ID = 'all-samples'

export type PlotKind = 'density' | 'contour' | 'dot' | 'histogram'

/** Axes and style remembered per population (FlowJo: the plot you see when you open that population). */
export interface PlotView {
  x: Dim
  y: Dim | null
  kind: PlotKind
  xRange: [number, number] | null
  yRange: [number, number] | null
}

export interface GateDoc extends Gate {
  color?: string
  /** Quadrant gates created together share a quad id so their split lines move together. */
  quadId?: string
}

export interface GroupDoc {
  id: string
  name: string
  gates: Record<string, GateDoc>
  gateOrder: string[]
  views: Record<string, PlotView>
  /** Per-sample geometry that overrides the group gate (FlowJo "tailored" gates). */
  tailored: Record<string, Record<string, Shape>>
}

export interface SampleDoc {
  id: string
  name: string
  nEvents: number
  params: ParamInfo[]
  keywords: Record<string, string>
  spillover: CompSpec | null
  /** Key of the stored FCS bytes in the project store (never the bytes themselves). */
  fcsKey: string
  groupId: string
  compensationId: string | null
  transforms: Record<string, TransformSpec>
  tags: Record<string, string>
}

export interface CompDoc {
  id: string
  name: string
  spec: CompSpec
  origin: 'acquisition' | 'manual' | 'controls' | 'import'
}

export interface TableColumn {
  id: string
  /** Gate id, or null for all events. */
  population: string | null
  stat: StatName | 'percent_parent' | 'percent_total'
  param: string | null
  label: string
}
export interface TableDoc {
  id: string
  name: string
  groupId: string
  columns: TableColumn[]
}

/**
 * The saved document. Everything here is persisted; ephemeral UI state lives in Jotai atoms.
 * Entities are addressed by UUIDv7 and referenced by id, never by index (CRDT-ready).
 */
export interface WorkspaceDoc {
  schemaVersion: 2
  id: string
  name: string
  rev: number
  samples: Record<string, SampleDoc>
  sampleOrder: string[]
  groups: Record<string, GroupDoc>
  groupOrder: string[]
  compensations: Record<string, CompDoc>
  compensationOrder: string[]
  /** Workspace-level transform per parameter name; sample overrides win. */
  transformDefaults: Record<string, TransformSpec>
  tables: Record<string, TableDoc>
  tableOrder: string[]
}

export function newGroup(id: string, name: string): GroupDoc {
  return { id, name, gates: {}, gateOrder: [], views: {}, tailored: {} }
}

export function newWorkspace(name = 'Untitled'): WorkspaceDoc {
  return {
    schemaVersion: 2,
    id: uuidv7(),
    name,
    rev: 0,
    samples: {},
    sampleOrder: [],
    groups: { [DEFAULT_GROUP_ID]: newGroup(DEFAULT_GROUP_ID, 'All Samples') },
    groupOrder: [DEFAULT_GROUP_ID],
    compensations: {},
    compensationOrder: [],
    transformDefaults: {},
    tables: {},
    tableOrder: [],
  }
}
