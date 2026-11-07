/**
 * Comparing the groups of a chart: which test runs for which design, pairing by a key, multiple-
 * comparison adjustment. The numbers come from stats.ts / multcomp.ts; this file decides what is
 * compared and what is left out (and says so). Formulas and references: docs/guide/charts.md.
 */
import { dunnettP, dunnettQuantile, tukeyQuantile, tukeyUpper } from './multcomp'
import {
  adjustBH,
  adjustHolm,
  adjustSidak,
  anova,
  friedman,
  kruskalWallis,
  mannWhitney,
  mean,
  pairedT,
  type RmResult,
  rmAnova,
  type TestResult,
  tTwoSided,
  twoWayAnova,
  variance,
  welch,
  wilcoxon,
} from './stats'

export type TestFamily = 'parametric' | 'nonparametric'
export type Adjust = 'bh' | 'holm' | 'sidak' | 'tukey' | 'dunnett'
/** `strict`: a pair key must name exactly one sample per group; `average`: replicates are averaged per key. */
export type PairMode = 'strict' | 'average'

export interface CompareGroup {
  /** Stable identifier (group id or keyword value); defaults to the name. */
  key?: string
  name: string
  values: number[]
  /** Pairing key per value (the paired test matches equal keys across groups). */
  pairs?: (string | undefined)[]
  /** Sample names per value, for the list of dropped samples. */
  labels?: string[]
  /** Level of the second factor per value (two-way ANOVA). */
  levels?: (string | undefined)[]
}

export interface CompareOptions {
  family?: TestFamily
  adjust?: Adjust
  paired?: boolean
  pairing?: PairMode
  /** Name of the pairing key for messages ("Donor"). */
  pairName?: string
  /** Index (in `groups`) of the control group for Dunnett's test. */
  control?: number
  /** Two-way ANOVA over the groups (factor A) and the groups' `levels` (factor B); names for the rows. */
  twoWay?: { nameA: string; nameB: string }
}

export interface ComparisonRow {
  /** Indices of the groups compared; omnibus tests list every group (a = -1). */
  a: number
  b: number
  nameA: string
  nameB: string
  nA: number
  nB: number
  test: string
  statistic: number
  p: number
  /** Adjusted p (pairwise comparisons of more than two groups); else the same as p. */
  adj: number
  /** Name of the adjustment behind `adj` ('' when none was needed). */
  adjustment: string
  /** The row the brackets use (the chosen family's pairwise test). */
  bracket: boolean
  omnibus: boolean
  method?: string
  /** Degrees of freedom as text ("7.36", "2, 9"); '' when the test has none. */
  df: string
  /** Difference A - B, its 95 % CI and how the CI was made. */
  diff?: number
  ci?: [number, number]
  ciName?: string
  effect?: number
  effectName?: string
  /** Greenhouse-Geisser epsilon (repeated-measures ANOVA) and the p value without that correction. */
  epsilon?: number
  pUncorrected?: number
  note?: string
  /** Replicates were averaged per pairing key: n counts keys. */
  means?: boolean
}

export interface Dropped {
  group: string
  label: string
  reason: string
}

export interface CompareOutcome {
  rows: ComparisonRow[]
  /** Short remarks for the figure and the statistics table. */
  notes: string[]
  /** Samples that did not enter a paired test. */
  dropped: Dropped[]
  /** Set when the paired design is invalid: no paired test was run. */
  error?: string
  /** Names of the groups left out (n < 2). */
  excluded: string[]
}

export const ADJUST_NAME: Record<Adjust, string> = {
  bh: 'Benjamini-Hochberg',
  holm: 'Holm',
  sidak: '\u0160id\u00e1k',
  tukey: 'Tukey HSD',
  dunnett: 'Dunnett',
}

