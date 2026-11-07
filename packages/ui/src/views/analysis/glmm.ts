import { normalSf } from '../charts/stats'

/**
 * Binomial generalized linear mixed model for cell counts, as diffcyt-DA-GLMM (lme4::glmer):
 *   logit(p_i) = x_i beta + a_patient(i) + e_i,  a ~ N(0, sp^2),  e ~ N(0, ss^2)
 * with an observation-level random effect e (overdispersion) and, when pairing, a random
 * intercept per patient. Likelihood by the Laplace approximation (glmer nAGQ = 1), Wald z for the
 * fixed effects with the covariance summary(glmer) reports (Hessian over fixed and variance parameters). Every observation has one sample effect and at
 * most one patient effect, so the random-effect Hessian is solved in closed form (O(n)).
 */
export interface GlmmInput {
  /** Cells of the cluster per sample. */
  y: number[]
  /** All cells (binomial trials) per sample. */
  m: number[]
  /** Fixed-effect design rows (intercept first). */
  x: number[][]
  /** Index of the patient (0..g-1) per sample; omit for no patient effect. */
  group?: number[] | null
}

export interface GlmmFit {
  beta: number[]
  se: number[]
  z: number[]
  p: number[]
  /** Standard deviations of the patient and the sample effects. */
  sigma: [number, number]
  /** Laplace deviance (up to a constant). */
  deviance: number
  converged: boolean
}

const expit = (e: number) => 1 / (1 + Math.exp(-e))
/** Binomial deviance residual of y successes out of m at probability mu. */
function devres(y: number, m: number, mu: number): number {
  const a = y > 0 ? y * Math.log(y / (m * mu)) : 0
  const b = m - y > 0 ? (m - y) * Math.log((m - y) / (m * (1 - mu))) : 0
  return 2 * (a + b)
}

/** Solve a small symmetric system by Gaussian elimination; null when singular. */
function solveSmall(a: number[][], b: number[]): number[] | null {
  const p = b.length
  const M = a.map((r, i) => [...r, b[i] as number])
  for (let c = 0; c < p; c++) {
    let piv = c
    for (let r = c + 1; r < p; r++)
      if (Math.abs((M[r] as number[])[c] as number) > Math.abs((M[piv] as number[])[c] as number))
        piv = r
    const pr = M[piv] as number[]
    if (Math.abs(pr[c] as number) < 1e-14) return null
    ;[M[piv], M[c]] = [M[c] as number[], pr]
    const rc = M[c] as number[]
    for (let r = 0; r < p; r++) {
      if (r === c) continue
      const rr = M[r] as number[]
      const f = (rr[c] as number) / (rc[c] as number)
      if (f !== 0) for (let k = c; k <= p; k++) rr[k] = (rr[k] as number) - f * (rc[k] as number)
    }
  }
  return M.map((r, i) => (r[p] as number) / ((r as number[])[i] as number))
}

export function invSmall(a: number[][]): number[][] | null {
  const p = a.length
  const cols: number[][] = []
  for (let j = 0; j < p; j++) {
    const e = new Array<number>(p).fill(0)
    e[j] = 1
    const s = solveSmall(a, e)
    if (!s) return null
    cols.push(s)
  }
  return cols[0]?.map((_, i) => cols.map((c) => c[i] as number)) ?? []
}

interface Model {
  n: number
  p: number
  ng: number
  y: number[]
  m: number[]
  x: number[][]
  g: number[] | null
}

/** Random-effect Hessian H = A'WA + I (A = Z Lambda), diagonal in the sample and patient blocks. */
interface Hess {
  hss: number[]
  c: number[]
  sg: number[]
  logdet: number
}

function hessian(md: Model, w: number[], tp: number, ts: number): Hess {
  const hss = w.map((wi) => 1 + ts * ts * wi)
  const c = w.map((wi) => (md.g ? tp * ts * wi : 0))
  const sg: number[] = md.g ? new Array<number>(md.ng).fill(1) : []
  if (md.g)
    for (let i = 0; i < md.n; i++) {
      const gi = md.g[i] as number
      sg[gi] =
        (sg[gi] as number) + tp * tp * (w[i] as number) - (c[i] as number) ** 2 / (hss[i] as number)
    }
  let logdet = 0
  for (const h of hss) logdet += Math.log(h)
  for (const s of sg) logdet += Math.log(s)
  return { hss, c, sg, logdet }
}

