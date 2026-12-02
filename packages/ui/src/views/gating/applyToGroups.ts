import { descendants, type GateDoc, type WorkspaceDoc } from '@flowstate/state'

export interface GroupApplication {
  groupId: string
  name: string
  /** New gates, parents before children. */
  adds: GateDoc[]
  /** Gates the group already has at the same place (same name, parent and axes): their shape is replaced. */
  updates: { id: string; shape: GateDoc['shape'] }[]
  /** Cluster gates the group has already, under a different name here: renamed to match. */
  renames: { id: string; name: string }[]
  /** Why the group is left out (a sample lacks a channel), or null. */
  skipped: string | null
}

/**
 * Plan for applying gates of one group to every other group: the chosen gates, the gates above
 * them (so each lands under the right parent) and everything below them. A gate the target group
 * already has at the same place is brought to the new shape; the others are added. Groups with a
 * sample that lacks a channel the gates use are left out. Cluster gates are not carried over.
 */
/** Identity of a gate made from a cluster run: the run, the cluster-id column and the cluster. */
const clusterKey = (g: GateDoc): string | null =>
  g.stepId &&
  g.dims.length === 1 &&
  g.shape.kind === 'range' &&
  g.shape.x[0] !== null &&
  g.shape.x[1] !== null
    ? `${g.stepId}|${g.dims[0]?.param}|${Math.round((g.shape.x[0] + g.shape.x[1]) / 2)}`
    : null

export function planApplyToGroups(
  doc: Pick<WorkspaceDoc, 'groups' | 'groupOrder' | 'samples' | 'sampleOrder'>,
  fromGroup: string,
  gateIds: string[],
  makeId: () => string = () => crypto.randomUUID(),
  /** Shapes tailored for the sample on screen (gate id to shape): what the user sees is applied. */
  tailored?: Record<string, GateDoc['shape']>,
): GroupApplication[] {
  const src = doc.groups[fromGroup]
  if (!src) return []
  const want = new Set<string>()
  for (const id of gateIds) {
    if (!src.gates[id]) continue
    for (
      let cur: GateDoc | undefined = src.gates[id];
      cur;
      cur = cur.parent ? src.gates[cur.parent] : undefined
    )
      want.add(cur.id)
    for (const d of descendants(src.gates, id)) want.add(d)
  }
  // quadrants made together move together; boolean gates need the gates they combine (and theirs)
  for (let grew = true; grew; ) {
    grew = false
    for (const id of [...want]) {
      const g = src.gates[id]
      if (!g) continue
      const more: string[] = []
      if (g.quadId)
        more.push(
          ...Object.values(src.gates)
            .filter((x) => x.quadId === g.quadId)
            .map((x) => x.id),
        )
      if (g.shape.kind === 'boolean') more.push(...g.shape.operands)
      for (const m of more)
        for (
          let cur: GateDoc | undefined = src.gates[m];
          cur;
          cur = cur.parent ? src.gates[cur.parent] : undefined
        )
          if (!want.has(cur.id)) {
            want.add(cur.id)
            grew = true
          }
    }
  }
  const chain = src.gateOrder.filter((id) => want.has(id))
  const needed = new Set(chain.flatMap((id) => (src.gates[id]?.dims ?? []).map((d) => d.param)))
  const out: GroupApplication[] = []
  for (const gid of doc.groupOrder) {
    if (gid === fromGroup) continue
    const g = doc.groups[gid]
    if (!g) continue
    const samples = doc.sampleOrder.map((id) => doc.samples[id]).filter((s) => s?.groupId === gid)
    if (samples.length === 0) continue
    const missing = [...needed].find((p) =>
      samples.some((s) => !s?.params.some((q) => q.name === p)),
    )
    if (missing) {
      out.push({
        groupId: gid,
        name: g.name,
        adds: [],
        updates: [],
        renames: [],
        skipped: `no channel ${missing}`,
      })
      continue
    }
    const map = new Map<string, string>()
    const used = new Set<string>()
    const adds: GateDoc[] = []
    const updates: GroupApplication['updates'] = []
    const renames: GroupApplication['renames'] = []
    const axes = (x: GateDoc) => x.dims.map((d) => d.param).join('|')
    for (const id of chain) {
      const base = src.gates[id] as GateDoc
      const own = tailored?.[id]
      const sg = own && base.shape.kind !== 'boolean' ? { ...base, shape: own } : base
      const parent = sg.parent ? (map.get(sg.parent) ?? null) : null
      const ck = clusterKey(sg)
      const same = Object.values(g.gates).find((x) =>
        used.has(x.id)
          ? false
          : ck !== null
            ? clusterKey(x) === ck
            : x.name === sg.name && x.parent === parent && axes(x) === axes(sg) && !x.stepId,
      )
      if (same) {
        used.add(same.id)
        map.set(id, same.id)
        if (ck !== null) {
          if (same.name !== sg.name) renames.push({ id: same.id, name: sg.name })
          continue
        }
        if (sg.shape.kind !== 'boolean' && JSON.stringify(same.shape) !== JSON.stringify(sg.shape))
          updates.push({ id: same.id, shape: sg.shape })
        continue
      }
      const nid = makeId()
      map.set(id, nid)
      if (sg.shape.kind === 'boolean' && sg.shape.operands.some((o) => !map.has(o))) {
        map.delete(id)
        continue
      }
      const shape =
        sg.shape.kind === 'boolean'
          ? { ...sg.shape, operands: sg.shape.operands.map((o) => map.get(o) as string) }
          : sg.shape
      adds.push({ ...sg, id: nid, parent, shape })
    }
    out.push({ groupId: gid, name: g.name, adds, updates, renames, skipped: null })
  }
  return out
}
