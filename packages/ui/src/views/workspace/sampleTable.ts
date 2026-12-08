/** Parsing and matching of a sample table (CSV/TSV): one row per sample, one column per tag. */

export interface SampleTable {
  header: string[]
  rows: string[][]
}

function splitLine(line: string, d: string): string[] {
  const out: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i] as string
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"'
        i++
      } else if (c === '"') quoted = false
      else cur += c
    } else if (c === '"') quoted = true
    else if (c === d) {
      out.push(cur.trim())
      cur = ''
    } else cur += c
  }
  out.push(cur.trim())
  return out
}

/** Reads a delimited text (comma, tab or semicolon, found from the header line). Null when it has no data row. */
export function parseSampleTable(text: string): SampleTable | null {
  const lines = text
    .replace(/^﻿/, '')
    .split(/\r\n?|\n/)
    .filter((l) => l.trim() !== '')
  const first = lines[0]
  if (!first || lines.length < 2) return null
  // the delimiter that splits every line into the same number of cells (a comma inside a text
  // cell of a tab-separated file must not win); else the one that splits the header most
  const sample = lines.slice(0, 12)
  const counts = (d: string) => sample.map((l) => splitLine(l, d).length)
  const consistent = ['\t', ';', ','].filter((d) => {
    const c = counts(d)
    return (c[0] ?? 0) > 1 && c.every((n) => n === c[0])
  })
  const d =
    consistent.sort((x, y) => (counts(y)[0] ?? 0) - (counts(x)[0] ?? 0))[0] ??
    [',', '\t', ';'].reduce(
      (best, x) => ((counts(x)[0] ?? 0) > (counts(best)[0] ?? 0) ? x : best),
      ',',
    )
  const header = splitLine(first, d)
  if (header.length < 2) return null
  return { header, rows: lines.slice(1).map((l) => splitLine(l, d)) }
}

/** Name without folders and extension, lower case. */
const norm = (s: string) =>
  (s.trim().split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.(fcs|lmd)$/, '')

const KEY_NAMES = ['file', 'filename', 'file name', 'file_name', 'sample', 'sample name', 'name']

export interface TableMatch {
  /** Column that names the sample. */
  keyColumn: string
  /** Tag columns that will be added, in table order. */
  tags: string[]
  assignments: { id: string; key: string; value: string }[]
  matched: number
  /** Rows naming a sample already named by an earlier row (the later one wins). */
  duplicates: number
  /** Table rows naming no sample in the project. */
  unmatched: string[]
}

/**
 * Matches table rows to samples by name (the key column: "file", "sample", "name" or the first
 * column; extensions and case are ignored) and lists the tag values to set.
 */
export function matchSampleTable(
  table: SampleTable,
  samples: { id: string; name: string }[],
): TableMatch {
  // the most specific key name wins ("file" before "sample" before "name"), not the leftmost
  const named = KEY_NAMES.map((k) =>
    table.header.findIndex((h) => h.trim().toLowerCase() === k),
  ).find((i) => i >= 0)
  const keyIdx = named ?? 0
  // a name that matches exactly (case included) beats one that matches only by case
  const exact = new Map(samples.map((s) => [s.name.replace(/\.(fcs|lmd)$/i, ''), s.id]))
  const byName = new Map(samples.map((s) => [norm(s.name), s.id]))
  const find = (label: string) => {
    const base = (label.trim().split(/[\\/]/).pop() ?? '').replace(/\.(fcs|lmd)$/i, '')
    return exact.get(base) ?? byName.get(norm(label))
  }
  const tagIdx = table.header
    .map((h, i) => [h.trim(), i] as const)
    .filter(([h, i]) => i !== keyIdx && h !== '')
  const assignments: TableMatch['assignments'] = []
  const unmatched: string[] = []
  const seen = new Set<string>()
  let duplicates = 0
  for (const row of table.rows) {
    const label = row[keyIdx] ?? ''
    const id = find(label)
    if (!id) {
      if (label) unmatched.push(label)
      continue
    }
    if (seen.has(id)) duplicates++
    seen.add(id)
    // an empty cell leaves the sample's tag as it is
    for (const [h, i] of tagIdx)
      if ((row[i] ?? '') !== '') assignments.push({ id, key: h, value: row[i] ?? '' })
  }
  return {
    keyColumn: table.header[keyIdx] ?? '',
    tags: tagIdx.map(([h]) => h),
    assignments,
    matched: seen.size,
    duplicates,
    unmatched,
  }
}

/**
 * Space to add after the last column so the table's farthest scroll puts a column start at the
 * edge of the pinned columns (none is then half covered, a number such as 290,172 read as "72").
 * `starts` are the scrolling columns' left edges in table coordinates, `pin` the pinned width.
 */
export function scrollTail(starts: number[], pin: number, width: number, view: number): number {
  const max = width - view
  if (max <= 0) return 0
  const next = starts.filter((s) => s >= max + pin - 0.5).sort((a, b) => a - b)[0]
  return next === undefined ? 0 : Math.max(0, Math.round(next - max - pin))
}

/**
 * A sample name as a shrinking head and a tail that always shows: a narrow Name column cuts it in
 * the middle ("101_DEN…_E01_008_clean"), keeping the end that tells files of a run apart.
 */
export function nameParts(name: string): [string, string] {
  const n = Math.min(16, Math.floor(name.length / 2))
  return [name.slice(0, name.length - n), name.slice(name.length - n)]
}