/** H^-1 [rp; rs] */
function solveH(md: Model, h: Hess, rp: number[], rs: number[]): [number[], number[]] {
  if (!md.g) return [[], rs.map((r, i) => r / (h.hss[i] as number))]
  const q = rp.slice()
  for (let i = 0; i < md.n; i++) {
    const gi = md.g[i] as number
    q[gi] = (q[gi] as number) - ((h.c[i] as number) * (rs[i] as number)) / (h.hss[i] as number)
  }
  const xp = q.map((v, k) => v / (h.sg[k] as number))
  const xs = rs.map(
    (r, i) =>
      (r - (h.c[i] as number) * (xp[(md.g as number[])[i] as number] as number)) /
      (h.hss[i] as number),
  )
  return [xp, xs]
}

interface Mode {
  up: number[]
  us: number[]
  eta: number[]
  mu: number[]
  w: number[]
  pdev: number
  ok: boolean
}

const etaOf = (md: Model, xb: number[], up: number[], us: number[], tp: number, ts: number) =>
  xb.map((v, i) => v + ts * (us[i] as number) + (md.g ? tp * (up[md.g[i] as number] as number) : 0))

function pdevOf(md: Model, eta: number[], up: number[], us: number[]): number {
  let d = 0
  for (let i = 0; i < md.n; i++)
    d += devres(md.y[i] as number, md.m[i] as number, expit(eta[i] as number))
  for (const v of up) d += v * v
  for (const v of us) d += v * v
  return d
}

/** Conditional mode of the random effects (PIRLS), beta and theta fixed. */
function findMode(md: Model, beta: number[], tp: number, ts: number, start?: Mode): Mode {
  const xb = md.x.map((r) => r.reduce((s, v, k) => s + v * (beta[k] as number), 0))
  let up = start ? start.up.slice() : new Array<number>(md.ng).fill(0)
  let us = start ? start.us.slice() : new Array<number>(md.n).fill(0)
  let eta = etaOf(md, xb, up, us, tp, ts)
  let pdev = pdevOf(md, eta, up, us)
  let ok = false
  for (let it = 0; it < 60; it++) {
    const mu = eta.map(expit)
    const w = mu.map((v, i) => (md.m[i] as number) * v * (1 - v))
    const r = mu.map((v, i) => (md.y[i] as number) - (md.m[i] as number) * v)
    const gp = new Array<number>(md.ng).fill(0)
    if (md.g)
      for (let i = 0; i < md.n; i++)
        gp[md.g[i] as number] = (gp[md.g[i] as number] as number) + tp * (r[i] as number)
    const gpen = gp.map((v, k) => v - (up[k] as number))
    const gs = r.map((v, i) => ts * v - (us[i] as number))
    const [dp, ds] = solveH(md, hessian(md, w, tp, ts), gpen, gs)
    let step = 1
    let moved = false
    for (let h = 0; h < 30; h++) {
      const nu = up.map((v, k) => v + step * (dp[k] as number))
      const ns = us.map((v, k) => v + step * (ds[k] as number))
      const ne = etaOf(md, xb, nu, ns, tp, ts)
      const nd = pdevOf(md, ne, nu, ns)
      if (Number.isFinite(nd) && nd <= pdev + 1e-12) {
        const gain = pdev - nd
        up = nu
        us = ns
        eta = ne
        pdev = nd
        moved = true
        if (gain < 1e-11 * (1 + Math.abs(pdev))) ok = true
        break
      }
      step /= 2
    }
    if (!moved) {
      ok = true
      break
    }
    if (ok) break
  }
  const mu = eta.map(expit)
  const w = mu.map((v, i) => (md.m[i] as number) * v * (1 - v))
  return { up, us, eta, mu, w, pdev, ok }
}

function laplace(
  md: Model,
  beta: number[],
  tp: number,
  ts: number,
  start?: Mode,
): { dev: number; mode: Mode } {
  const mode = findMode(md, beta, tp, ts, start)
  const dev = mode.pdev + hessian(md, mode.w, tp, ts).logdet
  return { dev: Number.isFinite(dev) ? dev : Number.POSITIVE_INFINITY, mode }
}