const dfText = (df: TestResult['df']): string => {
  const f = (x: number) => String(Number(x.toFixed(4)))
  return df === undefined ? '' : Array.isArray(df) ? `${f(df[0])}, ${f(df[1])}` : f(df)
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

interface Aligned {
  error?: string
  dropped: Dropped[]
  notes: string[]
  /** values[g][k]: group g at key k (replicate means in `average` mode). */
  values?: number[][]
}

/**
 * Lines the groups up by their pairing key. Strict: every key must name exactly one sample in
 * every group, otherwise no paired test is run and the offenders are listed. Average: replicates
 * of a key are averaged, keys missing from a group are dropped (and listed).
 */
export function alignPairs(groups: CompareGroup[], mode: PairMode, pairName: string): Aligned {
  const where = groups.map((g) => {
    const m = new Map<string, number[]>()
    const keyless: number[] = []
    for (const [i] of g.values.entries()) {
      const k = g.pairs?.[i]?.trim()
      if (!k) keyless.push(i)
      else m.set(k, [...(m.get(k) ?? []), i])
    }
    return { m, keyless }
  })
  const keys: string[] = []
  for (const w of where) for (const k of w.m.keys()) if (!keys.includes(k)) keys.push(k)
  const label = (g: CompareGroup, i: number) => g.labels?.[i] ?? `sample ${i + 1}`
  const parts: string[] = []
  const dropped: Dropped[] = []
  const usable: string[] = []
  for (const k of keys) {
    let ok = true
    const have = groups.flatMap((_g, gi) => (where[gi]?.m.has(k) ? [gi] : []))
    for (const [gi, g] of groups.entries()) {
      const at = where[gi]?.m.get(k) ?? []
      if (at.length === 0) {
        ok = false
        parts.push(`${k} has no ${g.name}`)
        for (const hv of have)
          for (const i of where[hv]?.m.get(k) ?? [])
            dropped.push({
              group: (groups[hv] as CompareGroup).name,
              label: label(groups[hv] as CompareGroup, i),
              reason: `no ${g.name} sample for ${pairName} ${k}`,
            })
      } else if (at.length > 1) {
        if (mode === 'strict') {
          ok = false
          parts.push(`${k} has ${at.length} ${g.name} samples`)
          for (const i of at)
            dropped.push({
              group: g.name,
              label: label(g, i),
              reason: `${at.length} ${g.name} samples share ${pairName} ${k}`,
            })
        }
      }
    }
    if (ok) usable.push(k)
  }
  for (const [gi, g] of groups.entries())
    for (const i of where[gi]?.keyless ?? []) {
      parts.push(`${label(g, i)} has no ${pairName} value`)
      dropped.push({ group: g.name, label: label(g, i), reason: `no ${pairName} value` })
    }
  // a sample listed once even when two groups lack its key
  const seen = new Set<string>()
  const uniq = dropped.filter((d) => {
    const id = `${d.group}\u0000${d.label}`
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
  const uniqParts = [...new Set(parts)]
  if (mode === 'strict' && uniqParts.length > 0) {
    const shown = uniqParts.slice(0, 4).join('; ')
    const more = uniqParts.length > 4 ? `; and ${uniqParts.length - 4} more` : ''
    return {
      error: `Pairing by ${pairName} is not one-to-one: ${shown}${more}`,
      dropped: uniq,
      notes: [],
    }
  }
  const values = groups.map((g, gi) =>
    usable.map((k) => {
      const at = where[gi]?.m.get(k) ?? []
      return mean(at.map((i) => g.values[i] as number))
    }),
  )
  const notes: string[] = []
  if (mode === 'average')
    notes.push(`Replicates averaged per ${pairName}: n = ${plural(usable.length, 'key')}`)
  if (uniq.length > 0)
    notes.push(`${plural(uniq.length, 'sample')} left out of the paired tests (listed below)`)
  return { dropped: uniq, notes, values }
}

const hedgesPair = (x: number[], y: number[]): { diff: number; g: number } => {
  const dfp = x.length + y.length - 2
  const sp = Math.sqrt(((x.length - 1) * variance(x) + (y.length - 1) * variance(y)) / dfp)
  const diff = mean(x) - mean(y)
  return { diff, g: sp > 0 ? (diff / sp) * (1 - 3 / (4 * dfp - 1)) : Number.NaN }
}

/**
 * Every comparison of a chart's groups. Two groups give both tests of the family pair (Welch and
 * Mann-Whitney, or paired t and Wilcoxon); more than two give the omnibus test of the chosen design
 * (ANOVA or Kruskal-Wallis; repeated-measures ANOVA or Friedman when paired) and all pairwise tests
 * adjusted for multiple comparisons (Benjamini-Hochberg, Holm, Tukey HSD, or Dunnett against a
 * control). Brackets use the chosen family's pairwise rows. Groups with fewer than 2 values are left
 * out, with a note.
 */
function compareOneWay(groups: CompareGroup[], o: CompareOptions): CompareOutcome {
  const family = o.family ?? 'parametric'
  const paired = !!o.paired
  const out: CompareOutcome = { rows: [], notes: [], dropped: [], excluded: [] }
  const live = groups.map((x, i) => [x, i] as const).filter(([x]) => x.values.length > 0)
  const small = live.filter(([x]) => x.values.length < 2)
  for (const [x] of small) out.excluded.push(x.name)
  if (small.length > 0)
    out.notes.push(
      small.length <= 3
        ? `${small.map(([x]) => x.name).join(', ')} ${small.length === 1 ? 'has' : 'have'} n = 1: left out of the tests`
        : `${small.length} groups have n = 1: left out of the tests`,
    )
  const g = live.filter(([x]) => x.values.length >= 2)
  if (g.length < 2) return out

  let adjust: Adjust = o.adjust ?? 'bh'
  if ((adjust === 'tukey' || adjust === 'dunnett') && (family !== 'parametric' || paired)) {
    out.notes.push(
      `${ADJUST_NAME[adjust]} needs the parametric unpaired design: ${ADJUST_NAME.bh} used`,
    )
    adjust = 'bh'
  }

  if (g.length === 2 && (adjust === 'tukey' || adjust === 'dunnett'))
    out.notes.push(
      `${ADJUST_NAME[adjust]} with two groups is the Welch t-test (no pooled variance across groups): Welch t-test shown`,
    )

  // paired design: line the samples up first
  let cols: number[][] = g.map(([x]) => x.values)
  let means = false
  if (paired) {
    const al = alignPairs(
      g.map(([x]) => x),
      o.pairing ?? 'strict',
      o.pairName ?? 'key',
    )
    out.dropped = al.dropped
    if (al.error) {
      out.error = al.error
      return out
    }
    out.notes.push(...al.notes)
    cols = al.values as number[][]
    means = o.pairing === 'average'
    if ((cols[0]?.length ?? 0) < 2) {
      out.notes.push('Paired tests need at least 2 pairs')
      return out
    }
  }

  const k = g.length
  const idx = g.map(([, i]) => i)
  const nameOf = (i: number) => groups[i]?.name ?? 'all'
  const row = (
    i: number,
    j: number,
    nA: number,
    nB: number,
    t: TestResult,
    bracket: boolean,
    adjustment = '',
  ): ComparisonRow => {
    const rank = /Mann|Wilcoxon/.test(t.test)
    return {
      a: i,
      b: j,
      nameA: i < 0 ? 'all groups' : nameOf(i),
      nameB: i < 0 ? '' : nameOf(j),
      nA,
      nB,
      test: t.test,
      statistic: t.statistic,
      p: t.p,
      adj: t.p,
      adjustment,
      bracket,
      omnibus: i < 0,
      df: dfText(t.df),
      ...(t.method ? { method: t.method } : {}),
      ...(t.diff !== undefined ? { diff: t.diff } : {}),
      ...(t.ci ? { ci: t.ci, ciName: rank ? 'Hodges-Lehmann' : 't' } : {}),
      ...(t.effect !== undefined ? { effect: t.effect, effectName: t.effectName ?? '' } : {}),
      ...((t as RmResult).epsilon !== undefined
        ? {
            epsilon: (t as RmResult).epsilon as number,
            pUncorrected: (t as RmResult).pUncorrected as number,
          }
        : {}),
      ...(t.note ? { note: t.note } : {}),
      ...(means ? { means: true } : {}),
    }
  }
  const noteOf = (r: ComparisonRow) => {
    if (r.note && !r.omnibus) out.notes.push(`${r.nameA} vs ${r.nameB}: ${r.note}`)
    else if (r.note) out.notes.push(`${r.test}: ${r.note}`)
  }

  const pairs: [number, number][] = []
  for (let x = 0; x < k; x++) for (let y = x + 1; y < k; y++) pairs.push([x, y])
  const pairTest = (x: number, y: number, f: TestFamily): TestResult => {
    const a = cols[x] as number[]
    const b = cols[y] as number[]
    if (paired) return f === 'parametric' ? pairedT(a, b) : wilcoxon(a, b)
    return f === 'parametric' ? welch(a, b) : mannWhitney(a, b)
  }
  const n = (x: number) => (cols[x] as number[]).length

  // omnibus
  if (k > 2) {
    const om = paired
      ? family === 'parametric'
        ? rmAnova(cols)
        : friedman(cols)
      : family === 'parametric'
        ? anova(cols)
        : kruskalWallis(cols)
    const r: ComparisonRow = {
      ...row(-1, -1, paired ? n(0) : cols.reduce((s, x) => s + x.length, 0), 0, om, false),
      nameA: paired ? 'all conditions' : 'all groups',
    }
    out.rows.push(r)
    noteOf(r)
  }

  if (k > 2 && (adjust === 'tukey' || adjust === 'dunnett')) {
    // pooled-variance procedures on the ANOVA error term
    const N = cols.reduce((s, x) => s + x.length, 0)
    const dfe = N - k
    const mse = cols.reduce((s, x) => s + (x.length - 1) * variance(x), 0) / dfe
    const ctlPos = Math.max(0, idx.indexOf(o.control ?? -1))
    const list = adjust === 'tukey' ? pairs : pairs.filter(([x, y]) => x === ctlPos || y === ctlPos)
    const rows: ComparisonRow[] = []
    const treated = Array.from({ length: k }, (_, i) => i).filter((i) => i !== ctlPos)
    const lambdas = treated.map((i) => Math.sqrt(n(i) / (n(i) + n(ctlPos))))
    // one critical value per procedure; the CI of a pair is diff +/- crit * SE (Tukey: q / sqrt 2)
    const crit =
      mse > 0
        ? adjust === 'tukey'
          ? tukeyQuantile(0.05, k, dfe) / Math.SQRT2
          : dunnettQuantile(0.05, lambdas, dfe)
        : Number.NaN
    for (const [x0, y0] of list) {
      // Dunnett rows read "control vs group"
      const [x, y] = adjust === 'dunnett' && y0 === ctlPos ? [y0, x0] : [x0, y0]
      const xs = cols[x] as number[]
      const ys = cols[y] as number[]
      const hp = hedgesPair(xs, ys)
      const seT = Math.sqrt(mse * (1 / xs.length + 1 / ys.length))
      const t = mse > 0 ? hp.diff / seT : hp.diff === 0 ? 0 : Number.NaN
      // Tukey's q is the studentized range: positive (|t| * sqrt 2); the sign is in the difference
      const stat = adjust === 'tukey' ? Math.abs(t) * Math.SQRT2 : t
      const pRaw = Number.isFinite(t) ? tTwoSided(t, dfe) : Number.NaN
      const pAdj = !Number.isFinite(t)
        ? Number.NaN
        : adjust === 'tukey'
          ? tukeyUpper(Math.abs(stat), k, dfe)
          : dunnettP(t, lambdas, dfe)
      const r = row(
        idx[x] as number,
        idx[y] as number,
        xs.length,
        ys.length,
        {
          test: adjust === 'tukey' ? 'Tukey HSD' : 'Dunnett',
          statistic: stat,
          p: pRaw,
          df: dfe,
          diff: hp.diff,
          ...(Number.isFinite(crit)
            ? { ci: [hp.diff - crit * seT, hp.diff + crit * seT] as [number, number] }
            : {}),
          effect: hp.g,
          effectName: 'Hedges g',
        },
        true,
        ADJUST_NAME[adjust],
      )
      r.adj = pAdj
      if (r.ci) r.ciName = adjust === 'tukey' ? 'Tukey' : 'Dunnett'
      rows.push(r)
    }
    out.rows.push(...rows)
    return out
  }

  const fams: TestFamily[] =
    k === 2 ? [family, family === 'parametric' ? 'nonparametric' : 'parametric'] : [family]
  for (const f of fams) {
    const part: ComparisonRow[] = pairs.map(([x, y]) =>
      row(idx[x] as number, idx[y] as number, n(x), n(y), pairTest(x, y, f), f === family),
    )
    if (k > 2) {
      const adj = (adjust === 'holm' ? adjustHolm : adjust === 'sidak' ? adjustSidak : adjustBH)(
        part.map((r) => r.p),
      )
      for (const [i, r] of part.entries()) {
        r.adj = adj[i] as number
        r.adjustment = ADJUST_NAME[adjust === 'holm' || adjust === 'sidak' ? adjust : 'bh']
      }
    }
    for (const r of part) if (r.bracket) noteOf(r)
    out.rows.push(...part)
  }
  out.notes = [...new Set(out.notes)]
  return out
}

/** Two-way ANOVA rows (type II): factor A = the groups, factor B = the `levels` of their values. */
function twoWayRows(
  groups: CompareGroup[],
  names: { nameA: string; nameB: string },
): {
  rows: ComparisonRow[]
  notes: string[]
} {
  const notes: string[] = []
  const levelsB: string[] = []
  const used = groups.map((g, gi) => ({ g, gi })).filter(({ g }) => g.values.length > 0)
  let missing = 0
  for (const { g } of used)
    for (const [i] of g.values.entries()) {
      const l = g.levels?.[i]?.trim()
      if (!l) missing++
      else if (!levelsB.includes(l)) levelsB.push(l)
    }
  if (missing > 0)
    notes.push(
      `Two-way ANOVA: ${plural(missing, 'sample')} without a ${names.nameB} value left out`,
    )
  const obs = used.flatMap(({ g }, a) =>
    g.values.flatMap((y, i) => {
      const l = g.levels?.[i]?.trim()
      return l ? [{ a, b: levelsB.indexOf(l), y }] : []
    }),
  )
  if (used.length < 2 || levelsB.length < 2) {
    notes.push(`Two-way ANOVA needs at least 2 groups and 2 ${names.nameB} values`)
    return { rows: [], notes }
  }
  const res = twoWayAnova(obs, used.length, levelsB.length)
  for (const t of res.notes) notes.push(`Two-way ANOVA: ${t}`)
  const label = ['A', 'B', 'A x B']
  const text = [names.nameA, names.nameB, `${names.nameA} x ${names.nameB} interaction`]
  const rows = res.terms.map((t) => {
    const i = label.indexOf(t.name)
    return {
      a: -1,
      b: -1,
      nameA: text[i] as string,
      nameB: '',
      nA: res.n,
      nB: 0,
      test: 'Two-way ANOVA (type II)',
      statistic: t.f,
      p: t.p,
      adj: t.p,
      adjustment: '',
      bracket: false,
      omnibus: true,
      df: dfText([t.df, res.dfe]),
      effect: t.effect,
      effectName: 'partial eta-squared',
    } satisfies ComparisonRow
  })
  return { rows, notes }
}

/** Every comparison of a chart's groups (see `compareOneWay`), plus the two-way ANOVA when asked for. */
export function compareGroupsFull(groups: CompareGroup[], o: CompareOptions = {}): CompareOutcome {
  const out = compareOneWay(groups, o)
  if (!o.twoWay) return out
  if (o.paired) {
    out.notes.push('Two-way ANOVA is for unpaired groups: not run')
    return out
  }
  if ((o.family ?? 'parametric') !== 'parametric') {
    out.notes.push('Two-way ANOVA is parametric: switch the test to Welch t / ANOVA')
    return out
  }
  const tw = twoWayRows(groups, o.twoWay)
  const at = out.rows.findIndex((r) => !r.omnibus)
  out.rows.splice(at < 0 ? out.rows.length : at, 0, ...tw.rows)
  out.notes.push(...tw.notes)
  return out
}

/** The comparison rows alone (see `compareGroupsFull`). */
export const compareGroups = (groups: CompareGroup[], o: CompareOptions = {}): ComparisonRow[] =>
  compareGroupsFull(groups, o).rows
