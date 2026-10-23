import type { Shape } from '@flowstate/schemas'
import type { GateDoc, GroupDoc, PlotView } from './document'
import { findByPath, gatePath } from './popref'

/** A gate tree (with plot views and per-sample geometry) ready to put into another group. */
export interface GroupTree {
  gates: GateDoc[]
  views: Record<string, PlotView>
  tailored: Record<string, Record<string, Shape>>
}

/** Gate names with their parent's path, sorted: two groups with equal signatures have the same tree. */
export const treeSignature = (g: Pick<GroupDoc, 'gates'>): string =>
  Object.values(g.gates)
    .map((x) => JSON.stringify([gatePath(g.gates, x.id), x.dims.map((d) => d.param), x.shape.kind]))
    .sort()
    .join('\n')

/**
 * Copy of the whole gate tree of `src` with fresh ids. Per-sample geometry of `sampleIds` comes
 * along; gates of other groups' views keep their keys mapped to the new ids.
 */
export function cloneTree(src: GroupDoc, sampleIds: string[], makeId: () => string): GroupTree {
  const ids = new Map(src.gateOrder.filter((id) => src.gates[id]).map((id) => [id, makeId()]))
  const quads = new Map<string, string>()
  const gates: GateDoc[] = []
  for (const old of src.gateOrder) {
    const g = src.gates[old]
    const id = ids.get(old)
    if (!g || !id) continue
    let quadId: string | undefined
    if (g.quadId) {
      quadId = quads.get(g.quadId) ?? makeId()
      quads.set(g.quadId, quadId)
    }
    const shape: Shape =
      g.shape.kind === 'boolean'
        ? { ...g.shape, operands: g.shape.operands.map((o) => ids.get(o) ?? o) }
        : structuredClone(g.shape)
    const { quadId: _q, ...rest } = g
    gates.push({
      ...structuredClone(rest),
      id,
      parent: g.parent === null ? null : (ids.get(g.parent) ?? null),
      shape,
      ...(quadId ? { quadId } : {}),
    })
  }
  const views: Record<string, PlotView> = {}
  for (const [key, v] of Object.entries(src.views)) {
    if (key === 'root') views[key] = structuredClone(v)
    else {
      const id = ids.get(key)
      if (id) views[id] = structuredClone(v)
    }
  }
  const tailored: Record<string, Record<string, Shape>> = {}
  for (const s of sampleIds) {
    const t = src.tailored[s]
    if (!t) continue
    for (const [gid, shape] of Object.entries(t)) {
      const id = ids.get(gid)
      if (id) {
        tailored[s] ??= {}
        tailored[s][id] = structuredClone(shape)
      }
    }
  }
  return { gates, views, tailored }
}

/** Per-sample geometry of `sampleIds` in `src`, re-keyed to the gates of `dest` with the same path and kind. */
export function carryTailored(
  src: GroupDoc,
  dest: GroupDoc,
  sampleIds: string[],
): Record<string, Record<string, Shape>> {
  const out: Record<string, Record<string, Shape>> = {}
  for (const s of sampleIds)
    for (const [gid, shape] of Object.entries(src.tailored[s] ?? {})) {
      const to = findByPath(dest.gates, gatePath(src.gates, gid), dest.gateOrder)
      if (to && dest.gates[to]?.shape.kind === shape.kind) {
        out[s] ??= {}
        out[s][to] = structuredClone(shape)
      }
    }
  return out
}