/** Penalised deviance with beta and u optimised together (glmer's first stage), theta fixed. */
function jointMode(
  md: Model,
  beta0: number[],
  tp: number,
  ts: number,
): { beta: number[]; dev: number; mode: Mode } {
  let beta = beta0.slice()
  let mode = findMode(md, beta, tp, ts)
  for (let it = 0; it < 40; it++) {
    const h = hessian(md, mode.w, tp, ts)
    const r = mode.mu.map((v, i) => (md.y[i] as number) - (md.m[i] as number) * v)
    const gb = new Array<number>(md.p).fill(0)
    for (let i = 0; i < md.n; i++)
      for (let k = 0; k < md.p; k++)
        gb[k] = (gb[k] as number) + ((md.x[i] as number[])[k] as number) * (r[i] as number)
    const { wx, S } = schur(md, mode.w, h, tp, ts)
    const gp = new Array<number>(md.ng).fill(0)
    if (md.g)
      for (let i = 0; i < md.n; i++)
        gp[md.g[i] as number] = (gp[md.g[i] as number] as number) + tp * (r[i] as number)
    const gpen = gp.map((v, k) => v - (mode.up[k] as number))
    const gs = r.map((v, i) => ts * v - (mode.us[i] as number))
    const [hp, hs] = solveH(md, h, gpen, gs)
    // rhs for beta: g_b - (A'WX)' H^-1 g_u
    const rhs = gb.map((v, k) => {
      let s = 0
      for (let g = 0; g < md.ng; g++) s += ((wx.p[g] as number[])[k] as number) * (hp[g] as number)
      for (let i = 0; i < md.n; i++) s += ((wx.s[i] as number[])[k] as number) * (hs[i] as number)
      return v - s
    })
    const db = solveSmall(S, rhs)
    if (!db) break
    // du = H^-1 (g_u - A'WX db)
    const rp = gpen.map(
      (v, g) => v - db.reduce((s, d, k) => s + d * ((wx.p[g] as number[])[k] as number), 0),
    )
    const rs = gs.map(
      (v, i) => v - db.reduce((s, d, k) => s + d * ((wx.s[i] as number[])[k] as number), 0),
    )
    const [dup, dus] = solveH(md, h, rp, rs)
    let step = 1
    let moved = false
    const cur = mode.pdev
    for (let t = 0; t < 30; t++) {
      const nb = beta.map((v, k) => v + step * (db[k] as number))
      const nu = mode.up.map((v, k) => v + step * (dup[k] as number))
      const ns = mode.us.map((v, k) => v + step * (dus[k] as number))
      const xb = md.x.map((row) => row.reduce((s, v, k) => s + v * (nb[k] as number), 0))
      const ne = etaOf(md, xb, nu, ns, tp, ts)
      const nd = pdevOf(md, ne, nu, ns)
      if (Number.isFinite(nd) && nd <= cur + 1e-12) {
        const mu = ne.map(expit)
        mode = {
          up: nu,
          us: ns,
          eta: ne,
          mu,
          w: mu.map((v, i) => (md.m[i] as number) * v * (1 - v)),
          pdev: nd,
          ok: true,
        }
        beta = nb
        moved = true
        break
      }
      step /= 2
    }
    if (!moved || cur - mode.pdev < 1e-10 * (1 + Math.abs(cur))) break
  }
  return { beta, dev: mode.pdev + hessian(md, mode.w, tp, ts).logdet, mode }
}

/** A'WX per random-effect coordinate and S = X'WX - X'WA H^-1 A'WX (the inverse covariance of beta). */
function schur(md: Model, w: number[], h: Hess, tp: number, ts: number) {
  const wxp: number[][] = Array.from({ length: md.ng }, () => new Array<number>(md.p).fill(0))
  const wxs: number[][] = md.x.map((row, i) => row.map((v) => ts * (w[i] as number) * v))
  if (md.g)
    for (let i = 0; i < md.n; i++) {
      const row = wxp[md.g[i] as number] as number[]
      for (let k = 0; k < md.p; k++)
        row[k] = (row[k] as number) + tp * (w[i] as number) * ((md.x[i] as number[])[k] as number)
    }
  const S: number[][] = Array.from({ length: md.p }, () => new Array<number>(md.p).fill(0))
  for (let i = 0; i < md.n; i++)
    for (let a = 0; a < md.p; a++)
      for (let b = 0; b < md.p; b++)
        (S[a] as number[])[b] =
          ((S[a] as number[])[b] as number) +
          (w[i] as number) *
            ((md.x[i] as number[])[a] as number) *
            ((md.x[i] as number[])[b] as number)
  // subtract (A'WX)' H^-1 (A'WX), column by column
  for (let b = 0; b < md.p; b++) {
    const rp = wxp.map((r) => r[b] as number)
    const rs = wxs.map((r) => r[b] as number)
    const [xp, xs] = solveH(md, h, rp, rs)
    for (let a = 0; a < md.p; a++) {
      let s = 0
      for (let g = 0; g < md.ng; g++) s += ((wxp[g] as number[])[a] as number) * (xp[g] as number)
      for (let i = 0; i < md.n; i++) s += ((wxs[i] as number[])[a] as number) * (xs[i] as number)
      ;(S[a] as number[])[b] = ((S[a] as number[])[b] as number) - s
    }
  }
  return { wx: { p: wxp, s: wxs }, S }
}

