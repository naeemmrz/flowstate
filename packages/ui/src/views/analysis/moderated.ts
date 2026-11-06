import { tTwoSided } from '../charts/stats'
import { invSmall } from './glmm'

/**
 * Moderated t statistics as limma's lmFit + eBayes (Smyth 2004), as diffcyt-DS-limma: a linear
 * model per row (an intercept, the level, and one dummy per pairing value when paired), residual
 * variances shrunk towards a common prior estimated across all rows (no mean-variance trend).
 */

/** psi(x) */
export function digamma(x: number): number {
  let r = 0
  while (x < 10) {
    r -= 1 / x
    x += 1
  }
  const f = 1 / (x * x)
  return (
    r +
    Math.log(x) -
    0.5 / x -
    f * (1 / 12 - f * (1 / 120 - f * (1 / 252 - f * (1 / 240 - f * (5 / 660)))))
  )
}

/** psi'(x) */
export function trigamma(x: number): number {
  let r = 0
  while (x < 10) {
    r += 1 / (x * x)
    x += 1
  }
  const f = 1 / (x * x)
  return (
    r +
    1 / x +
    0.5 * f +
    (f / x) * (1 / 6 - f * (1 / 30 - f * (1 / 42 - f * (1 / 30 - f * (5 / 66)))))
  )
}

/** psi''(x) */
function tetragamma(x: number): number {
  let r = 0
  while (x < 10) {
    r -= 2 / (x * x * x)
    x += 1
  }
  const f = 1 / (x * x)
  return (
    r - f - f / x - 0.5 * f * f + f * f * f * (1 / 6 - f * (1 / 6 - f * (3 / 10 - f * (5 / 6))))
  )
}

/** Solve trigamma(y) = x for y (Newton, as limma). */
export function trigammaInverse(x: number): number {
  if (x > 1e7) return 1 / Math.sqrt(x)
  if (x < 1e-6) return 1 / x
  let y = 0.5 + 1 / x
  for (let it = 0; it < 50; it++) {
    const tri = trigamma(y)
    const dif = (tri * (1 - tri / x)) / tetragamma(y)
    y += dif
    if (-dif / y < 1e-8) break
  }
  return y
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2
}

/** Prior degrees of freedom and variance of the scaled-F model of the residual variances (limma fitFDist). */
export function fitFDist(x: number[], df1: number[]): { df2: number; s20: number } {
  const ok = x.map((v, i) => Number.isFinite(v) && (df1[i] as number) > 0 && v > -1e-15)
  const xs = x.filter((_, i) => ok[i])
  const ds = df1.filter((_, i) => ok[i])
  const n = xs.length
  if (n === 0) return { df2: Number.NaN, s20: Number.NaN }
  if (n === 1) return { df2: 0, s20: xs[0] as number }
  let m = median(xs.map((v) => Math.max(v, 0)))
  if (m === 0) m = 1
  const xw = xs.map((v) => Math.max(v, 1e-5 * m))
  const z = xw.map(Math.log)
  const e = z.map((v, i) => v - digamma((ds[i] as number) / 2) + Math.log((ds[i] as number) / 2))
  const emean = e.reduce((s, v) => s + v, 0) / n
  let evar = e.reduce((s, v) => s + (v - emean) ** 2, 0) / (n - 1)
  evar -= ds.reduce((s, d) => s + trigamma(d / 2), 0) / n
  if (evar > 0) {
    const df2 = 2 * trigammaInverse(evar)
    return { df2, s20: Math.exp(emean + digamma(df2 / 2) - Math.log(df2 / 2)) }
  }
  return { df2: Number.POSITIVE_INFINITY, s20: xw.reduce((s, v) => s + v, 0) / n }
}

export interface ModInput {
  values: (number | undefined)[]
  levels: (string | undefined)[]
  a: string
  b: string
  /** Pairing key per sample; null for independent groups. */
  pairs: (string | undefined)[] | null
}

export interface ModResult {
  nA: number
  nB: number
  meanA: number
  medA: number
  meanB: number
  medB: number
  /** B minus A. */
  diff: number
  t: number
  df: number
  p: number
  note?: string
}

const finite = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v)
const avg = (v: number[]) => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : Number.NaN)

