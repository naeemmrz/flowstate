import type { GroupRule, SampleDoc, WorkspaceDoc } from '@flowstate/state'
import { isUnstainedName } from '../compensation/spillover'
import { keywordLabel } from './samples'

/** The text a rule tests: the sample name, a keyword (`kw:`) or a tag (`tag:`). */
export function ruleValue(s: SampleDoc, field: string): string {
  if (field === 'name') return s.name
  if (field.startsWith('kw:')) return s.keywords[field.slice(3)] ?? ''
  if (field.startsWith('tag:')) return s.tags[field.slice(4)] ?? ''
  return ''
}

/** Why a rule cannot be used (empty value, bad regular expression), or null. */
export function ruleError(rule: GroupRule): string | null {
  if (!rule.value.trim()) return 'Enter a value to match'
  if (rule.op === 'regex')
    try {
      new RegExp(rule.value, 'i')
    } catch (e) {
      return `Not a valid regular expression: ${e instanceof Error ? e.message : String(e)}`
    }
  return null
}

/** Case-insensitive test of one sample; an unusable rule matches nothing. */
export function ruleMatcher(rule: GroupRule): (s: SampleDoc) => boolean {
  if (ruleError(rule)) return () => false
  const want = rule.value.trim().toLowerCase()
  if (rule.op === 'regex') {
    const re = new RegExp(rule.value, 'i')
    return (s) => re.test(ruleValue(s, rule.field))
  }
  if (rule.op === 'equals') return (s) => ruleValue(s, rule.field).trim().toLowerCase() === want
  return (s) => ruleValue(s, rule.field).toLowerCase().includes(want)
}

export const fieldLabel = (field: string): string =>
  field === 'name'
    ? 'Sample name'
    : field.startsWith('kw:')
      ? keywordLabel(field.slice(3))
      : field.startsWith('tag:')
        ? `Tag ${field.slice(4)}`
        : field

const OPS: Record<GroupRule['op'], string> = {
  contains: 'contains',
  equals: 'is',
  regex: 'matches',
}
export const opLabel = (op: GroupRule['op']): string => OPS[op]

/** `Tube name contains "Stim"`. */
export const describeRule = (rule: GroupRule): string =>
  `${fieldLabel(rule.field)} ${opLabel(rule.op)} ${rule.op === 'regex' ? `/${rule.value}/` : `"${rule.value}"`}`

/** Fields a rule can test: name, then keywords that differ between samples, then tags. */
export function ruleFields(samples: SampleDoc[]): string[] {
  const kws = new Set<string>()
  const tags = new Set<string>()
  for (const s of samples) {
    for (const k of Object.keys(s.keywords)) kws.add(k)
    for (const k of Object.keys(s.tags)) tags.add(k)
  }
  // Keywords with one value everywhere ($CYT, $PnN …) cannot split samples; keep those that vary.
  const varying = [...kws].filter((k) => new Set(samples.map((s) => s.keywords[k] ?? '')).size > 1)
  const byName = (a: string, b: string) =>
    Number(a.startsWith('$')) - Number(b.startsWith('$')) ||
    a.localeCompare(b, undefined, { numeric: true })
  return [
    'name',
    ...varying
      .filter((k) => !/^\$?P\d+[A-Z]+$/i.test(k))
      .sort(byName)
      .map((k) => `kw:${k}`),
    ...[...tags].sort().map((k) => `tag:${k}`),
  ]
}

/** Distinct non-empty values of a field, in sample order. */
export function fieldValues(samples: SampleDoc[], field: string): string[] {
  const seen = new Map<string, string>()
  for (const s of samples) {
    const v = ruleValue(s, field).trim()
    if (v && !seen.has(v.toLowerCase())) seen.set(v.toLowerCase(), v)
  }
  return [...seen.values()]
}

export interface RulePlan {
  /** Samples the rule matches. */
  matches: SampleDoc[]
  /** Matching samples now in another group (they move). */
  moves: SampleDoc[]
}

/** What a rule would do for `groupId` (null: a group not created yet). */
export function planRule(doc: WorkspaceDoc, rule: GroupRule, groupId: string | null): RulePlan {
  const test = ruleMatcher(rule)
  const matches = doc.sampleOrder.flatMap((id) => {
    const s = doc.samples[id]
    return s && test(s) ? [s] : []
  })
  return { matches, moves: matches.filter((s) => s.groupId !== groupId) }
}

/**
 * Where newly imported samples go by the groups' rules: the first rule group (in group order) that
 * matches, ahead of the group the file was imported into (the selected one). With `keepRuleGroup`
 * (a folder dropped as a group) samples imported straight into a rule group stay there.
 */
export function ruleMoves(
  doc: WorkspaceDoc,
  sampleIds: string[],
  keepRuleGroup = false,
): Map<string, string[]> {
  const rules = doc.groupOrder.flatMap((gid) => {
    const g = doc.groups[gid]
    return g?.rule && !ruleError(g.rule) ? [{ gid, test: ruleMatcher(g.rule) }] : []
  })
  const out = new Map<string, string[]>()
  if (rules.length === 0) return out
  for (const id of sampleIds) {
    const s = doc.samples[id]
    if (!s || (keepRuleGroup && doc.groups[s.groupId]?.rule)) continue
    const hit = rules.find((r) => r.test(s))
    if (hit && hit.gid !== s.groupId) out.set(hit.gid, [...(out.get(hit.gid) ?? []), id])
  }
  return out
}

/**
 * Rule-group moves after samples' tags or keywords changed: samples in the default group or in a
 * rule group whose rule they no longer match go to the first rule group they match. Samples placed
 * in a hand-made group stay put.
 */
export function ruleResort(
  doc: WorkspaceDoc,
  sampleIds: string[],
  defaultGroupId: string,
): Map<string, string[]> {
  const free = sampleIds.filter((id) => {
    const s = doc.samples[id]
    if (!s) return false
    const rule = doc.groups[s.groupId]?.rule
    if (rule) return ruleError(rule) !== null || !ruleMatcher(rule)(s)
    return s.groupId === defaultGroupId
  })
  return ruleMoves(doc, free)
}

const CONTROL_NAME = /(^|[^a-z])(comp|compensation|single[ _-]?stains?|ss|bead|beads)([^a-z]|$)/i

/** Every sample of a group is named like a compensation control (single stain or unstained). */
export function looksLikeControls(groupName: string, samples: SampleDoc[]): boolean {
  if (samples.length < 2) return false
  if (/comp|control|single/i.test(groupName)) return true
  return samples.every((s) => isUnstainedName(s.name) || CONTROL_NAME.test(s.name))
}
