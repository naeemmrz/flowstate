import type { Gate, ParamInfo, TransformSpec } from '@flowstate/schemas'
import type { GateDoc, SampleDoc, WorkspaceDoc } from './document'

/** Built-in scales: scatter/time linear, fluorescence logicle, mass cytometry arcsinh(5). New imports use the preferred scales from Settings. */
export function defaultTransform(p: ParamInfo): TransformSpec {
  const range = p.range > 0 ? p.range : 262144
  switch (p.kind) {
    case 'scatter':
    case 'time':
    case 'other':
      return { type: 'linear' }
    case 'mass':
      return { type: 'asinh', cofactor: 5 }
    case 'fluor':
      return { type: 'logicle', t: range, w: 0.5, m: 4.5, a: 0 }
  }
}

/** Marker name of a parameter for matching across panels: lower case, no spaces or hyphens. */
export const markerKey = (p: ParamInfo): string => squash(markerText(p))

const squash = (t: string): string => t.toLowerCase().replace(/[\s-]+/g, '')
/** $PnS, else the first word of a name like "CD3 APC-H7 FLR-A" (marker before fluorochrome). */
const markerText = (p: ParamInfo): string =>
  p.stain || (p.name.includes(' ') ? (p.name.split(/\s+/)[0] ?? '') : '')

/**
 * The sample's parameter that stands in for a gate parameter it lacks (channel mapping), or
 * undefined. With `info` the ParamInfo is returned instead of its name.
 */
export function mappedParam(s: SampleDoc, param: string, info: true): ParamInfo | undefined
export function mappedParam(s: SampleDoc, param: string): string | undefined
export function mappedParam(
  s: SampleDoc,
  param: string,
  info?: boolean,
): string | ParamInfo | undefined {
  if (s.params.some((p) => p.name === param)) return info ? undefined : param
  const to = s.paramMap?.[param]
  const hit = to ? s.params.find((p) => p.name === to) : undefined
  return info ? hit : hit?.name
}

/** Parameter of a sample with the same marker ($PnS) as the gate parameter's marker, if any. */
export function markerMatch(s: SampleDoc, marker: string): ParamInfo | undefined {
  const k = squash(marker)
  return k ? s.params.find((p) => markerKey(p) === k) : undefined
}

/** Marker ($PnS or name prefix) of a gate parameter, read from the first sample that has it. */
export function markerOf(doc: WorkspaceDoc, param: string): string {
  for (const id of doc.sampleOrder) {
    const p = doc.samples[id]?.params.find((q) => q.name === param)
    if (p && markerText(p)) return markerText(p)
  }
  return ''
}

/**
 * Scale of a parameter for one sample. Precedence: the sample's own override (imports store the
 * preferred scale from Settings there), then the workspace default, then the built-in scale.
 * "Use as default for <param>" writes the workspace default and clears every sample's override for
 * that parameter in the same undo step, so the default is what every sample shows afterwards.
 */
export function transformFor(doc: WorkspaceDoc, sampleId: string, param: string): TransformSpec {
  const s = doc.samples[sampleId]
  const override = s?.transforms[param]
  if (override) return override
  const dflt = doc.transformDefaults[param]
  if (dflt) return dflt
  const p = s?.params.find((q) => q.name === param) ?? (s && mappedParam(s, param, true))
  return p ? defaultTransform(p) : { type: 'linear' }
}

/** Gates of a sample's group with that sample's tailored geometry applied, in tree order. */
export function gatesForSample(doc: WorkspaceDoc, sampleId: string): GateDoc[] {
  const s = doc.samples[sampleId]
  const g = s && doc.groups[s.groupId]
  if (!s || !g) return []
  const tailored = g.tailored[sampleId] ?? {}
  return g.gateOrder.flatMap((id) => {
    const gate = g.gates[id]
    if (!gate) return []
    const shape = tailored[id]
    const dims = s.paramMap
      ? gate.dims.map((d) => {
          const m = mappedParam(s, d.param)
          return m && m !== d.param ? { ...d, param: m } : d
        })
      : gate.dims
    return [shape || dims !== gate.dims ? { ...gate, dims, shape: shape ?? gate.shape } : gate]
  })
}

export const toEngineGates = (gates: GateDoc[]): Gate[] =>
  gates.map(({ id, name, parent, dims, shape }) => ({ id, name, parent, dims, shape }))

export function descendants(gates: Record<string, GateDoc>, id: string): string[] {
  const out: string[] = []
  const walk = (pid: string) => {
    for (const g of Object.values(gates)) {
      if (g.parent === pid) {
        out.push(g.id)
        walk(g.id)
      }
    }
  }
  walk(id)
  return out
}

/** `name`, else "name (2)", "name (3)"…: the first no other child of `parent` (but `except`) has. */
export function freeSiblingName(
  gates: Record<string, GateDoc>,
  parent: string | null,
  name: string,
  except?: string,
): string {
  const taken = new Set(
    Object.values(gates)
      .filter((g) => g.parent === parent && g.id !== except)
      .map((g) => g.name),
  )
  if (!taken.has(name)) return name
  // "CD3+ (2)" taken as well: "CD3+ (3)", not "CD3+ (2) (2)"
  const base = name.replace(/ \(\d+\)$/, '')
  let k = 2
  while (taken.has(`${base} (${k})`)) k++
  return `${base} (${k})`
}

/**
 * Gate ids depth-first (each gate right before its subtree), siblings in the order they have in
 * `order`; ids whose parent is missing keep their place at the end.
 */
export function treeOrder(gates: Record<string, GateDoc>, order: readonly string[]): string[] {
  const ids = order.filter((id) => gates[id])
  const kids = new Map<string | null, string[]>()
  for (const id of ids) {
    const p = gates[id]?.parent ?? null
    kids.set(p, [...(kids.get(p) ?? []), id])
  }
  const out: string[] = []
  const seen = new Set<string>()
  const walk = (p: string | null) => {
    for (const id of kids.get(p) ?? []) {
      if (seen.has(id)) continue
      seen.add(id)
      out.push(id)
      walk(id)
    }
  }
  walk(null)
  for (const id of ids) if (!seen.has(id)) out.push(id)
  return out
}

/** Population path like `/Cells/Live/CD3+` derived from the tree, never stored. */
export function populationPath(gates: Record<string, GateDoc>, id: string | null): string {
  const parts: string[] = []
  let cur = id ? gates[id] : undefined
  const seen = new Set<string>()
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id)
    // a "/" inside an (older) name would read as another level (see `pathPart`)
    parts.unshift(cur.name.replaceAll('/', '∕'))
    cur = cur.parent ? gates[cur.parent] : undefined
  }
  return `/${parts.join('/')}`
}
