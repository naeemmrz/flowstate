import { describe, expect, it } from 'vitest'
import {
  adjustBH,
  adjustHolm,
  anova,
  compareGroups,
  kruskalWallis,
  mannWhitney,
  pairedT,
  quantile,
  stars,
  summarize,
  welch,
  wilcoxon,
} from './stats'
import ref from './stats.reference.json'

interface Case {
  kind: string
  name: string
  a?: number[]
  b?: number[]
  groups?: number[][]
  p?: number | number[]
  bh?: number[]
  holm?: number[]
  statistic?: number
  df?: number
}
const cases = ref as unknown as Case[]
const near = (got: number, want: number, tol = 1e-6) =>
  expect(Math.abs(got - want)).toBeLessThan(tol * Math.max(1, Math.abs(want)))

describe('scipy reference cases', () => {
  for (const c of cases) {
    if (c.kind === 'adjust') {
      it(`${c.name}: Benjamini-Hochberg and Holm`, () => {
        const p = c.p as number[]
        for (const [i, v] of adjustBH(p).entries()) near(v, (c.bh as number[])[i] as number)
        for (const [i, v] of adjustHolm(p).entries()) near(v, (c.holm as number[])[i] as number)
      })
      continue
    }
    it(`${c.name}: statistic and p to 1e-6`, () => {
      const r =
        c.kind === 'welch'
          ? welch(c.a as number[], c.b as number[])
          : c.kind === 'mwu'
            ? mannWhitney(c.a as number[], c.b as number[])
            : c.kind === 'pairedt'
              ? pairedT(c.a as number[], c.b as number[])
              : c.kind === 'wilcoxon'
                ? wilcoxon(c.a as number[], c.b as number[])
                : c.kind === 'anova'
                  ? anova(c.groups as number[][])
                  : kruskalWallis(c.groups as number[][])
      near(r.statistic, c.statistic as number)
      near(r.p as number, c.p as number)
      if (c.df !== undefined && typeof r.df === 'number') near(r.df, c.df)
    })
  }
  it('has at least 20 cases', () => expect(cases.length).toBeGreaterThanOrEqual(20))
})

describe('descriptives', () => {
  it('quartiles interpolate linearly and Tukey whiskers stop at 1.5 IQR', () => {
    expect(quantile([1, 2, 3, 4], 0.25)).toBeCloseTo(1.75)
    const s = summarize([1, 2, 3, 4, 5, 6, 7, 8, 9, 40])
    expect(s.median).toBe(5.5)
    expect(s.outliers).toEqual([40])
    expect(s.whiskerHi).toBe(9)
    expect(s.sem).toBeCloseTo(s.sd / Math.sqrt(10))
  })
  it('stars', () => {
    expect([0.2, 0.04, 0.005, 0.0005, 0.00001].map(stars)).toEqual(['ns', '*', '**', '***', '****'])
  })
})

describe('compareGroups', () => {
  const g = (name: string, values: number[], pairs?: string[]) => ({
    name,
    values,
    ...(pairs ? { pairs } : {}),
  })
  it('two groups: both tests, brackets from the chosen family', () => {
    const rows = compareGroups([g('A', [1, 2, 3, 4]), g('B', [6, 7, 8, 9])], {
      family: 'nonparametric',
    })
    expect(rows.map((r) => r.test)).toEqual(['Mann-Whitney U', 'Welch t-test'])
    expect(rows.filter((r) => r.bracket)).toHaveLength(1)
    near(rows[0]?.p as number, 0.0285714285714)
  })
  it('three groups: omnibus plus adjusted pairwise rows', () => {
    const rows = compareGroups([g('A', [1, 2, 3, 4]), g('B', [6, 7, 8, 9]), g('C', [3, 4, 5, 6])])
    expect(rows[0]?.omnibus).toBe(true)
    expect(rows[0]?.test).toBe('One-way ANOVA')
    const pair = rows.filter((r) => !r.omnibus)
    expect(pair).toHaveLength(3)
    for (const r of pair) expect(r.adj).toBeGreaterThanOrEqual(r.p)
  })
  it('paired: matches values by key', () => {
    const rows = compareGroups(
      [
        g('A', [1, 2, 3, 4, 5], ['a', 'b', 'c', 'd', 'e']),
        g('B', [2, 4, 5, 9, 8], ['e', 'a', 'b', 'c', 'd']),
      ],
      { paired: true },
    )
    expect(rows[0]?.test).toBe('Paired t-test')
    expect(rows[0]?.nA).toBe(5)
  })
})