/** Nelder-Mead minimiser with restarts. */
function nelderMead(
  f: (x: number[]) => number,
  x0: number[],
  scale: number,
  rounds = 4,
): { x: number[]; fx: number } {
  const d = x0.length
  let best = { x: x0.slice(), fx: f(x0) }
  for (let round = 0; round < rounds; round++) {
    const sim: { x: number[]; fx: number }[] = [{ x: best.x.slice(), fx: best.fx }]
    for (let k = 0; k < d; k++) {
      const x = best.x.slice()
      x[k] =
        (x[k] as number) +
        (Math.abs(x[k] as number) > 1e-8 ? 0.1 * Math.abs(x[k] as number) + scale : scale)
      sim.push({ x, fx: f(x) })
    }
    for (let it = 0; it < 400 * d; it++) {
      sim.sort((a, b) => a.fx - b.fx)
      const lo = sim[0] as { x: number[]; fx: number }
      const hi = sim[d] as { x: number[]; fx: number }
      if (hi.fx - lo.fx < 1e-11 * (1 + Math.abs(lo.fx))) {
        let size = 0
        for (const s of sim)
          for (let k = 0; k < d; k++)
            size = Math.max(size, Math.abs((s.x[k] as number) - (lo.x[k] as number)))
        if (size < 1e-6) break
      }
      const cen = new Array<number>(d).fill(0)
      for (let i = 0; i < d; i++)
        for (let k = 0; k < d; k++)
          cen[k] = (cen[k] as number) + ((sim[i] as { x: number[] }).x[k] as number) / d
      const along = (t: number) => cen.map((c, k) => c + t * (c - (hi.x[k] as number)))
      const xr = along(1)
      const fr = f(xr)
      if (fr < lo.fx) {
        const xe = along(2)
        const fe = f(xe)
        sim[d] = fe < fr ? { x: xe, fx: fe } : { x: xr, fx: fr }
      } else if (fr < (sim[d - 1] as { fx: number }).fx) sim[d] = { x: xr, fx: fr }
      else {
        const xc = fr < hi.fx ? along(0.5) : along(-0.5)
        const fc = f(xc)
        if (fc < Math.min(fr, hi.fx)) sim[d] = { x: xc, fx: fc }
        else
          for (let i = 1; i <= d; i++) {
            const x = (sim[i] as { x: number[] }).x.map(
              (v, k) => (lo.x[k] as number) + 0.5 * (v - (lo.x[k] as number)),
            )
            sim[i] = { x, fx: f(x) }
          }
      }
    }
    sim.sort((a, b) => a.fx - b.fx)
    const top = sim[0] as { x: number[]; fx: number }
    const improved = best.fx - top.fx
    if (top.fx <= best.fx) best = { x: top.x.slice(), fx: top.fx }
    if (round > 0 && improved < 1e-10) break
  }
  return best
}

/** Cholesky factorisation succeeds: the matrix is symmetric positive definite. */
function isPosDef(a: number[][]): boolean {
  const n = a.length
  const l: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0))
  for (let i = 0; i < n; i++)
    for (let j = 0; j <= i; j++) {
      let sum = (a[i] as number[])[j] as number
      for (let k = 0; k < j; k++)
        sum -= ((l[i] as number[])[k] as number) * ((l[j] as number[])[k] as number)
      if (i === j) {
        if (!(sum > 1e-10)) return false
        ;(l[i] as number[])[j] = Math.sqrt(sum)
      } else (l[i] as number[])[j] = sum / ((l[j] as number[])[j] as number)
    }
  return true
}

/**
 * Covariance of the first `p` parameters (the fixed effects) from the central-difference Hessian of
 * the deviance `f` at `x`: 2 H^-1 (the deviance is -2 log L). Null when H is not positive definite.
 */
