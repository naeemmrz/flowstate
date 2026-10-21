import type { Gate, ParamInfo, TransformSpec } from '@flowstate/schemas'
import type { GateDoc, WorkspaceDoc } from './document'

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
  const p = s?.params.find((q) => q.name === param)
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
    return [shape ? { ...gate, shape } : gate]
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
