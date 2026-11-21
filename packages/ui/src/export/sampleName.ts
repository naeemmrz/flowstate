import {
  type LayoutSheet,
  type LayoutStyle,
  scopeSamples,
  type WorkspaceDoc,
} from '@flowstate/state'

/** Characters that end a name part: a shared prefix is only cut just after one of these. */
const SEPARATORS = new Set(['_', '-', '.', ' '])

/**
 * The prefix every name starts with, cut back to the last separator in it so a name part is never
 * split ("Exp1_A-D12", "Exp1_A-D7" share "Exp1_A-", not "Exp1_A-D"). Empty for fewer than two
 * names or when the shared part holds no separator.
 */
export function sharedNamePrefix(names: readonly string[]): string {
  if (names.length < 2) return ''
  let prefix = names[0] ?? ''
  for (const n of names) {
    let i = 0
    while (i < prefix.length && i < n.length && prefix[i] === n[i]) i++
    prefix = prefix.slice(0, i)
    if (!prefix) return ''
  }
  let cut = prefix.length
  while (cut > 0 && !SEPARATORS.has(prefix[cut - 1] as string)) cut--
  return prefix.slice(0, cut)
}

export interface NameTrim {
  /** Text taken out wherever it appears (empty: none). */
  remove: string
  /** Prefix cut from the start (empty: none). */
  prefix: string
}

/** A sample's name with the trim applied; the full name when nothing would be left. */
export function trimSampleName(name: string, trim: NameTrim): string {
  let out = trim.remove ? name.replaceAll(trim.remove, '') : name
  if (trim.prefix && out.startsWith(trim.prefix)) out = out.slice(trim.prefix.length)
  out = out.trim()
  return out || name
}

/** Whether a layout style asks for sample names to be shortened at all. */
export const trimsNames = (style: Pick<LayoutStyle, 'trimSamplePrefix' | 'sampleNameRemove'>) =>
  !!style.trimSamplePrefix || !!style.sampleNameRemove

/**
 * The trim a layout applies to sample names on its pages: the text typed under "Remove from sample
 * names", then (when ticked) the prefix all the layout's samples still share after that.
 */
export function layoutNameTrim(
  doc: Pick<WorkspaceDoc, 'groups' | 'groupOrder' | 'samples' | 'sampleOrder'>,
  layout: Pick<LayoutSheet, 'groupId' | 'scope' | 'style'>,
): NameTrim {
  const remove = layout.style.sampleNameRemove ?? ''
  if (!layout.style.trimSamplePrefix) return { remove, prefix: '' }
  const names = scopeSamples(doc, layout.groupId, layout.scope).flatMap((id) => {
    const n = doc.samples[id]?.name
    return n === undefined ? [] : [remove ? n.replaceAll(remove, '') : n]
  })
  return { remove, prefix: sharedNamePrefix(names) }
}

/** The name a layout shows for a sample (in {sample}, plot titles and overlay legends). */
export function layoutSampleName(
  doc: Pick<WorkspaceDoc, 'groups' | 'groupOrder' | 'samples' | 'sampleOrder'>,
  layout: Pick<LayoutSheet, 'groupId' | 'scope' | 'style'>,
  sampleId: string,
): string {
  const name = doc.samples[sampleId]?.name ?? ''
  if (!name || !trimsNames(layout.style)) return name
  return trimSampleName(name, layoutNameTrim(doc, layout))
}