function hessianCov(p: number, x: number[], f: (x: number[]) => number): number[][] | null {
  const d = x.length
  const h = 1e-3
  const f0 = f(x)
  const at = (i: number, di: number, j = -1, dj = 0) => {
    const v = x.slice()
    v[i] = (v[i] as number) + di * h
    if (j >= 0) v[j] = (v[j] as number) + dj * h
    return f(v)
  }
  const H: number[][] = Array.from({ length: d }, () => new Array<number>(d).fill(0))
  for (let i = 0; i < d; i++) {
    ;(H[i] as number[])[i] = (at(i, 1) - 2 * f0 + at(i, -1)) / (h * h)
    for (let j = 0; j < i; j++) {
      const v =
        (at(i, 1, j, 1) - at(i, 1, j, -1) - at(i, -1, j, 1) + at(i, -1, j, -1)) / (4 * h * h)
      ;(H[i] as number[])[j] = v
      ;(H[j] as number[])[i] = v
    }
  }
  if (!H.every((r) => r.every(Number.isFinite)) || !isPosDef(H)) return null
  const inv = invSmall(H)
  if (!inv) return null
  const cov = inv.slice(0, p).map((r) => r.slice(0, p).map((v) => 2 * v))
  return cov.every((r, i) => (r[i] as number) > 0) ? cov : null
}

/** Fit the model; null when it cannot be fitted (no cells, singular design, no convergence). */
export function fitBinomialGlmm(inp: GlmmInput): GlmmFit | null {
  const n = inp.y.length
  const p = inp.x[0]?.length ?? 0
  if (n < 2 || p === 0) return null
  const g = inp.group ?? null
  const ng = g ? Math.max(...g) + 1 : 0
  const md: Model = { n, p, ng, y: inp.y, m: inp.m, x: inp.x, g }
  if (inp.m.some((v) => !(v > 0)) || inp.y.some((v, i) => v < 0 || v > (inp.m[i] as number)))
    return null
  const tot = inp.y.reduce((s, v) => s + v, 0)
  const all = inp.m.reduce((s, v) => s + v, 0)
  if (tot <= 0 || tot >= all) return null
  const b0 = new Array<number>(p).fill(0)
  b0[0] = Math.log(tot / (all - tot))
  const nth = g ? 2 : 1
  const thetas = (v: number[]): [number, number] =>
    g ? [Math.abs(v[0] as number), Math.abs(v[1] as number)] : [0, Math.abs(v[0] as number)]
  // stage 1: theta with beta, u at their joint penalised optimum
  const s1 = nelderMead(
    (v) => {
      const [tp, ts] = thetas(v)
      return jointMode(md, b0, tp, ts).dev
    },
    new Array<number>(nth).fill(1),
    0.5,
    1,
  )
  const [tp1, ts1] = thetas(s1.x)
  const start = jointMode(md, b0, tp1, ts1)
  // stage 2: Laplace deviance over beta and theta
  let warm: Mode | undefined = start.mode
  const obj = (v: number[]) => {
    const [tp, ts] = thetas(v.slice(p))
    const r = laplace(md, v.slice(0, p), tp, ts, warm)
    if (r.mode.ok) warm = r.mode
    return r.dev
  }
  const s2 = nelderMead(obj, [...start.beta, ...s1.x.map(Math.abs)], 0.1, 3)
  const beta = s2.x.slice(0, p)
  const [tp, ts] = thetas(s2.x.slice(p))
  const fin = laplace(md, beta, tp, ts)
  if (!fin.mode.ok || !Number.isFinite(fin.dev)) return null
  const S = schur(md, fin.mode.w, hessian(md, fin.mode.w, tp, ts), tp, ts).S
  const rx = invSmall(S)
  if (!rx) return null
  // as summary(glmer): covariance from the Hessian of the Laplace deviance over (beta, theta), so the
  // uncertainty of the variance components counts; RX (fixed theta) only when it is not positive definite
  const cov =
    hessianCov(p, [...beta, ...(g ? [tp, ts] : [ts])], (v) => {
      const [a, b] = thetas(v.slice(p))
      return laplace(md, v.slice(0, p), a, b, fin.mode).dev
    }) ?? rx
  const se = cov.map((r, i) => Math.sqrt(Math.max(r[i] as number, 0)))
  const z = beta.map((b, i) => b / (se[i] as number))
  const pv = z.map((v) =>
    Number.isFinite(v) ? Math.min(1, 2 * normalSf(Math.abs(v))) : Number.NaN,
  )
  if (!se.every((v) => Number.isFinite(v) && v > 0)) return null
  return { beta, se, z, p: pv, sigma: [tp, ts], deviance: fin.dev, converged: true }
}
