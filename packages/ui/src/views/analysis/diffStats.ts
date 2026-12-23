import { plainCell } from '../../export/svgText'
import { adjustBH, mannWhitney, pairedT, type TestResult, welch, wilcoxon } from '../charts/stats'
import { fitBinomialGlmm } from './glmm'

/** parametric: (paired) t; rank: Wilcoxon / Mann-Whitney; glmm: binomial mixed model of counts; limma: moderated t. */
export type DiffTest = 'parametric' | 'rank' | 'glmm' | 'limma'

export interface DiffInput {
  /** One value per sample (undefined or NaN: not measured, e.g. too few events). */
  values: (number | undefined)[]
  /** Level of the grouping key per sample. */
  levels: (string | undefined)[]
  a: string
  b: string
  /** Pairing key per sample; null for independent groups. */
  pairs: (string | undefined)[] | null
  test: DiffTest
}

export interface DiffResult {
  nA: number
  nB: number
  meanA: number
  meanB: number
  medA: number
  medB: number
  /** B minus A. */
  diff: number
  /** Model estimate (GLMM: log odds ratio B against A). */
  est?: number
  p: number
  test: string
  note?: string
}

const finite = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v)
const mean = (v: number[]) => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : Number.NaN)
export const medianOf = (v: number[]) => {
  if (v.length === 0) return Number.NaN
  const s = [...v].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2
}

/**
 * How well a pairing key pairs the samples of two levels: the values present in both (complete
 * pairs) and in either. A key is only worth offering with at least 2 complete pairs.
 */
export function pairing(
  levels: (string | undefined)[],
  keys: (string | undefined)[],
  a: string,
  b: string,
): { complete: number; total: number } {
  const inA = new Set<string>()
  const inB = new Set<string>()
  levels.forEach((l, k) => {
    const v = keys[k]
    if (v === undefined) return
    if (l === a) inA.add(v)
    else if (l === b) inB.add(v)
  })
  const all = new Set([...inA, ...inB])
  return { complete: [...inA].filter((v) => inB.has(v)).length, total: all.size }
}

/** Level B against level A for one measure; paired when pairs are given (only complete pairs count). */
export function compareLevels(i: DiffInput): DiffResult {
  const pick = (lvl: string) =>
    i.values.flatMap((v, k) =>
      i.levels[k] === lvl && finite(v) ? [{ v, pair: i.pairs?.[k] }] : [],
    )
  const A = pick(i.a)
  const B = pick(i.b)
  let xa = A.map((r) => r.v)
  let xb = B.map((r) => r.v)
  let res: TestResult
  if (i.pairs) {
    const mapA = new Map(A.flatMap((r) => (r.pair !== undefined ? [[r.pair, r.v] as const] : [])))
    const both = B.flatMap((r) =>
      r.pair !== undefined && mapA.has(r.pair) ? [{ a: mapA.get(r.pair) as number, b: r.v }] : [],
    )
    xa = both.map((r) => r.a)
    xb = both.map((r) => r.b)
    res =
      xa.length < 2
        ? { test: 'paired', statistic: Number.NaN, p: Number.NaN, note: 'fewer than 2 pairs' }
        : i.test === 'rank'
          ? wilcoxon(xb, xa)
          : pairedT(xb, xa)
  } else {
    res =
      xa.length < 2 || xb.length < 2
        ? { test: 'unpaired', statistic: Number.NaN, p: Number.NaN, note: 'fewer than 2 per group' }
        : i.test === 'rank'
          ? mannWhitney(xb, xa)
          : welch(xb, xa)
  }
  const ma = mean(xa)
  const mb = mean(xb)
  return {
    nA: xa.length,
    nB: xb.length,
    meanA: ma,
    meanB: mb,
    medA: medianOf(xa),
    medB: medianOf(xb),
    diff: mb - ma,
    p: res.p,
    test: res.test,
    ...(res.note ? { note: res.note } : {}),
  }
}

export interface CountInput {
  /** Cells in the cluster and all cells (with a cluster) per sample. */
  y: number[]
  total: number[]
  levels: (string | undefined)[]
  a: string
  b: string
  /** Pairing key per sample (a patient random effect); null for none. */
  pairs: (string | undefined)[] | null
}

/**
 * Differential abundance by a binomial GLMM of the cluster counts as diffcyt-DA-GLMM:
 * logit(p) ~ level + (1|pairing) + (1|sample), Wald z test of the level. meanA/meanB are the means
 * of the sample percentages.
 */
