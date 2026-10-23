/**
 * Multiple-comparison procedures for the pairwise tests of a one-way layout: Tukey HSD (Tukey-
 * Kramer for unequal n) and Dunnett's many-to-one test. Both need a distribution that has no
 * closed form (studentized range; multivariate t), integrated numerically with composite
 * Gauss-Legendre rules and checked against scipy.stats.tukey_hsd and scipy.stats.dunnett
 * (stats.reference.json). Formulas: docs/guide/charts.md.
 */
import { lgamma, normalSf } from './stats'

const nodeCache = new Map<number, { x: number[]; w: number[] }>()

/** Gauss-Legendre nodes and weights on [-1, 1] (Newton on the Legendre polynomial). */
function legendre(n: number): { x: number[]; w: number[] } {
  const hit = nodeCache.get(n)
  if (hit) return hit
  const x = new Array<number>(n)
  const w = new Array<number>(n)
  for (let i = 0; i < Math.ceil(n / 2); i++) {
    let z = Math.cos((Math.PI * (i + 0.75)) / (n + 0.5))
    let dp = 1
    for (let it = 0; it < 100; it++) {
      let p1 = 1
      let p2 = 0
      for (let j = 1; j <= n; j++) {
        const p3 = p2
        p2 = p1
        p1 = ((2 * j - 1) * z * p2 - (j - 1) * p3) / j
      }
      dp = (n * (z * p1 - p2)) / (z * z - 1)
      const dz = p1 / dp
      z -= dz
      if (Math.abs(dz) < 1e-15) break
    }
    x[i] = -z
    x[n - 1 - i] = z
    w[i] = 2 / ((1 - z * z) * dp * dp)
    w[n - 1 - i] = w[i] as number
  }
  const out = { x, w }
  nodeCache.set(n, out)
  return out
}

/** Nodes and weights of a composite rule over [a, b]: `panels` panels of `n` nodes. */
function rule(a: number, b: number, panels: number, n: number): { x: number[]; w: number[] } {
  const g = legendre(n)
  const x: number[] = []
  const w: number[] = []
  const h = (b - a) / panels
  for (let p = 0; p < panels; p++) {
    const mid = a + h * (p + 0.5)
    for (let i = 0; i < n; i++) {
      x.push(mid + (h / 2) * (g.x[i] as number))
      w.push((h / 2) * (g.w[i] as number))
    }
  }
  return { x, w }
}

const cdf = (z: number): number => normalSf(-z)
const phi = (z: number): number => Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI)

/** Nodes and weights over s = sqrt(chi-square(df) / df), weighted by its density. */
function sRule(df: number): { s: number[]; w: number[] } {
  const lo = df >= 10 ? Math.max(0, 1 - 8 / Math.sqrt(df)) : 0
  const hi = 1 + 9 / Math.sqrt(df) + (df < 10 ? 3 : 0)
  const r = rule(lo, hi, 10, 12)
  const logc = Math.LN2 + (df / 2) * Math.log(df / 2) - lgamma(df / 2)
  const w = r.x.map(
    (s, i) => (r.w[i] as number) * Math.exp(logc + (df - 1) * Math.log(s) - (df * s * s) / 2),
  )
  return { s: r.x, w }
}

const Z = rule(-8, 8, 4, 12)

/**
 * Upper tail P(Q > q) of the studentized range of `k` means with `df` error degrees of freedom:
 * P(Q <= q) = integral over s of f(s) k integral of phi(z) (Phi(z) - Phi(z - q s))^(k-1) dz.
 */
export function tukeyUpper(q: number, k: number, df: number): number {
  if (!(q > 0)) return 1
  if (!Number.isFinite(q)) return 0
  const { s, w } = sRule(df)
  const phiZ = Z.x.map(phi)
  const cdfZ = Z.x.map(cdf)
  let total = 0
  for (let a = 0; a < s.length; a++) {
    const width = q * (s[a] as number)
    let inner = 0
    for (let i = 0; i < Z.x.length; i++) {
      const d = (cdfZ[i] as number) - cdf((Z.x[i] as number) - width)
      inner += (Z.w[i] as number) * (phiZ[i] as number) * d ** (k - 1)
    }
    total += (w[a] as number) * k * inner
  }
  return Math.max(0, Math.min(1, 1 - total))
}

/**
 * Two-sided adjusted p of Dunnett's test for |t| = `t` when comparing `lambdas.length` groups with
 * one control: T_j = Z_j / S with Z_j = lambda_j Z0 + sqrt(1 - lambda_j^2) E_j (common component Z0
 * from the control mean), lambda_j = sqrt(n_j / (n_j + n_c)), S^2 = chi-square(df) / df.
 */
export function dunnettP(t: number, lambdas: number[], df: number): number {
  const c = Math.abs(t)
  if (!Number.isFinite(c)) return c === 0 ? 1 : 0
  if (c === 0) return 1
  const { s, w } = sRule(df)
  const zr = rule(-8, 8, 3, 14)
  const phiZ = zr.x.map(phi)
  const sig = lambdas.map((l) => Math.sqrt(1 - l * l))
  let total = 0
  for (let a = 0; a < s.length; a++) {
    const cs = c * (s[a] as number)
    let inner = 0
    for (let i = 0; i < zr.x.length; i++) {
      const z = zr.x[i] as number
      let prod = 1
      for (let j = 0; j < lambdas.length; j++) {
        const m = (lambdas[j] as number) * z
        const sg = sig[j] as number
        prod *= cdf((cs - m) / sg) - cdf((-cs - m) / sg)
        if (prod === 0) break
      }
      inner += (zr.w[i] as number) * (phiZ[i] as number) * prod
    }
    total += (w[a] as number) * inner
  }
  return Math.max(0, Math.min(1, 1 - total))
}

/** Smallest x in (0, ∞) with `upper(x)` <= `alpha`, for a decreasing tail function (doubling, then bisection). */
function invertTail(upper: (x: number) => number, alpha: number): number {
  let hi = 1
  while (upper(hi) > alpha && hi < 1e6) hi *= 2
  let lo = 0
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2
    if (upper(mid) > alpha) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

const quantiles = new Map<string, number>()
/** Inversions are slow and a chart asks for the same one on every redraw. */
function cached(key: string, f: () => number): number {
  let v = quantiles.get(key)
  if (v === undefined) {
    v = f()
    if (quantiles.size > 200) quantiles.clear()
    quantiles.set(key, v)
  }
  return v
}

/** Critical value q with P(Q > q) = `alpha` of the studentized range (numerical inversion of `tukeyUpper`). */
export const tukeyQuantile = (alpha: number, k: number, df: number): number =>
  cached(`t${alpha}|${k}|${df}`, () => invertTail((q) => tukeyUpper(q, k, df), alpha))

/** Critical value d with P(max |T_j| > d) = `alpha` of Dunnett's many-to-one test (inverts `dunnettP`). */
export const dunnettQuantile = (alpha: number, lambdas: number[], df: number): number =>
  cached(`d${alpha}|${lambdas.join(',')}|${df}`, () =>
    invertTail((t) => dunnettP(t, lambdas, df), alpha),
  )
