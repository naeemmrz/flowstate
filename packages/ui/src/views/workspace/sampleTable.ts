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
  const count = (d: string) => first.split(d).length
  const d = [',', '\t', ';'].reduce((best, x) => (count(x) > count(best) ? x : best), ',')
  const header = splitLine(first, d)
  if (header.length < 2) return null
  return { header, rows: lines.slice(1).map((l) => splitLine(l, d)) }
}

const norm = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/\.(fcs|lmd)$/, '')

const KEY_NAMES = ['file', 'filename', 'file name', 'file_name', 'sample', 'sample name', 'name']

export interface TableMatch {
  /** Column that names the sample. */
  keyColumn: string
  /** Tag columns that will be added, in table order. */
  tags: string[]
  assignments: { id: string; key: string; value: string }[]
  matched: number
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
  const named = table.header.findIndex((h) => KEY_NAMES.includes(h.trim().toLowerCase()))
  const keyIdx = named >= 0 ? named : 0
  const byName = new Map(samples.map((s) => [norm(s.name), s.id]))
  const tagIdx = table.header
    .map((h, i) => [h.trim(), i] as const)
    .filter(([h, i]) => i !== keyIdx && h !== '')
  const assignments: TableMatch['assignments'] = []
  const unmatched: string[] = []
  const seen = new Set<string>()
  for (const row of table.rows) {
    const label = row[keyIdx] ?? ''
    const id = byName.get(norm(label))
    if (!id) {
      if (label) unmatched.push(label)
      continue
    }
    seen.add(id)
    for (const [h, i] of tagIdx) assignments.push({ id, key: h, value: row[i] ?? '' })
  }
  return {
    keyColumn: table.header[keyIdx] ?? '',
    tags: tagIdx.map(([h]) => h),
    assignments,
    matched: seen.size,
    unmatched,
  }
}
