import {
  type HistoryEntry,
  publishRefs,
  storedFcsBytes,
  sweepFcsReport,
  useWorkspace,
} from '@flowstate/state'
import { askConfirm } from '../../design-system/confirm'
import { pendingFcsKeys } from '../../runtime'

/** `fcsKey`s inside a patch value (a sample, the samples map or a whole document). */
function patchKeys(v: unknown, out: Set<string>, depth = 0) {
  if (typeof v !== 'object' || v === null || depth > 3) return
  const k = (v as { fcsKey?: unknown }).fcsKey
  if (typeof k === 'string') return void out.add(k)
  for (const x of Object.values(v)) patchKeys(x, out, depth + 1)
}

const entryKeys = (e: HistoryEntry) => {
  const out = new Set<string>()
  for (const p of [...e.patches, ...e.inversePatches]) patchKeys(p.value, out)
  return out
}

/** Stored files only undo/redo still needs (their samples were removed from the document). */
export function undoOnlyKeys(): Set<string> {
  const { doc, history } = useWorkspace.getState()
  const live = new Set(Object.values(doc.samples).map((s) => s.fcsKey))
  for (const k of pendingFcsKeys) live.add(k)
  const out = new Set<string>()
  for (const e of [...history.past, ...history.future])
    for (const k of entryKeys(e)) if (!live.has(k)) out.add(k)
  return out
}

/**
 * Drop the undo steps that need `keys`: the most recent such step and everything before it, and
 * the redo list (a step in the middle cannot be removed on its own).
 */
export function forgetUndoFor(keys: Set<string>) {
  useWorkspace.setState((s) => {
    let cut = -1
    s.history.past.forEach((e, i) => {
      for (const k of entryKeys(e)) if (keys.has(k)) cut = i
    })
    return { history: { past: s.history.past.slice(cut + 1), future: [] } }
  })
}

export const fmtBytes = (n: number) =>
  n >= 1e9
    ? `${(n / 1e9).toFixed(1)} GB`
    : n >= 1e6
      ? `${Math.round(n / 1e6).toLocaleString()} MB`
      : `${Math.round(n / 1e3).toLocaleString()} kB`

/**
 * Delete stored files nothing references. Files kept only so removed samples can come back with
 * undo are freed too when `ask` agrees (that undo history is then dropped). Returns the message.
 */
export async function freeStorage(
  ask: (message: string) => boolean | Promise<boolean> = (m) =>
    askConfirm({
      title: 'Free storage kept for Undo?',
      message: m,
      confirmLabel: 'Free it',
      danger: true,
    }),
): Promise<string> {
  const own = useWorkspace.getState().doc.id
  const first = await sweepFcsReport([], own)
  let { files, bytes } = first
  const held = undoOnlyKeys()
  let kept = 0
  if (held.size > 0) {
    const heldBytes = await storedFcsBytes(held)
    if (
      heldBytes > 0 &&
      (await ask(
        `${fmtBytes(heldBytes)} ${held.size === 1 ? 'is' : 'are'} kept so removed samples can come back with Undo. Free ${held.size === 1 ? 'it' : 'them'} now? Undo will no longer go back past those removals.`,
      ))
    ) {
      forgetUndoFor(held)
      await publishRefs().catch(() => undefined)
      const second = await sweepFcsReport([], own)
      files += second.files
      bytes += second.bytes
    } else kept = heldBytes
  }
  const usage = await navigator.storage
    ?.estimate?.()
    .then((e) => e.usage ?? null)
    .catch(() => null)
  return [
    `Freed ${files} stored file${files === 1 ? '' : 's'}${bytes > 0 ? ` (${fmtBytes(bytes)})` : ''}`,
    kept > 0 ? `${fmtBytes(kept)} kept for undo` : null,
    typeof usage === 'number' ? `${fmtBytes(usage)} in use` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}
