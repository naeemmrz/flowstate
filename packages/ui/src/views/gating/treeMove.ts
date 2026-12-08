import { descendants, freeSiblingName, type GateDoc } from '@flowstate/state'
import { atom } from 'jotai'

/** Where a gate goes: under `parent`, optionally right before / after one of its children. */
export interface Place {
  parent: string | null
  before?: string
  after?: string
}

export type MovePlan =
  | { ok: true; name: string; text: string }
  | { ok: false; text: string }
  /** Nothing would change. */
  | null

/**
 * What moving gate `id` to `place` does, with the message to show: refused under its own branch;
 * a gate landing next to a sibling of the same name takes "name (2)" (paths must stay unique).
 */
export function planMove(
  gates: Record<string, GateDoc>,
  order: readonly string[],
  id: string,
  place: Place,
): MovePlan {
  const g = gates[id]
  if (!g) return null
  const { parent } = place
  if (parent !== null && (parent === id || descendants(gates, id).includes(parent)))
    return { ok: false, text: `Can't move ${g.name} inside its own subpopulation` }
  if (parent !== null && !gates[parent]) return null
  const ref = place.before ?? place.after
  if (ref !== undefined && (ref === id || gates[ref]?.parent !== parent)) return null
  const pname = parent ? (gates[parent]?.name ?? 'population') : 'All events'
  if (g.parent === parent) {
    if (ref === undefined) return null
    const sibs = order.filter((x) => gates[x]?.parent === parent)
    const i = sibs.indexOf(id)
    const j = sibs.indexOf(ref)
    // already there
    if (place.before !== undefined ? i === j - 1 : i === j + 1) return null
    const other = gates[ref]?.name ?? ''
    return {
      ok: true,
      name: g.name,
      text: `Moved ${g.name} ${place.before !== undefined ? 'above' : 'below'} ${other}`,
    }
  }
  const name = freeSiblingName(gates, parent, g.name, id)
  return {
    ok: true,
    name,
    text:
      name === g.name
        ? `Moved ${g.name} into ${pname}`
        : `Moved ${g.name} into ${pname} as “${name}”: ${pname} already has a population called ${g.name}`,
  }
}

/** One step up (-1) or down (1) among the gate's siblings; null at the end of the list. */
export function siblingStep(
  gates: Record<string, GateDoc>,
  order: readonly string[],
  id: string,
  dir: -1 | 1,
): Place | null {
  const g = gates[id]
  if (!g) return null
  const sibs = order.filter((x) => gates[x]?.parent === g.parent)
  const other = sibs[sibs.indexOf(id) + dir]
  if (other === undefined) return null
  return dir < 0 ? { parent: g.parent, before: other } : { parent: g.parent, after: other }
}

/** Which part of a row a drag is over: the top or bottom third places, the middle reparents. */
export function dropZone(offsetY: number, height: number): 'before' | 'into' | 'after' {
  if (height <= 0) return 'into'
  const f = offsetY / height
  return f < 1 / 3 ? 'before' : f > 2 / 3 ? 'after' : 'into'
}

/** A gate cut with Ctrl+X, waiting for Ctrl+V: the paste moves it instead of copying. */
export const cutAtom = atom<{ groupId: string; id: string } | null>(null)
