import type { CompSpec, Dim, ParamInfo, Shape, TransformSpec } from '@flowstate/schemas'
import { applyPatches, enablePatches, type Patch, produceWithPatches } from 'immer'
import {
  type ChartDoc,
  type CompDoc,
  DEFAULT_GROUP_ID,
  type DiffSettings,
  type GateDoc,
  type GroupRule,
  type LayoutDoc,
  type LayoutItem,
  type LayoutPageDoc,
  type LayoutTemplate,
  newGroup,
  type PlotView,
  type SampleDoc,
  type StepDoc,
  type TableDoc,
  type TableTemplate,
  type WorkspaceDoc,
} from './document'
import type { GroupTree } from './groupTree'
import {
  findByPath,
  gatePath,
  layoutWithPaths,
  pathText,
  syncAllPaths,
  tableWithPaths,
} from './popref'
import { descendants, freeSiblingName, populationPath, treeOrder } from './selectors'

enablePatches()

/** A rectangle with all four bounds finite as an equivalent 4-vertex polygon; `null` for anything else. */
export function rectToPolygon(shape: Shape): Shape | null {
  if (shape.kind !== 'rect') return null
  const [x0, x1] = shape.x
  const [y0, y1] = shape.y
  if (x0 === null || x1 === null || y0 === null || y1 === null) return null
  return {
    kind: 'polygon',
    points: [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ],
  }
}