interface Fit {
  coef: number
  sdu: number
  s2: number
  df: number
}

/** The samples a row uses: finite values at the two levels, and (paired) pairing values present at both. */
function usable(i: ModInput) {
  const rows = i.values.flatMap((v, k) =>
    finite(v) && (i.levels[k] === i.a || i.levels[k] === i.b)
      ? [{ v, b: i.levels[k] === i.b ? 1 : 0, pair: i.pairs?.[k] }]
      : [],
  )
  if (!i.pairs) return rows
  const inA = new Set(rows.filter((r) => !r.b).map((r) => r.pair))
  const inB = new Set(rows.filter((r) => r.b).map((r) => r.pair))
  return rows.filter((r) => r.pair !== undefined && inA.has(r.pair) && inB.has(r.pair))
}

function olsRow(
  rows: { v: number; b: number; pair?: string | undefined }[],
  paired: boolean,
): Fit | null {
  const pairIds = paired ? [...new Set(rows.map((r) => r.pair))].slice(1) : []
  const X = rows.map((r) => [1, r.b, ...pairIds.map((p) => (r.pair === p ? 1 : 0))])
  const k = 2 + pairIds.length
  const n = rows.length
  if (n <= k) return null
  const xtx = Array.from({ length: k }, () => new Array<number>(k).fill(0))
  const xty = new Array<number>(k).fill(0)
  for (let i = 0; i < n; i++) {
    const xi = X[i] as number[]
    for (let a = 0; a < k; a++) {
      xty[a] = (xty[a] as number) + (xi[a] as number) * (rows[i] as { v: number }).v
      for (let b = 0; b < k; b++)
        (xtx[a] as number[])[b] =
          ((xtx[a] as number[])[b] as number) + (xi[a] as number) * (xi[b] as number)
    }
  }
  const inv = invSmall(xtx)
  if (!inv) return null
  const beta = inv.map((r) => r.reduce((s, v, j) => s + v * (xty[j] as number), 0))
  let rss = 0
  for (let i = 0; i < n; i++) {
    const r =
      (rows[i] as { v: number }).v -
      (X[i] as number[]).reduce((s, v, j) => s + v * (beta[j] as number), 0)
    rss += r * r
  }
  const df = n - k
  return {
    coef: beta[1] as number,
    sdu: Math.sqrt((inv[1] as number[])[1] as number),
    s2: rss / df,
    df,
  }
}

/** limma's empirical-Bayes moderated t for the level coefficient of every row (shrinking over all rows). */
export function moderatedRows(inputs: ModInput[]): ModResult[] {
  const used = inputs.map(usable)
  const fits = used.map((rows, k) =>
    rows.length > 2 ? olsRow(rows, inputs[k]?.pairs != null) : null,
  )
  const ok = fits.flatMap((f) => (f && Number.isFinite(f.s2) ? [f] : []))
  const prior = fitFDist(
    ok.map((f) => f.s2),
    ok.map((f) => f.df),
  )
  const sumDf = ok.reduce((s, f) => s + f.df, 0)
  return inputs.map((_, k) => {
    const rows = used[k] as { v: number; b: number }[]
    const A = rows.filter((r) => !r.b).map((r) => r.v)
    const B = rows.filter((r) => r.b).map((r) => r.v)
    const base = {
      nA: A.length,
      nB: B.length,
      meanA: avg(A),
      medA: A.length ? median(A) : Number.NaN,
      meanB: avg(B),
      medB: B.length ? median(B) : Number.NaN,
      diff: avg(B) - avg(A),
    }
    const f = fits[k]
    if (!f || !Number.isFinite(f.s2) || !(f.sdu > 0) || Number.isNaN(prior.df2))
      return {
        ...base,
        t: Number.NaN,
        df: Number.NaN,
        p: Number.NaN,
        note: 'too few samples for a model',
      }
    const inf = prior.df2 === Number.POSITIVE_INFINITY
    const s2post = inf ? prior.s20 : (prior.df2 * prior.s20 + f.df * f.s2) / (prior.df2 + f.df)
    const t = f.coef / (Math.sqrt(s2post) * f.sdu)
    const df = Math.min(f.df + prior.df2, sumDf)
    return { ...base, t, df, p: tTwoSided(t, df) }
  })
}
