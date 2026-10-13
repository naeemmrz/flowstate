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