/** Every mutation of the document is one of these. Serialisable, so the same log is undo, autosave, and later a CRDT op stream. */
export type Command =
  | { type: 'renameWorkspace'; name: string }
  | { type: 'setPdfAuthor'; author: string }
  /** Keyword and tag columns of the Workspace sample table (saved with the project). */
  | { type: 'setWsColumns'; columns: string[] }
  /** Differential analysis panel settings of a run (saved with the project). */
  | { type: 'setDiffSettings'; stepId: string; settings: DiffSettings }
  /** Remember gating presets used in this project (they are saved with it). */
  | { type: 'trackPresets'; ids: string[] }
  | {
      type: 'addSample'
      sample: SampleDoc
      /** Workspace transform defaults for parameters that have none yet (preferred transforms on import). */
      transformDefaults?: Record<string, TransformSpec>
    }
  | { type: 'removeSample'; id: string }
  | { type: 'renameSample'; id: string; name: string }
  | { type: 'setSampleTag'; id: string; key: string; value: string | null }
  | { type: 'addGroup'; id: string; name: string }
  | { type: 'renameGroup'; id: string; name: string }
  | { type: 'removeGroup'; id: string }
  /** Mark a group as compensation controls, or set / clear (null) its rule. */
  | { type: 'setGroupOptions'; id: string; controls?: boolean; rule?: GroupRule | null }
  | { type: 'moveSamples'; sampleIds: string[]; groupId: string }
  /**
   * Put a gate tree into a group: replace its gates (table columns follow by name path), or append
   * to them. `tailored` is merged; `moved` samples lose their per-sample geometry in `from`.
   */
  | {
      type: 'setGroupTree'
      groupId: string
      tree: GroupTree
      replace: boolean
      from?: { groupId: string; sampleIds: string[] }
    }
  | { type: 'addGate'; groupId: string; gate: GateDoc; view?: { popKey: string; view: PlotView } }
  | { type: 'addGates'; groupId: string; gates: GateDoc[] }
  | {
      type: 'updateGate'
      groupId: string
      gateId: string
      patch: {
        name?: string
        shape?: Shape
        color?: string
        dims?: Dim[]
        stepId?: string
        /** A tilted quadrant's lines (null: straight again). */
        quadTilt?: GateDoc['quadTilt'] | null
      }
    }
  | { type: 'removeGate'; groupId: string; gateId: string }
  | { type: 'convertGateToPolygon'; groupId: string; gateId: string }
  /**
   * Move a gate (with its subtree) under another population; refused when it would make a cycle.
   * A sibling there with the same name makes the moved gate "name (2)". `before` / `after` (a
   * child of `parent`) place it among its siblings, which also reorders gates under one parent.
   */
  | {
      type: 'reparentGate'
      groupId: string
      gateId: string
      parent: string | null
      before?: string
      after?: string
    }
  | { type: 'tailorGate'; groupId: string; sampleId: string; gateId: string; shape: Shape | null }
  | { type: 'setView'; groupId: string; popKey: string; view: PlotView }
  | { type: 'setTransformDefault'; param: string; spec: TransformSpec | null }
  | { type: 'setSampleTransform'; sampleId: string; param: string; spec: TransformSpec | null }
  /** Map gate parameters to a sample's own parameters (null removes a mapping); one undo step. */
  | { type: 'setParamMap'; sampleIds: string[]; map: Record<string, string | null> }
  | { type: 'addCompensation'; comp: CompDoc }
  | { type: 'updateCompensation'; id: string; spec?: CompSpec; name?: string }
  | {
      type: 'removeCompensation'
      id: string
      /** Per sample using it: the matrix it falls back to (absent means uncompensated). */
      fallback?: Record<string, string | null>
      /** Fallback matrices to create in the same undo step. */
      add?: CompDoc[]
    }
  /** Forget the spillover matrix read from these samples' files (and stop applying it). */
  | { type: 'dropSpillover'; sampleIds: string[] }
  /** Put back a removed spillover matrix from the file, re-read from the keywords, per sample. */
  | { type: 'restoreSpillover'; spillover: Record<string, CompSpec> }
  | {
      type: 'assignCompensation'
      sampleIds: string[]
      compensationId: string | null
      /** Create this matrix in the same undo step (its id is usually `compensationId`). */
      add?: CompDoc
    }
  | { type: 'addStep'; step: StepDoc }
  | { type: 'updateStep'; id: string; summary?: unknown; columns?: string[] }
  | { type: 'removeStep'; id: string }
  | { type: 'setSampleParams'; sampleId: string; params: ParamInfo[] }
  /** The sample's data comes from another stored file (re-import with "Replace"); all else stays. */
  | {
      type: 'replaceSampleData'
      id: string
      fcsKey: string
      nEvents: number
      params: ParamInfo[]
      keywords: Record<string, string>
      spillover: CompSpec | null
      every: number | null
    }
  | { type: 'addTable'; table: TableDoc }
  | { type: 'updateTable'; table: TableDoc }
  | { type: 'removeTable'; id: string }
  | { type: 'addChart'; chart: ChartDoc }
  | { type: 'updateChart'; chart: ChartDoc }
  | { type: 'removeChart'; id: string }
  /** Save (or replace, same id) a named set of table columns. */
  | { type: 'saveTableTemplate'; template: TableTemplate }
  | { type: 'removeTableTemplate'; id: string }
  | { type: 'saveLayoutTemplate'; template: LayoutTemplate }
  | { type: 'removeLayoutTemplate'; id: string }
  | { type: 'addLayout'; layout: LayoutDoc }
  | { type: 'updateLayout'; id: string; patch: Partial<Omit<LayoutDoc, 'id'>> }
  | { type: 'removeLayout'; id: string }
  /** Replace the items of one page of a layout. */
  | { type: 'setLayoutItems'; id: string; pageId: string; items: LayoutItem[] }
  /** Insert a page (at `index`, default the end). */
  | { type: 'addLayoutPage'; id: string; page: LayoutPageDoc; index?: number }
  | { type: 'removeLayoutPage'; id: string; pageId: string }
  /** Move a page to position `to` (0-based, in the order after removal). */
  | { type: 'moveLayoutPage'; id: string; pageId: string; to: number }
  /** Pin a page to one sample, or (null) let it repeat for every sample in the group. */
  | { type: 'setLayoutPageSample'; id: string; pageId: string; sample: string | null }
  /**
   * "Apply to all samples": pin page `pageId` to `sample` and insert `pages` (copies of it, each
   * pinned to another sample) right after it, in one undo step.
   */
  | {
      type: 'applyLayoutPageToSamples'
      id: string
      pageId: string
      sample: string
      pages: LayoutPageDoc[]
    }

