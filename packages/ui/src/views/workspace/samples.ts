import type { SampleDoc } from '@flowstate/state'

/** A sample is a duplicate when an earlier one has the same name and event count. */
export function findDuplicates(samples: Pick<SampleDoc, 'id' | 'name' | 'nEvents'>[]): Set<string> {
  const seen = new Map<string, string>()
  const dups = new Set<string>()
  for (const s of samples) {
    const key = `${s.name.toLowerCase()}|${s.nEvents}`
    if (seen.has(key)) dups.add(s.id)
    else seen.set(key, s.id)
  }
  return dups
}

export type SortKey =
  | 'name'
  | 'nEvents'
  | 'params'
  | 'cyt'
  | 'date'
  | 'group'
  | `kw:${string}`
  | `tag:${string}`
export interface Sort {
  key: SortKey
  dir: 'asc' | 'desc'
}

export function cellValue(
  s: SampleDoc,
  key: SortKey,
  groupName: (id: string) => string,
): string | number {
  switch (key) {
    case 'name':
      return s.name
    case 'nEvents':
      return s.nEvents
    case 'params':
      return s.params.length
    case 'cyt':
      return s.keywords.$CYT ?? ''
    case 'date':
      return s.keywords.$DATE ?? ''
    case 'group':
      return groupName(s.groupId)
    default:
      if (key.startsWith('kw:')) return s.keywords[key.slice(3)] ?? ''
      if (key.startsWith('tag:')) return s.tags[key.slice(4)] ?? ''
      return ''
  }
}

export function sortSamples(
  samples: SampleDoc[],
  sort: Sort | null,
  groupName: (id: string) => string,
): SampleDoc[] {
  if (!sort) return samples
  const dir = sort.dir === 'asc' ? 1 : -1
  return [...samples].sort((a, b) => {
    const x = cellValue(a, sort.key, groupName)
    const y = cellValue(b, sort.key, groupName)
    if (typeof x === 'number' && typeof y === 'number') return (x - y) * dir
    return (
      String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' }) * dir
    )
  })
}

/** Ids between two clicked rows (inclusive) in the displayed order, for shift-click selection. */
export function rangeBetween(order: string[], a: string, b: string): string[] {
  const i = order.indexOf(a)
  const j = order.indexOf(b)
  if (i < 0 || j < 0) return [b]
  return order.slice(Math.min(i, j), Math.max(i, j) + 1)
}

export const isFcsName = (n: string) => /\.(fcs|lmd)$/i.test(n)
/** FlowJo workspace or Gating-ML document (opened in the workspace import, not as FCS). */
export const isWorkspaceName = (n: string) => /\.(wsp|xml)$/i.test(n)

/** Union of keyword names across samples, for the column picker (stable order, $-keywords first). */
export function keywordNames(samples: SampleDoc[]): string[] {
  const set = new Set<string>()
  for (const s of samples) for (const k of Object.keys(s.keywords)) set.add(k)
  return [...set].sort(
    (a, b) => Number(b.startsWith('$')) - Number(a.startsWith('$')) || a.localeCompare(b),
  )
}

export function tagNames(samples: SampleDoc[]): string[] {
  const set = new Set<string>()
  for (const s of samples) for (const k of Object.keys(s.tags)) set.add(k)
  return [...set].sort()
}

/** `name`, or `name 2`, `name 3`… when it is already taken (case-insensitive). */
export function uniqueName(name: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((t) => t.toLowerCase()))
  if (!used.has(name.toLowerCase())) return name
  for (let i = 2; ; i++) if (!used.has(`${name} ${i}`.toLowerCase())) return `${name} ${i}`
}

/** Keywords most people want as columns, offered first in the picker. */
export const COMMON_KEYWORDS = [
  '$DATE',
  '$CYT',
  '$OP',
  'TUBE NAME',
  'EXPERIMENT NAME',
  '$FIL',
  '$TOT',
]
const isParamKeyword = (k: string) => /^\$?P\d+[A-Z]+$/i.test(k)

/**
 * Keyword names for the column picker, filtered by `query`: the common ones first (in
 * `COMMON_KEYWORDS` order), then the rest alphabetically, then the per-parameter `$PnX` ones.
 */
export function keywordPickerSections(
  names: string[],
  query = '',
): { label: string; names: string[] }[] {
  const q = query.trim().toLowerCase()
  const hits = names.filter((n) => !q || n.toLowerCase().includes(q))
  const upper = new Map(hits.map((n) => [n.toUpperCase(), n]))
  const common = COMMON_KEYWORDS.flatMap((c) => {
    const n = upper.get(c)
    return n ? [n] : []
  })
  const rest = hits.filter((n) => !common.includes(n))
  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })
  return [
    { label: 'Common', names: common },
    { label: 'Keywords', names: rest.filter((n) => !isParamKeyword(n)).sort(byName) },
    { label: 'Parameter keywords ($PnX)', names: rest.filter(isParamKeyword).sort(byName) },
  ].filter((s) => s.names.length > 0)
}

/** Friendly names for common FCS keywords (the raw keyword stays in the tooltip). */
const KEYWORD_LABELS: Record<string, string> = {
  $DATE: 'Date',
  $CYT: 'Cytometer',
  $CYTSN: 'Cytometer serial',
  $BTIM: 'Start time',
  $ETIM: 'End time',
  $TOT: 'Events',
  $PAR: 'Parameters',
  $SRC: 'Source',
  $FIL: 'File',
  $OP: 'Operator',
  $INST: 'Institution',
  $SMNO: 'Specimen',
  $PROJ: 'Project',
  $COM: 'Comment',
  $CELLS: 'Cells',
  $VOL: 'Volume',
  'TUBE NAME': 'Tube name',
  'EXPERIMENT NAME': 'Experiment name',
}
export const keywordLabel = (k: string): string => KEYWORD_LABELS[k.toUpperCase()] ?? k

/** The default group is stored as "All Samples" in older documents; shown in sentence case. */
export const groupLabel = (name: string): string => (name === 'All Samples' ? 'All samples' : name)

/** 1st, 2nd, 3rd, 4th, 11th, 21st … */
export function ordinal(n: number): string {
  const t = n % 100
  const u = n % 10
  const suf = t >= 11 && t <= 13 ? 'th' : u === 1 ? 'st' : u === 2 ? 'nd' : u === 3 ? 'rd' : 'th'
  return `${n.toLocaleString()}${suf}`
}

/** Tooltip of a subsampled sample: which events are loaded, and what that means for counts. */
export const subsampleNote = (every: number): string =>
  `Subsample: every ${ordinal(every)} event of the file is loaded; counts are from ${
    every === 2 ? 'half' : `1/${every.toLocaleString()} of`
  } the events`

/** Parameters of a file, without the columns analysis runs add to it. */
export function measuredParams(
  params: readonly { name: string }[],
  steps: Record<string, { columns?: string[] }>,
): number {
  const derived = new Set(Object.values(steps).flatMap((st) => st.columns ?? []))
  return params.filter((p) => !derived.has(p.name)).length
}

/** A matrix as the Compensation view names it: a file's own is "Spillover matrix from the file (…)". */
export function compLabel(c: { name: string; origin?: string }): string {
  return c.origin === 'acquisition'
    ? `Spillover matrix from the file (${c.name.replace(/ \(acquisition\)$/, '')})`
    : c.name
}
