import { adjustBH, mannWhitney, pairedT, type TestResult, welch, wilcoxon } from '../charts/stats'

export type DiffTest = 'parametric' | 'rank'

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
  /** B minus A. */
  diff: number
  p: number
  test: string
  note?: string
}

const finite = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v)
const mean = (v: number[]) => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : Number.NaN)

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
    diff: mb - ma,
    p: res.p,
    test: res.test,
    ...(res.note ? { note: res.note } : {}),
  }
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

export function diffCsv(
  rows: {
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
  }[],
  a: string,
  b: string,
  withMarker: boolean,
): string {
  const q = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
  const num = (v: number) => (Number.isFinite(v) ? String(Number(v.toPrecision(6))) : '')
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
    ].join(','),
  )
  return [head.join(','), ...lines].join('\n') + '\n'
}