export function compareCounts(i: CountInput): DiffResult {
  const idx = i.y.flatMap((_, k) =>
    (i.levels[k] === i.a || i.levels[k] === i.b) && (i.total[k] as number) > 0 ? [k] : [],
  )
  const pct = (lvl: string) =>
    idx
      .filter((k) => i.levels[k] === lvl)
      .map((k) => (100 * (i.y[k] as number)) / (i.total[k] as number))
  const xa = pct(i.a)
  const xb = pct(i.b)
  const base = {
    nA: xa.length,
    nB: xb.length,
    meanA: mean(xa),
    medA: medianOf(xa),
    meanB: mean(xb),
    medB: medianOf(xb),
    diff: mean(xb) - mean(xa),
    test: i.pairs ? 'binomial GLMM, patient + sample effects' : 'binomial GLMM, sample effect',
  }
  const fail = (note: string): DiffResult => ({ ...base, p: Number.NaN, note })
  if (xa.length < 2 || xb.length < 2) return fail('fewer than 2 per group')
  let group: number[] | null = null
  if (i.pairs) {
    const ids = [...new Set(idx.map((k) => i.pairs?.[k]))]
    if (ids.includes(undefined)) return fail('a sample has no pairing value')
    group = idx.map((k) => ids.indexOf(i.pairs?.[k]))
  }
  const ys = idx.map((k) => i.y[k] as number)
  // present in one level only: complete separation, the Wald test is meaningless (estimate ~25,
  // p ~ 1), so the percentages are ranked instead and the row says so
  const cellsIn = (lvl: string) =>
    idx.reduce((s, k, j) => s + (i.levels[k] === lvl ? (ys[j] as number) : 0), 0)
  if ((cellsIn(i.a) === 0) !== (cellsIn(i.b) === 0)) {
    const r = compareLevels({
      values: idx.map((k) => (100 * (i.y[k] as number)) / (i.total[k] as number)),
      levels: idx.map((k) => i.levels[k]),
      a: i.a,
      b: i.b,
      pairs: i.pairs ? idx.map((k) => i.pairs?.[k]) : null,
      test: 'rank',
    })
    return {
      ...base,
      p: r.p,
      test: r.test,
      note: 'present in one condition only: the model cannot estimate the difference, rank test on the percentages',
    }
  }
  const fit = fitBinomialGlmm({
    y: ys,
    m: idx.map((k) => i.total[k] as number),
    x: idx.map((k) => [1, i.levels[k] === i.b ? 1 : 0]),
    group,
  })
  if (!fit) return fail(ys.every((v) => v === 0) ? 'no cells in this cluster' : 'model did not fit')
  return { ...base, est: fit.beta[1] as number, p: fit.p[1] as number }
}

/** Benjamini-Hochberg over the rows that have a p value; others stay NaN. */
export function adjustRows(p: number[]): number[] {
  const idx = p.map((v, i) => (Number.isFinite(v) ? i : -1)).filter((i) => i >= 0)
  const adj = adjustBH(idx.map((i) => p[i] as number))
  const out = p.map(() => Number.NaN)
  idx.forEach((i, k) => {
    out[i] = adj[k] as number
  })
  return out
}

/** log2 of the ratio of two percentages, with a small floor so an empty cluster does not give infinity. */
export const log2Ratio = (b: number, a: number, floor = 0.01): number =>
  Math.log2((Math.max(b, 0) + floor) / (Math.max(a, 0) + floor))

export interface CsvRow {
  cluster: string
  marker?: string
  meanA: number
  meanB: number
  diff: number
  nA: number
  nB: number
  p: number
  adj: number
  test: string
  clusterId?: number
  medA?: number
  medB?: number
  /** log2 fold change (abundance) or the difference (state). */
  fold?: number | undefined
  /** Model estimate (GLMM log odds ratio). */
  est?: number
  /** Per-sample value (percent or median) and cell count, in `sampleNames` order. */
  values?: (number | undefined)[]
  counts?: number[]
  note?: string
}

/**
 * The table as CSV. The first columns keep their original names and order; cluster id, population
 * name, medians, log2 fold change and one column per sample follow.
 */
export function diffCsv(
  rows: CsvRow[],
  a: string,
  b: string,
  withMarker: boolean,
  sampleNames: string[] = [],
): string {
  const q = (raw: string) => {
    const s = plainCell(raw)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const num = (v: number | undefined) =>
    v === undefined || !Number.isFinite(v)
      ? ''
      : v !== 0 && Math.abs(v) < 1e-4
        ? v.toExponential(7).replace(/\.?0+e/, 'e')
        : String(Number(v.toPrecision(8)))
  const withCounts = rows.some((r) => r.counts)
  const head = [
    'cluster',
    ...(withMarker ? ['marker'] : []),
    `mean_${a}`,
    `mean_${b}`,
    `difference_${b}_minus_${a}`,
    `n_${a}`,
    `n_${b}`,
    'test',
    'p_value',
    'p_adjusted_BH',
    'cluster_id',
    `median_${a}`,
    `median_${b}`,
    'log2_fold_change',
    'model_log_odds_ratio',
    'note',
    ...sampleNames.map((s) => q(`value_${s}`)),
    ...(withCounts ? sampleNames.map((s) => q(`count_${s}`)) : []),
  ]
  const lines = rows.map((r) =>
    [
      q(r.cluster),
      ...(withMarker ? [q(r.marker ?? '')] : []),
      num(r.meanA),
      num(r.meanB),
      num(r.diff),
      r.nA,
      r.nB,
      q(r.test),
      num(r.p),
      num(r.adj),
      r.clusterId ?? '',
      num(r.medA),
      num(r.medB),
      num(r.fold),
      num(r.est),
      q(r.note ?? ''),
      ...sampleNames.map((_, k) => num(r.values?.[k])),
      ...(withCounts ? sampleNames.map((_, k) => r.counts?.[k] ?? '') : []),
    ].join(','),
  )
  return `${[head.join(','), ...lines].join('\n')}\n`
}