export function reduce(doc: WorkspaceDoc, cmd: Command): void {
  switch (cmd.type) {
    case 'renameWorkspace':
      doc.name = cmd.name
      break
    case 'setPdfAuthor':
      doc.pdfAuthor = cmd.author
      break
    case 'setWsColumns':
      doc.wsColumns = [...new Set(cmd.columns)]
      break
    case 'setDiffSettings':
      doc.diffSettings = { ...doc.diffSettings, [cmd.stepId]: cmd.settings }
      break
    case 'trackPresets': {
      const have = new Set(doc.presetIds ?? [])
      const add = [...new Set(cmd.ids)].filter((id) => !have.has(id))
      if (add.length > 0) doc.presetIds = [...(doc.presetIds ?? []), ...add]
      break
    }
    case 'addSample':
      doc.samples[cmd.sample.id] = cmd.sample
      doc.sampleOrder.push(cmd.sample.id)
      for (const [param, spec] of Object.entries(cmd.transformDefaults ?? {}))
        if (!doc.transformDefaults[param]) doc.transformDefaults[param] = spec
      if (!doc.groups[cmd.sample.groupId]) {
        doc.groups[cmd.sample.groupId] = newGroup(cmd.sample.groupId, 'Group')
        doc.groupOrder.push(cmd.sample.groupId)
      }
      break
    case 'removeSample': {
      delete doc.samples[cmd.id]
      doc.sampleOrder = doc.sampleOrder.filter((s) => s !== cmd.id)
      for (const g of Object.values(doc.groups)) delete g.tailored[cmd.id]
      break
    }
    case 'renameSample': {
      const s = doc.samples[cmd.id]
      if (s) s.name = cmd.name
      break
    }
    case 'setSampleTag': {
      const s = doc.samples[cmd.id]
      if (!s) break
      if (cmd.value === null) delete s.tags[cmd.key]
      else s.tags[cmd.key] = cmd.value
      break
    }
    case 'addGroup':
      doc.groups[cmd.id] = newGroup(cmd.id, cmd.name)
      doc.groupOrder.push(cmd.id)
      break
    case 'renameGroup': {
      const g = doc.groups[cmd.id]
      if (g) g.name = cmd.name
      break
    }
    case 'removeGroup': {
      if (cmd.id === DEFAULT_GROUP_ID) break
      for (const s of Object.values(doc.samples))
        if (s.groupId === cmd.id) s.groupId = DEFAULT_GROUP_ID
      delete doc.groups[cmd.id]
      doc.groupOrder = doc.groupOrder.filter((g) => g !== cmd.id)
      break
    }
    case 'setGroupOptions': {
      const g = doc.groups[cmd.id]
      if (!g) break
      if (cmd.controls !== undefined) {
        if (cmd.controls) g.controls = true
        else delete g.controls
      }
      if (cmd.rule === null) delete g.rule
      else if (cmd.rule) g.rule = cmd.rule
      break
    }
    case 'moveSamples':
      for (const id of cmd.sampleIds) {
        const s = doc.samples[id]
        if (s && doc.groups[cmd.groupId]) s.groupId = cmd.groupId
      }
      break
    case 'setGroupTree': {
      const g = doc.groups[cmd.groupId]
      if (!g) break
      const old = g.gates
      if (cmd.replace) {
        g.gates = {}
        g.gateOrder = []
        g.views = {}
        for (const id of Object.keys(g.tailored)) delete g.tailored[id]
      }
      for (const gate of cmd.tree.gates) {
        g.gates[gate.id] = gate
        g.gateOrder.push(gate.id)
      }
      for (const [k, v] of Object.entries(cmd.tree.views))
        if (cmd.replace || !g.views[k]) g.views[k] = v
      for (const [sid, t] of Object.entries(cmd.tree.tailored))
        g.tailored[sid] = { ...g.tailored[sid], ...t }
      if (cmd.replace)
        for (const t of Object.values(doc.tables))
          if (t.groupId === cmd.groupId)
            for (const c of t.columns) {
              if (c.population === null || g.gates[c.population]) continue
              const path = gatePath(old, c.population)
              const to = path.length ? findByPath(g.gates, path, g.gateOrder) : null
              if (to) c.population = to
              else c.missing = pathText(path)
            }
      const from = cmd.from && doc.groups[cmd.from.groupId]
      if (from && cmd.from) for (const sid of cmd.from.sampleIds) delete from.tailored[sid]
      break
    }
    case 'addGate': {
      const g = doc.groups[cmd.groupId]
      if (!g) break
      g.gates[cmd.gate.id] = cmd.gate
      g.gateOrder.push(cmd.gate.id)
      if (cmd.view) g.views[cmd.view.popKey] = cmd.view.view
      break
    }
    case 'addGates': {
      const g = doc.groups[cmd.groupId]
      if (!g) break
      for (const gate of cmd.gates) {
        g.gates[gate.id] = gate
        g.gateOrder.push(gate.id)
      }
      break
    }
    case 'updateGate': {
      const gate = doc.groups[cmd.groupId]?.gates[cmd.gateId]
      if (!gate) break
      if (cmd.patch.name !== undefined) gate.name = cmd.patch.name
      if (cmd.patch.shape !== undefined) gate.shape = cmd.patch.shape
      if (cmd.patch.color !== undefined) gate.color = cmd.patch.color
      if (cmd.patch.dims !== undefined) gate.dims = cmd.patch.dims
      if (cmd.patch.stepId !== undefined) gate.stepId = cmd.patch.stepId
      if (cmd.patch.quadTilt === null) delete gate.quadTilt
      else if (cmd.patch.quadTilt !== undefined) gate.quadTilt = cmd.patch.quadTilt
      break
    }
    case 'reparentGate': {
      const g = doc.groups[cmd.groupId]
      const gate = g?.gates[cmd.gateId]
      const place = cmd.before ?? cmd.after
      if (!g || !gate || (gate.parent === cmd.parent && place === undefined)) break
      if (cmd.parent !== null) {
        if (!g.gates[cmd.parent] || cmd.parent === cmd.gateId) break
        if (descendants(g.gates, cmd.gateId).includes(cmd.parent)) break
      }
      if (place !== undefined && (place === cmd.gateId || g.gates[place]?.parent !== cmd.parent))
        break
      const moved = gate.parent !== cmd.parent
      if (moved) {
        gate.parent = cmd.parent
        // Two siblings with one name would share a path (tables, layouts and booleans use it).
        gate.name = freeSiblingName(g.gates, cmd.parent, gate.name, gate.id)
      }
      if (place !== undefined || moved) {
        // placed where asked, else last among its new siblings
        const rest = g.gateOrder.filter((id) => id !== cmd.gateId)
        const at = place === undefined ? -1 : rest.indexOf(place)
        rest.splice(at < 0 ? rest.length : cmd.before !== undefined ? at : at + 1, 0, cmd.gateId)
        g.gateOrder = treeOrder(g.gates, rest)
      }
      break
    }
    case 'convertGateToPolygon': {
      const g = doc.groups[cmd.groupId]
      const gate = g?.gates[cmd.gateId]
      if (!g || !gate || gate.quadId) break
      const poly = rectToPolygon(gate.shape)
      if (!poly) break
      gate.shape = poly
      // Per-sample overrides of this gate must keep the same kind as the group gate.
      for (const t of Object.values(g.tailored)) {
        const o = t[cmd.gateId]
        const op = o && rectToPolygon(o)
        if (op) t[cmd.gateId] = op
      }
      break
    }
    case 'removeGate': {
      const g = doc.groups[cmd.groupId]
      if (!g) break
      const gone = new Set([cmd.gateId, ...descendants(g.gates, cmd.gateId)])
      // Boolean gates that reference a removed gate would dangle, so they go too.
      for (const gate of Object.values(g.gates)) {
        if (gate.shape.kind === 'boolean' && gate.shape.operands.some((o) => gone.has(o))) {
          gone.add(gate.id)
          for (const d of descendants(g.gates, gate.id)) gone.add(d)
        }
      }
      // Table columns of removed populations stay, marked missing, so renamed columns are not lost.
      for (const t of Object.values(doc.tables))
        for (const c of t.columns)
          if (c.population !== null && gone.has(c.population) && t.groupId === cmd.groupId)
            c.missing = populationPath(g.gates, c.population)
      for (const id of gone) {
        delete g.gates[id]
        delete g.views[id]
        for (const t of Object.values(g.tailored)) delete t[id]
      }
      g.gateOrder = g.gateOrder.filter((id) => !gone.has(id))
      break
    }
    case 'tailorGate': {
      const g = doc.groups[cmd.groupId]
      if (!g) break
      if (cmd.shape === null) {
        delete g.tailored[cmd.sampleId]?.[cmd.gateId]
      } else {
        g.tailored[cmd.sampleId] ??= {}
        const t = g.tailored[cmd.sampleId]
        if (t) t[cmd.gateId] = cmd.shape
      }
      break
    }
    case 'setView': {
      const g = doc.groups[cmd.groupId]
      if (g) g.views[cmd.popKey] = cmd.view
      break
    }
    case 'setTransformDefault':
      if (cmd.spec === null) delete doc.transformDefaults[cmd.param]
      else doc.transformDefaults[cmd.param] = cmd.spec
      break
    case 'setSampleTransform': {
      const s = doc.samples[cmd.sampleId]
      if (!s) break
      if (cmd.spec === null) delete s.transforms[cmd.param]
      else s.transforms[cmd.param] = cmd.spec
      break
    }
    case 'setParamMap': {
      for (const id of cmd.sampleIds) {
        const s = doc.samples[id]
        if (!s) continue
        const have = new Set(s.params.map((p) => p.name))
        const next = { ...s.paramMap }
        for (const [from, to] of Object.entries(cmd.map)) {
          // a mapping only makes sense for a parameter the sample lacks, onto one it has
          if (to === null || to === from || !have.has(to) || have.has(from)) {
            if (to === null) delete next[from]
          } else {
            // one gate parameter per channel: the newest mapping replaces an older one onto it
            for (const [k, v] of Object.entries(next)) if (v === to && k !== from) delete next[k]
            next[from] = to
          }
        }
        if (Object.keys(next).length > 0) s.paramMap = next
        else delete s.paramMap
      }
      break
    }
    case 'addCompensation':
      doc.compensations[cmd.comp.id] = cmd.comp
      doc.compensationOrder.push(cmd.comp.id)
      break
    case 'updateCompensation': {
      const c = doc.compensations[cmd.id]
      if (!c) break
      if (cmd.spec) c.spec = cmd.spec
      if (cmd.name !== undefined) c.name = cmd.name
      break
    }
    case 'removeCompensation':
      delete doc.compensations[cmd.id]
      doc.compensationOrder = doc.compensationOrder.filter((c) => c !== cmd.id)
      for (const c of cmd.add ?? []) {
        doc.compensations[c.id] = c
        if (!doc.compensationOrder.includes(c.id)) doc.compensationOrder.push(c.id)
      }
      for (const s of Object.values(doc.samples))
        if (s.compensationId === cmd.id) s.compensationId = cmd.fallback?.[s.id] ?? null
      break
    case 'dropSpillover': {
      for (const id of cmd.sampleIds) {
        const s = doc.samples[id]
        if (!s) continue
        s.spillover = null
        s.spilloverRemoved = true
        const c = s.compensationId ? doc.compensations[s.compensationId] : undefined
        if (c?.origin === 'acquisition') s.compensationId = null
      }
      const used = new Set(Object.values(doc.samples).map((s) => s.compensationId))
      for (const [id, c] of Object.entries(doc.compensations))
        if (c.origin === 'acquisition' && !used.has(id)) {
          delete doc.compensations[id]
          doc.compensationOrder = doc.compensationOrder.filter((x) => x !== id)
        }
      break
    }
    case 'restoreSpillover': {
      for (const [id, spec] of Object.entries(cmd.spillover)) {
        const s = doc.samples[id]
        if (!s) continue
        s.spillover = spec
        delete s.spilloverRemoved
      }
      break
    }
    case 'assignCompensation':
      if (cmd.add) {
        doc.compensations[cmd.add.id] = cmd.add
        if (!doc.compensationOrder.includes(cmd.add.id)) doc.compensationOrder.push(cmd.add.id)
      }
      for (const id of cmd.sampleIds) {
        const s = doc.samples[id]
        if (s) s.compensationId = cmd.compensationId
      }
      break
    case 'addStep':
      doc.steps[cmd.step.id] = cmd.step
      doc.stepOrder.push(cmd.step.id)
      break
    case 'updateStep': {
      const st = doc.steps[cmd.id]
      if (!st) break
      if (cmd.summary !== undefined) st.summary = cmd.summary
      if (cmd.columns) st.columns = cmd.columns
      break
    }
    case 'removeStep':
      delete doc.steps[cmd.id]
      doc.stepOrder = doc.stepOrder.filter((x) => x !== cmd.id)
      break
    case 'setSampleParams': {
      const sm = doc.samples[cmd.sampleId]
      if (sm) sm.params = cmd.params
      break
    }
    case 'replaceSampleData': {
      const sm = doc.samples[cmd.id]
      if (!sm) break
      sm.fcsKey = cmd.fcsKey
      sm.nEvents = cmd.nEvents
      sm.params = cmd.params
      sm.keywords = cmd.keywords
      sm.spillover = cmd.spillover
      delete sm.spilloverRemoved
      if (cmd.every) sm.every = cmd.every
      else delete sm.every
      break
    }
    case 'addTable':
      doc.tables[cmd.table.id] = cmd.table
      doc.tableOrder.push(cmd.table.id)
      break
    case 'updateTable':
      doc.tables[cmd.table.id] = cmd.table
      break
    case 'removeTable':
      delete doc.tables[cmd.id]
      doc.tableOrder = doc.tableOrder.filter((t) => t !== cmd.id)
      // charts of the table go with it
      for (const c of Object.values(doc.charts ?? {}))
        if (c.tableId === cmd.id) {
          delete doc.charts?.[c.id]
          if (doc.chartOrder) doc.chartOrder = doc.chartOrder.filter((x) => x !== c.id)
          doc.chartsOfDeletedTables = [...(doc.chartsOfDeletedTables ?? []), c.id].slice(-200)
        }
      break
    case 'addChart':
      doc.charts ??= {}
      doc.chartOrder ??= []
      doc.charts[cmd.chart.id] = cmd.chart
      doc.chartOrder.push(cmd.chart.id)
      break
    case 'updateChart':
      doc.charts ??= {}
      doc.charts[cmd.chart.id] = cmd.chart
      break
    case 'removeChart':
      if (doc.charts) delete doc.charts[cmd.id]
      if (doc.chartOrder) doc.chartOrder = doc.chartOrder.filter((c) => c !== cmd.id)
      break
    case 'saveTableTemplate':
      doc.tableTemplates ??= {}
      doc.tableTemplates[cmd.template.id] = cmd.template
      break
    case 'removeTableTemplate':
      if (doc.tableTemplates) delete doc.tableTemplates[cmd.id]
      break
    case 'saveLayoutTemplate':
      doc.layoutTemplates ??= {}
      doc.layoutTemplates[cmd.template.id] = cmd.template
      break
    case 'removeLayoutTemplate':
      if (doc.layoutTemplates) delete doc.layoutTemplates[cmd.id]
      break
    case 'addLayout':
      doc.layouts[cmd.layout.id] = cmd.layout
      doc.layoutOrder.push(cmd.layout.id)
      break
    case 'updateLayout': {
      const l = doc.layouts[cmd.id]
      if (l) Object.assign(l, cmd.patch)
      break
    }
    case 'removeLayout':
      delete doc.layouts[cmd.id]
      doc.layoutOrder = doc.layoutOrder.filter((l) => l !== cmd.id)
      break
    case 'setLayoutItems': {
      const page = doc.layouts[cmd.id]?.pages.find((p) => p.id === cmd.pageId)
      if (page) page.items = cmd.items
      break
    }
    case 'addLayoutPage': {
      const l = doc.layouts[cmd.id]
      if (!l) break
      const at = Math.max(0, Math.min(cmd.index ?? l.pages.length, l.pages.length))
      l.pages.splice(at, 0, cmd.page)
      break
    }
    case 'removeLayoutPage': {
      const l = doc.layouts[cmd.id]
      // A layout always keeps at least one page.
      if (l && l.pages.length > 1) l.pages = l.pages.filter((p) => p.id !== cmd.pageId)
      break
    }
    case 'moveLayoutPage': {
      const l = doc.layouts[cmd.id]
      const from = l ? l.pages.findIndex((p) => p.id === cmd.pageId) : -1
      if (!l || from < 0) break
      const [page] = l.pages.splice(from, 1)
      if (page) l.pages.splice(Math.max(0, Math.min(cmd.to, l.pages.length)), 0, page)
      break
    }
    case 'setLayoutPageSample': {
      const page = doc.layouts[cmd.id]?.pages.find((p) => p.id === cmd.pageId)
      if (!page) break
      if (cmd.sample === null) delete page.sample
      else page.sample = cmd.sample
      break
    }
    case 'applyLayoutPageToSamples': {
      const l = doc.layouts[cmd.id]
      const at = l ? l.pages.findIndex((p) => p.id === cmd.pageId) : -1
      const page = l?.pages[at]
      if (!l || !page) break
      page.sample = cmd.sample
      // The page and its copies follow the samples' order, whichever sample was shown.
      const rank = (p: LayoutPageDoc) => {
        const i = p.sample ? doc.sampleOrder.indexOf(p.sample) : -1
        return i < 0 ? Number.MAX_SAFE_INTEGER : i
      }
      const block = [page, ...cmd.pages].sort((a, b) => rank(a) - rank(b))
      l.pages.splice(at, 1, ...block)
      break
    }
  }
  syncPaths(doc, cmd)
  doc.rev += 1
}

