import {
  DEFAULT_GROUP_ID,
  DEFAULT_LAYOUT_STYLE,
  type DiffSettings,
  type GroupDoc,
  type LayoutDoc,
  newGroup,
  newId,
  newWorkspace,
  type WorkspaceDoc,
} from './document'

/** The document schema this build reads and writes. */
export const SCHEMA_VERSION = 2

/** A project that cannot be opened: made by a newer FlowState, or damaged beyond repair. */
export class ProjectError extends Error {
  constructor(
    message: string,
    readonly reason: 'newer' | 'damaged',
  ) {
    super(message)
    this.name = 'ProjectError'
  }
}

/** A checked document and what was repaired on the way ("Dropped 1 gate whose parent was missing"). */
export interface CheckedDoc {
  doc: WorkspaceDoc
  notes: string[]
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const isNum = (v: unknown): v is number => typeof v === 'number' && !Number.isNaN(v)
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

const damaged = (why: string) => new ProjectError(`This project is damaged: ${why}.`, 'damaged')

/** Repairs grouped by kind, each with up to three examples. */
class Notes {
  private m = new Map<string, { say: (n: number) => string; items: string[] }>()
  add(key: string, say: (n: number) => string, item: string) {
    const e = this.m.get(key) ?? { say, items: [] }
    e.items.push(item)
    this.m.set(key, e)
  }
  list(): string[] {
    return [...this.m.values()].map(({ say, items }) => {
      if (items.every((s) => !s)) return say(items.length)
      const shown = items.slice(0, 3).map((s) => `“${s.slice(0, 40)}”`)
      return `${say(items.length)} (${shown.join(', ')}${items.length > 3 ? ', …' : ''})`
    })
  }
}

const TRANSFORMS: Record<string, string[]> = {
  linear: [],
  log: ['decades', 'top'],
  logicle: ['t', 'w', 'm', 'a'],
  biex: ['max_range', 'positive', 'negative', 'width'],
  asinh: ['cofactor'],
}
const isTransform = (t: unknown): boolean =>
  isObj(t) &&
  isStr(t.type) &&
  (TRANSFORMS[t.type]?.every((k) => isNum(t[k])) ?? false) &&
  // the engine builds two tables of this length; FlowJo writes 256 or 4096
  (t.type !== 'biex' || t.length === undefined || (isNum(t.length) && t.length <= 65_536))

/**
 * What a colour may look like: #hex, a colour name, rgb()/hsl(), or one of the app's own CSS
 * variables. Colours are written into figures and style attributes as they are, so anything else
 * (markup, a `url(...)` that would fetch from a server) must not come in with a project file.
 */
export const isSafeColor = (c: unknown): c is string =>
  isStr(c) &&
  c.length <= 64 &&
  /^(#[0-9a-f]{3,8}|[a-z]{3,24}|(rgb|hsl)a?\(\s*[\d.%\s,/-]+\)|var\(--[\w-]+\))$/i.test(c.trim())
const COLOR_KEY = /(colou?r|^fill|^stroke|^ink|^paper)$/i
/** Keys that hold a number wherever they appear (sizes in figures); a string there is dropped. */
const NUMBER_KEY = /(Font|fontSize|dotSize|pointSize|Width|Opacity|rotation)$/
/** Maps keyed by the user's own words (a tag called "Colour" is text, not a colour). */
const FREE_MAPS = new Set(['keywords', 'tags', 'paramMap'])
const FALLBACK_COLOR = '#555555'

/**
 * Everything in a project that ends up inside figure markup without being text: colours, font
 * names, sizes. Checked wherever they occur, so a field added later is covered too.
 */
function cleanStyles(v: unknown, notes: Notes, depth = 0): void {
  if (depth > 40 || typeof v !== 'object' || v === null) return
  if (Array.isArray(v)) {
    for (const x of v) cleanStyles(x, notes, depth + 1)
    return
  }
  const o = v as Obj
  for (const [k, x] of Object.entries(o)) {
    if (FREE_MAPS.has(k)) continue
    if (k === 'palette' && Array.isArray(x)) {
      const ok = x.filter(isSafeColor)
      if (ok.length !== x.length) {
        o[k] = ok
        notes.add(
          'style',
          (n) => `Reset ${plural(n, 'colour or size', 'colours or sizes')} that could not be read`,
          '',
        )
      }
    } else if (
      isStr(x) &&
      ((COLOR_KEY.test(k) && !isSafeColor(x)) ||
        (k === 'fontFamily' && !/^[\w\s,'-]{1,200}$/.test(x)) ||
        NUMBER_KEY.test(k))
    ) {
      if (COLOR_KEY.test(k)) o[k] = FALLBACK_COLOR
      else delete o[k]
      notes.add(
        'style',
        (n) => `Reset ${plural(n, 'colour or size', 'colours or sizes')} that could not be read`,
        '',
      )
    } else cleanStyles(x, notes, depth + 1)
  }
}
const isDim = (d: unknown): boolean => isObj(d) && isStr(d.param) && isTransform(d.transform)
const isBound = (v: unknown) => v === null || isNum(v)
const isPair = (v: unknown, el: (x: unknown) => boolean) =>
  Array.isArray(v) && v.length === 2 && el(v[0]) && el(v[1])
function isShape(s: unknown): boolean {
  if (!isObj(s)) return false
  switch (s.kind) {
    case 'rect':
      return isPair(s.x, isBound) && isPair(s.y, isBound)
    case 'range':
      return isPair(s.x, isBound)
    case 'polygon':
      return Array.isArray(s.points) && s.points.every((p) => isPair(p, isNum))
    case 'ellipse':
      return ['cx', 'cy', 'a', 'b', 'angle'].every((k) => isNum(s[k]))
    case 'boolean':
      return (
        ['and', 'or', 'not'].includes(s.op as string) &&
        Array.isArray(s.operands) &&
        s.operands.every(isStr)
      )
    default:
      return false
  }
}
const isComp = (c: unknown): boolean =>
  isObj(c) &&
  Array.isArray(c.detectors) &&
  c.detectors.every(isStr) &&
  Array.isArray(c.values) &&
  c.values.every(isNum) &&
  c.values.length === c.detectors.length ** 2

/** Only the string values of a string map. */
const strMap = (v: unknown): Record<string, string> =>
  isObj(v) ? (Object.fromEntries(Object.entries(v).filter(([, x]) => isStr(x))) as never) : {}

/** A record field: absent is empty, anything else that is not an object is damage. */
function record(raw: Obj, key: string, what: string): Obj {
  const v = raw[key]
  if (v === undefined || v === null) return {}
  if (!isObj(v)) throw damaged(`its ${what} cannot be read`)
  return v
}

/** Ids of `order` that exist, once each, then the ones it missed. */
function order(raw: unknown, ids: Iterable<string>): string[] {
  const all = new Set(ids)
  const out = Array.isArray(raw) ? [...new Set(raw.filter((x) => isStr(x) && all.has(x)))] : []
  const listed = new Set(out)
  for (const id of all) if (!listed.has(id)) out.push(id)
  return out
}

const PARAM_KINDS = ['scatter', 'fluor', 'time', 'mass', 'other']
function param(p: unknown): Obj | null {
  if (!isObj(p) || !isStr(p.name) || !isNum(p.index)) return null
  const n = (k: string) => (isNum(p[k]) ? p[k] : 0)
  return {
    ...p,
    stain: isStr(p.stain) ? p.stain : null,
    range: n('range'),
    kind: PARAM_KINDS.includes(p.kind as string) ? p.kind : 'other',
    min: n('min'),
    max: n('max'),
    p01: n('p01'),
    p99: n('p99'),
    log_decoded: p.log_decoded === true,
  }
}

function checkGroup(id: string, g: Obj, samples: Set<string>, notes: Notes): GroupDoc {
  const name = isStr(g.name) && g.name ? g.name : id === DEFAULT_GROUP_ID ? 'All samples' : 'Group'
  const rawGates = isObj(g.gates) ? g.gates : {}
  const gates: Record<string, Obj> = {}
  for (const [gid, x] of Object.entries(rawGates)) {
    const label = isObj(x) && isStr(x.name) && x.name ? x.name : gid
    if (
      !isObj(x) ||
      !isShape(x.shape) ||
      !Array.isArray(x.dims) ||
      !x.dims.every(isDim) ||
      !(x.parent === null || x.parent === undefined || isStr(x.parent))
    ) {
      notes.add('gate-bad', (n) => `Dropped ${plural(n, 'gate')} that could not be read`, label)
      continue
    }
    // a rect or range with every bound null selects all events: damage, not a gate
    const sh = x.shape as Obj
    const bounds =
      sh.kind === 'rect'
        ? [...(sh.x as unknown[]), ...(sh.y as unknown[])]
        : sh.kind === 'range'
          ? (sh.x as unknown[])
          : null
    if (bounds?.every((b) => b === null)) {
      notes.add(
        'gate-empty',
        (n) => `Dropped ${plural(n, 'gate')} with no geometry (every bound was empty)`,
        label,
      )
      continue
    }
    const gate: Obj = { ...x, id: gid, parent: x.parent ?? null }
    if (!isStr(x.name) || !x.name.trim()) {
      gate.name = 'Unnamed gate'
      notes.add('gate-name', (n) => `Named ${plural(n, 'gate')} that had no name`, gid)
    }
    for (const k of ['color', 'quadId', 'stepId']) if (k in gate && !isStr(gate[k])) delete gate[k]
    gates[gid] = gate
  }
  // Parents and boolean operands must exist (and parents must not loop); repeat until stable.
  for (let changed = true; changed; ) {
    changed = false
    for (const [gid, gate] of Object.entries(gates)) {
      const shape = gate.shape as Obj
      const parent = gate.parent as string | null
      let loops = false
      for (let p = parent, seen = new Set([gid]); p; p = (gates[p]?.parent as string) ?? null) {
        if (seen.has(p)) {
          loops = true
          break
        }
        seen.add(p)
      }
      const why =
        parent && !gates[parent]
          ? 'parent'
          : loops
            ? 'loop'
            : shape.kind === 'boolean' && !(shape.operands as string[]).every((o) => gates[o])
              ? 'operand'
              : null
      if (!why) continue
      delete gates[gid]
      changed = true
      const label = gate.name as string
      if (why === 'parent')
        notes.add(
          'gate-parent',
          (n) => `Dropped ${plural(n, 'gate')} whose parent population was missing`,
          label,
        )
      else if (why === 'loop')
        notes.add('gate-loop', (n) => `Dropped ${plural(n, 'gate')} in a parent loop`, label)
      else
        notes.add(
          'gate-op',
          (n) => `Dropped ${plural(n, 'boolean gate')} that combined missing gates`,
          label,
        )
    }
  }
  const views: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(isObj(g.views) ? g.views : {}))
    if (isObj(v) && isDim(v.x) && (v.y === null || isDim(v.y)) && isStr(v.kind)) views[k] = v
  const tailored: Record<string, Record<string, unknown>> = {}
  // sample id -> gate id -> shape
  for (const [sid, per] of Object.entries(isObj(g.tailored) ? g.tailored : {})) {
    if (!samples.has(sid) || !isObj(per)) continue
    const kept = Object.entries(per).filter(([gid, s]) => gates[gid] && isShape(s))
    if (kept.length > 0) tailored[sid] = Object.fromEntries(kept)
  }
  const out: Obj = { ...g, id, name, gates, gateOrder: order(g.gateOrder, Object.keys(gates)) }
  out.views = views
  out.tailored = tailored
  if ('controls' in out && typeof out.controls !== 'boolean') delete out.controls
  const rule = g.rule
  if (
    rule !== undefined &&
    !(
      isObj(rule) &&
      isStr(rule.field) &&
      isStr(rule.value) &&
      ['contains', 'equals', 'regex'].includes(rule.op as string)
    )
  )
    delete out.rule
  return out as unknown as GroupDoc
}

/** A table's or layout's group scope: 'all', or groups that still exist (unset when none do). */
function scope(x: Obj, groups: Record<string, unknown>) {
  if (!('scope' in x) || x.scope === 'all') return
  const kept = Array.isArray(x.scope) ? x.scope.filter((g) => isStr(g) && groups[g]) : []
  if (kept.length > 0) x.scope = kept
  else delete x.scope
}

const ITEM_KINDS = ['plot', 'overlay', 'text', 'table', 'label', 'chart', 'line']
function itemOk(it: unknown): boolean {
  if (!isObj(it) || !isStr(it.id) || !ITEM_KINDS.includes(it.kind as string)) return false
  if (!['x', 'y', 'w', 'h'].every((k) => isNum(it[k]))) return false
  if (it.rotation !== undefined && !isNum(it.rotation)) return false
  switch (it.kind) {
    case 'plot':
      return isDim(it.x_dim) && (it.y_dim === null || it.y_dim === undefined || isDim(it.y_dim))
    case 'overlay':
      return isDim(it.x_dim) && Array.isArray(it.series) && it.series.every(isObj)
    case 'text':
      return it.text === undefined || isStr(it.text)
    case 'table':
      return Array.isArray(it.populations) && Array.isArray(it.stats)
    case 'chart':
      return isStr(it.chartId)
    case 'line':
      return it.rotation === undefined || isNum(it.rotation)
    default:
      return true
  }
}

function checkLayout(id: string, l: Obj, notes: Notes): LayoutDoc {
  const name = isStr(l.name) ? l.name : 'Layout'
  const p = isObj(l.page) ? l.page : {}
  const page =
    isStr(p.size) && isStr(p.orientation) && isNum(p.width) && isNum(p.height)
      ? p
      : { size: 'a4', orientation: 'landscape', width: 842, height: 595 }
  // single-page layouts (top-level `items`) become one-page layouts
  const legacy = Array.isArray(l.items) ? l.items : []
  const rawPages =
    Array.isArray(l.pages) && l.pages.length > 0 ? l.pages : [{ id: `${id}-p1`, items: legacy }]
  const pages = rawPages.filter(isObj).map((pg, i) => {
    const items = Array.isArray(pg.items) ? pg.items : []
    const ok = items.filter(itemOk)
    for (const it of items)
      if (!ok.includes(it))
        notes.add(
          'item',
          (n) => `Dropped ${plural(n, 'layout item')} that could not be read`,
          `${name}, page ${i + 1}`,
        )
    const out: Obj = { ...pg, id: isStr(pg.id) ? pg.id : `${id}-p${i + 1}`, items: ok }
    if (out.sample !== undefined && out.sample !== null && !isStr(out.sample)) out.sample = null
    return out
  })
  if (pages.length === 0) pages.push({ id: `${id}-p1`, items: [] })
  const { items: _items, ...rest } = l
  return {
    ...rest,
    id,
    name,
    page,
    style: { ...DEFAULT_LAYOUT_STYLE, ...(isObj(l.style) ? l.style : {}) },
    pages,
  } as unknown as LayoutDoc
}

/**
 * Group fields found at the top level: they belong inside a group and are ignored there (reported).
 * Other unknown fields are kept untouched (newer optional fields of this schema).
 */
const MISPLACED = ['gates', 'gateOrder', 'views', 'tailored']

/**
 * Check a stored or opened document before anything uses it. Older documents are upgraded,
 * repairable damage is repaired and reported, and a document that cannot be trusted (newer schema,
 * no schema, unreadable collections) is refused with a `ProjectError`.
 */
export function checkDoc(input: unknown): CheckedDoc {
  if (!isObj(input)) throw damaged('it holds no project')
  // a copy: the caller's object is left as it was read
  const raw = structuredClone(input) as Obj
  const v = raw.schemaVersion
  if (v === undefined || v === null) throw damaged('it has no schema version')
  if (!isNum(v)) throw damaged(`its schema version (${String(v).slice(0, 20)}) is not a number`)
  if (v > SCHEMA_VERSION)
    throw new ProjectError(
      `This project was made by a newer FlowState (schema ${v}); update FlowState to open it.`,
      'newer',
    )
  if (v !== SCHEMA_VERSION)
    throw new ProjectError(
      `This project uses schema ${v}, which this FlowState cannot read.`,
      'damaged',
    )
  const notes = new Notes()
  cleanStyles(raw, notes)
  const fresh = newWorkspace()
  const rawSamples = record(raw, 'samples', 'samples')
  if (raw.samples === undefined || raw.samples === null)
    notes.add('no-samples', () => 'The project had no sample list: it opened without samples', '')
  const rawGroups = record(raw, 'groups', 'groups')
  const rawComps = record(raw, 'compensations', 'compensation matrices')

  const compensations: Obj = {}
  for (const [id, c] of Object.entries(rawComps)) {
    if (!isObj(c) || !isComp(c.spec)) {
      const label = isObj(c) && isStr(c.name) ? c.name : id
      notes.add(
        'comp',
        (n) =>
          `Dropped ${plural(n, 'compensation matrix', 'compensation matrices')} that could not be read`,
        label,
      )
      continue
    }
    const comp: Obj = { ...c, id, name: isStr(c.name) ? c.name : 'Compensation' }
    if (!['acquisition', 'manual', 'controls', 'import'].includes(c.origin as string))
      comp.origin = 'import'
    if ('editedFrom' in comp) {
      const f = comp.editedFrom
      if (!isObj(f) || !isStr(f.name) || !isComp(f.spec)) delete comp.editedFrom
    }
    compensations[id] = comp
  }

  const groupIds = new Set(Object.keys(rawGroups).filter((k) => isObj(rawGroups[k])))
  groupIds.add(DEFAULT_GROUP_ID)
  for (const [id, g] of Object.entries(rawGroups))
    if (!isObj(g))
      notes.add('group', (n) => `Dropped ${plural(n, 'group')} that could not be read`, id)

  const samples: Obj = {}
  for (const [id, s] of Object.entries(rawSamples)) {
    const label = isObj(s) && isStr(s.name) && s.name ? s.name : id
    const params = isObj(s) && Array.isArray(s.params) ? s.params.map(param) : null
    if (
      !isObj(s) ||
      !isStr(s.fcsKey) ||
      !s.fcsKey ||
      s.fcsKey.includes('/') ||
      !params ||
      params.some((p) => p === null) ||
      !isNum(s.nEvents) ||
      s.nEvents < 0
    ) {
      notes.add('sample', (n) => `Dropped ${plural(n, 'sample')} that could not be read`, label)
      continue
    }
    const sample: Obj = {
      ...s,
      id,
      name: isStr(s.name) && s.name.trim() ? s.name : id,
      params,
      keywords: strMap(s.keywords),
      tags: strMap(s.tags),
      transforms: Object.fromEntries(
        Object.entries(isObj(s.transforms) ? s.transforms : {}).filter(([, t]) => isTransform(t)),
      ),
      spillover: isComp(s.spillover) ? s.spillover : null,
    }
    if (s.spilloverRemoved !== true || sample.spillover !== null) delete sample.spilloverRemoved
    if (!isStr(s.groupId) || !groupIds.has(s.groupId)) {
      sample.groupId = DEFAULT_GROUP_ID
      notes.add(
        'sample-group',
        (n) => `Moved ${plural(n, 'sample')} whose group was missing to All samples`,
        label,
      )
    }
    if (
      s.compensationId !== null &&
      !(isStr(s.compensationId) && compensations[s.compensationId])
    ) {
      if (s.compensationId !== undefined)
        notes.add(
          'sample-comp',
          (n) => `${plural(n, 'sample')} lost a compensation matrix that was missing`,
          label,
        )
      sample.compensationId = null
    }
    if ('paramMap' in sample) {
      const have = new Set(params.map((q) => (isObj(q) ? q.name : undefined)))
      const raw = isObj(s.paramMap) ? s.paramMap : {}
      const taken = new Set<unknown>()
      // two gate parameters on one channel: the first stays (the reverse map must be unambiguous)
      const keep = Object.entries(raw).filter(([k, v]) => {
        if (!(isStr(v) && v !== k && have.has(v)) || taken.has(v)) return false
        taken.add(v)
        return true
      })
      if (keep.length < Object.keys(raw).length || !isObj(s.paramMap))
        notes.add(
          'param-map',
          (n) => `Dropped ${plural(n, 'channel mapping')} to a missing parameter`,
          label,
        )
      if (keep.length > 0) sample.paramMap = Object.fromEntries(keep)
      else delete sample.paramMap
    }
    if ('every' in sample && !(isNum(sample.every) && sample.every > 1)) delete sample.every
    samples[id] = sample
  }
  const sampleIds = new Set(Object.keys(samples))

  const groups: Record<string, GroupDoc> = {}
  for (const id of groupIds) {
    const g = rawGroups[id]
    groups[id] = checkGroup(
      id,
      isObj(g) ? g : (newGroup(id, 'All samples') as never),
      sampleIds,
      notes,
    )
  }
  for (const c of Object.values(compensations) as Obj[])
    if ('groupId' in c && !(isStr(c.groupId) && groups[c.groupId])) delete c.groupId

  /** A table's or layout's home group; a missing one becomes All samples (reported). */
  const home = (x: Obj, label: string, what: string): string => {
    if (isStr(x.groupId) && groups[x.groupId]) return x.groupId
    notes.add(
      `${what}-group`,
      (n) => `Moved ${plural(n, what)} whose group was missing to All samples`,
      label,
    )
    return DEFAULT_GROUP_ID
  }
  const tables: Obj = {}
  for (const [id, t] of Object.entries(record(raw, 'tables', 'tables'))) {
    const label = isObj(t) && isStr(t.name) ? t.name : id
    if (!isObj(t)) {
      notes.add('table', (n) => `Dropped ${plural(n, 'table')} that could not be read`, label)
      continue
    }
    const columns = (Array.isArray(t.columns) ? t.columns : []).filter(
      (c) =>
        isObj(c) &&
        isStr(c.id) &&
        isStr(c.stat) &&
        (c.population === null || isStr(c.population)) &&
        (c.param === null || c.param === undefined || isStr(c.param)),
    )
    if (columns.length !== (Array.isArray(t.columns) ? t.columns.length : 0))
      notes.add('column', (n) => `Dropped unreadable columns from ${plural(n, 'table')}`, label)
    const table: Obj = { ...t, id, name: label, columns, groupId: home(t, label, 'table') }
    scope(table, groups)
    tables[id] = table
  }

  const layouts: Obj = {}
  for (const [id, l] of Object.entries(record(raw, 'layouts', 'layouts'))) {
    const label = isObj(l) && isStr(l.name) ? l.name : id
    if (!isObj(l)) {
      notes.add('layout', (n) => `Dropped ${plural(n, 'layout')} that could not be read`, label)
      continue
    }
    const layout = checkLayout(
      id,
      { ...l, groupId: home(l, label, 'layout') },
      notes,
    ) as unknown as Obj
    scope(layout, groups)
    layouts[id] = layout
  }

  const steps: Obj = {}
  for (const [id, s] of Object.entries(record(raw, 'steps', 'analysis steps'))) {
    if (
      !isObj(s) ||
      !isStr(s.kind) ||
      !Array.isArray(s.sampleIds) ||
      !isObj(s.request) ||
      !Array.isArray(s.columns) ||
      !s.columns.every(isStr)
    ) {
      const label = isObj(s) && isStr(s.name) ? s.name : id
      notes.add(
        'step',
        (n) => `Dropped ${plural(n, 'analysis step')} that could not be read`,
        label,
      )
      continue
    }
    steps[id] = {
      ...s,
      id,
      name: isStr(s.name) ? s.name : s.kind,
      sampleIds: s.sampleIds.filter((x) => isStr(x) && sampleIds.has(x)),
      createdAt: isNum(s.createdAt) ? s.createdAt : 0,
    }
  }

  const transformDefaults = Object.fromEntries(
    Object.entries(record(raw, 'transformDefaults', 'transform settings')).filter(([, t]) =>
      isTransform(t),
    ),
  )
  const unknown = MISPLACED.filter((k) => k in raw)
  for (const k of unknown)
    notes.add('unknown', (n) => `Ignored ${plural(n, 'unknown entry', 'unknown entries')}`, k)

  const doc: Obj = {
    ...raw,
    schemaVersion: SCHEMA_VERSION,
    id: isStr(raw.id) && raw.id ? raw.id : newId(),
    name: isStr(raw.name) ? raw.name : fresh.name,
    rev: isNum(raw.rev) ? raw.rev : 0,
    samples,
    sampleOrder: order(raw.sampleOrder, sampleIds),
    groups,
    groupOrder: order(raw.groupOrder, Object.keys(groups)),
    compensations,
    compensationOrder: order(raw.compensationOrder, Object.keys(compensations)),
    transformDefaults,
    tables,
    tableOrder: order(raw.tableOrder, Object.keys(tables)),
    layouts,
    layoutOrder: order(raw.layoutOrder, Object.keys(layouts)),
    steps,
    stepOrder: order(raw.stepOrder, Object.keys(steps)),
  }
  if ('pdfAuthor' in doc && !isStr(doc.pdfAuthor)) delete doc.pdfAuthor
  if ('presetIds' in doc)
    doc.presetIds = Array.isArray(doc.presetIds) ? doc.presetIds.filter(isStr) : []
  if ('wsColumns' in doc) {
    if (Array.isArray(doc.wsColumns))
      doc.wsColumns = [...new Set(doc.wsColumns.filter((c) => isStr(c) && /^(kw|tag):./.test(c)))]
    else delete doc.wsColumns
  }
  if ('diffSettings' in doc) {
    const str = (x: unknown) => (isStr(x) ? x : undefined)
    const out: Record<string, DiffSettings> = {}
    for (const [id, d] of Object.entries(isObj(raw.diffSettings) ? raw.diffSettings : {})) {
      if (!steps[id] || !isObj(d)) continue
      const o: DiffSettings = {}
      if (d.measure === 'abundance' || d.measure === 'state') o.measure = d.measure
      if (str(d.by) !== undefined) o.by = d.by as string
      if (str(d.a) !== undefined) o.a = d.a as string
      if (str(d.b) !== undefined) o.b = d.b as string
      if (str(d.pairBy) !== undefined) o.pairBy = d.pairBy as string
      if (d.test === 'parametric' || d.test === 'rank' || d.test === 'glmm' || d.test === 'limma')
        o.test = d.test
      if (Array.isArray(d.markers)) o.markers = d.markers.filter(isStr)
      out[id] = o
    }
    if (Object.keys(out).length) doc.diffSettings = out
    else delete doc.diffSettings
  }
  if ('charts' in doc) {
    // keep readable charts of tables that still exist
    const charts = Object.fromEntries(
      Object.entries(isObj(raw.charts) ? raw.charts : {}).flatMap(([id, c]) =>
        isObj(c) &&
        isStr(c.tableId) &&
        c.tableId in tables &&
        isStr(c.kind) &&
        Array.isArray(c.columnIds)
          ? [
              [
                id,
                {
                  ...c,
                  id,
                  name: isStr(c.name) ? c.name : 'Chart',
                  columnIds: c.columnIds.filter(isStr),
                  groupBy: isStr(c.groupBy) ? c.groupBy : 'group',
                },
              ],
            ]
          : [],
      ),
    )
    doc.charts = charts
    doc.chartOrder = order(raw.chartOrder, Object.keys(charts))
  }
  if ('tableTemplates' in doc)
    doc.tableTemplates = Object.fromEntries(
      Object.entries(isObj(raw.tableTemplates) ? raw.tableTemplates : {}).filter(
        ([, t]) => isObj(t) && isStr(t.name) && Array.isArray(t.columns) && t.columns.every(isObj),
      ),
    )
  if ('layoutTemplates' in doc)
    doc.layoutTemplates = Object.fromEntries(
      Object.entries(isObj(raw.layoutTemplates) ? raw.layoutTemplates : {}).filter(
        ([, t]) => isObj(t) && isStr(t.name) && Array.isArray(t.items) && t.items.every(isObj),
      ),
    )
  return { doc: doc as unknown as WorkspaceDoc, notes: notes.list() }
}