/**
 * Population references keep their gate's name path up to date, so samples of other groups (and
 * the reference itself, once the gate is deleted) resolve by path (see popref.ts).
 */
function syncPaths(doc: WorkspaceDoc, cmd: Command): void {
  const layout = (id: string) => {
    const l = doc.layouts[id]
    if (l) doc.layouts[id] = layoutWithPaths(doc, l)
  }
  switch (cmd.type) {
    case 'addTable':
    case 'updateTable': {
      const t = doc.tables[cmd.table.id]
      if (t) doc.tables[cmd.table.id] = tableWithPaths(doc, t)
      break
    }
    case 'addLayout':
      layout(cmd.layout.id)
      break
    case 'updateLayout':
    case 'setLayoutItems':
    case 'addLayoutPage':
    case 'applyLayoutPageToSamples':
      layout(cmd.id)
      break
    case 'updateGate':
      if (cmd.patch.name !== undefined) syncAllPaths(doc)
      break
    case 'reparentGate':
      syncAllPaths(doc)
      break
  }
}

export interface HistoryEntry {
  command: Command
  patches: Patch[]
  inversePatches: Patch[]
  at: number
  /** Consecutive commands with the same non-empty coalesce key merge into one undo step (e.g. a drag). */
  coalesce?: string | undefined
  /** Undo/redo label for the whole step (e.g. "Re-run SOM"); else derived from the command. */
  label?: string | undefined
}

export interface History {
  past: HistoryEntry[]
  future: HistoryEntry[]
}

export function apply(
  doc: WorkspaceDoc,
  cmd: Command,
  coalesce?: string,
): { doc: WorkspaceDoc; entry: HistoryEntry } {
  const [next, patches, inversePatches] = produceWithPatches(doc, (d) => reduce(d, cmd))
  return { doc: next, entry: { command: cmd, patches, inversePatches, at: Date.now(), coalesce } }
}

export function undo(doc: WorkspaceDoc, history: History): { doc: WorkspaceDoc; history: History } {
  const entry = history.past.at(-1)
  if (!entry) return { doc, history }
  return {
    doc: applyPatches(doc, entry.inversePatches),
    history: { past: history.past.slice(0, -1), future: [entry, ...history.future] },
  }
}

export function redo(doc: WorkspaceDoc, history: History): { doc: WorkspaceDoc; history: History } {
  const entry = history.future[0]
  if (!entry) return { doc, history }
  return {
    doc: applyPatches(doc, entry.patches),
    history: { past: [...history.past, entry], future: history.future.slice(1) },
  }
}
