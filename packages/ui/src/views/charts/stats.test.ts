import { describe, expect, it } from 'vitest'
import { alignPairs, compareGroups, compareGroupsFull } from './compare'
import {
  adjustBH,
  adjustHolm,
  anova,
  bracketPText,
  formatP,
  friedman,
  g6,
  kruskalWallis,
  mannWhitney,
  normalQuantile,
  pairedT,
  quantile,
  rmAnova,
  stars,
  summarize,
  tQuantile,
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
  diff?: number
  ci?: [number, number]
  effect?: number
  data?: number[][]
  epsilon?: number
  p_uncorrected?: number
  control?: number[]
  pairs?: { i: number; j: number; p: number; statistic: number }[]
  keysA?: string[]
  keysB?: string[]
  wilcoxon_p?: number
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
    if (c.kind === 'rmanova') {
      it(`${c.name}: repeated-measures F, Greenhouse-Geisser epsilon and p`, () => {
        const r = rmAnova(c.data as number[][])
        near(r.statistic, c.statistic as number)
        near(r.epsilon as number, c.epsilon as number)
        near(r.pUncorrected as number, c.p_uncorrected as number)
        near(r.p, c.p as number)
        near(r.effect as number, c.effect as number)
      })
      continue
    }
    if (c.kind === 'friedman') {
      it(`${c.name}: Friedman chi-square, p and Kendall's W`, () => {
        const r = friedman(c.data as number[][])
        near(r.statistic, c.statistic as number)
        near(r.p, c.p as number)
        near(r.effect as number, c.effect as number)
      })
      continue
    }
    if (c.kind === 'tukey') {
      it(`${c.name}: Tukey HSD p against scipy.stats.tukey_hsd`, () => {
        const gs = (c.groups as number[][]).map((v, i) => ({ name: `G${i}`, values: v }))
        const rows = compareGroups(gs, { adjust: 'tukey' }).filter((r) => !r.omnibus)
        for (const w of c.pairs ?? []) {
          const r = rows.find((x) => x.a === w.i && x.b === w.j)
          near(r?.adj as number, w.p, 1e-6)
          // scipy's statistic is the mean difference
          near(Math.abs(r?.diff as number), Math.abs(w.statistic), 1e-6)
        }
      })
      continue
    }
    if (c.kind === 'dunnett') {
      it(`${c.name}: Dunnett p against scipy.stats.dunnett`, () => {
        const gs = [c.control as number[], ...(c.groups as number[][])].map((v, i) => ({
          name: `G${i}`,
          values: v,
        }))
        const rows = compareGroups(gs, { adjust: 'dunnett', control: 0 }).filter((r) => !r.omnibus)
        expect(rows).toHaveLength((c.groups as number[][]).length)
        for (const [i, p] of (c.p as unknown as number[]).entries()) {
          const r = rows.find((x) => x.b === i + 1)
          // scipy integrates the multivariate t quasi-randomly (about 1e-4 absolute)
          expect(Math.abs((r?.adj as number) - p)).toBeLessThan(5e-4)
          near(
            Math.abs(r?.statistic as number),
            Math.abs((c.statistic as unknown as number[])[i] as number),
            1e-6,
          )
        }
      })
      continue
    }
    if (c.kind === 'pairedavg') {
      it(`${c.name}: replicates averaged per key, then paired t and Wilcoxon`, () => {
        const g = (name: string, values: number[], keys: string[]) => ({
          name,
          values,
          pairs: keys,
        })
        const out = compareGroupsFull(
          [
            g('A', c.a as number[], c.keysA as string[]),
            g('B', c.b as number[], c.keysB as string[]),
          ],
          { paired: true, pairing: 'average', pairName: 'Donor' },
        )
        const t = out.rows.find((r) => r.test === 'Paired t-test')
        near(t?.statistic as number, c.statistic as number)
        near(t?.p as number, c.p as number)
        expect(t?.nA).toBe(4)
        const tci = t?.ci as [number, number]
        const cci = c.ci as [number, number]
        near(tci[0], cci[0])
        near(tci[1], cci[1])
        near(
          out.rows.find((r) => r.test === 'Wilcoxon signed-rank')?.p as number,
          c.wilcoxon_p as number,
        )
        expect(out.notes.join(' ')).toContain('Replicates averaged per Donor')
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
      // difference, 95 % CI and effect size (Welch / paired t: scipy's t interval; rank tests: the
      // Hodges-Lehmann interval found by inverting the exact test over shifts)
      if (c.diff !== undefined) near(r.diff as number, c.diff)
      if (c.ci) {
        near((r.ci as [number, number])[0], c.ci[0])
        near((r.ci as [number, number])[1], c.ci[1])
      }
      if (c.effect !== undefined) near(r.effect as number, c.effect)
    })
  }
  it('has at least 40 cases', () => expect(cases.length).toBeGreaterThanOrEqual(40))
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
  const g = (name: string, values: number[], pairs?: (string | undefined)[]) => ({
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

describe('quantiles', () => {
  it('normal and t quantiles', () => {
    near(normalQuantile(0.025), 1.959963984540054)
    near(tQuantile(0.025, 5), 2.5705818366147395)
    near(tQuantile(0.025, 1), 12.706204736432095)
  })
})

describe('number formats', () => {
  it('p on screen: 3 significant figures from 0.001, 2 below', () => {
    expect([0.00297, 0.0285714, 0.5, 4.05043e-5, 0.0004, 1].map(formatP)).toEqual([
      '0.00297',
      '0.0286',
      '0.500',
      '4.1e-5',
      '4.0e-4',
      '1',
    ])
  })
  it('p on a bracket', () => {
    expect([0.043, 0.003, 0.0004, 0.00001, 0.4].map(bracketPText)).toEqual([
      'p = 0.043',
      'p = 0.0030',
      'p < 0.001',
      'p < 0.0001',
      'p = 0.40',
    ])
  })
  it('g6 is %.6g', () => {
    expect(
      [4.05043e-5, 0.00297123456, 123456.7, 1234567, 0, 1, 0.1 + 0.2, -2.5e-7].map(g6),
    ).toEqual(['4.05043e-05', '0.00297123', '123457', '1.23457e+06', '0', '1', '0.3', '-2.5e-07'])
  })
})

describe('pairing', () => {
  const g = (
    name: string,
    values: number[],
    pairs?: (string | undefined)[],
    labels?: string[],
  ) => ({
    name,
    values,
    ...(pairs ? { pairs } : {}),
    ...(labels ? { labels } : {}),
  })
  const ctrl = g('Ctrl', [1, 2, 3, 4], ['D1', 'D2', 'D3', 'D4'], ['c1', 'c2', 'c3', 'c4'])
  it('refuses a key that is not one-to-one, names the offenders, lists the dropped samples', () => {
    const stim = g(
      'Stim',
      [2, 3, 4, 5, 6, 9],
      ['D1', 'D1', 'D2', 'D3', 'D4', 'd5'],
      ['s1', 's1b', 's2', 's3', 's4', 's5'],
    )
    const out = compareGroupsFull([ctrl, stim], { paired: true, pairName: 'Donor' })
    expect(out.rows).toHaveLength(0)
    expect(out.error).toBe(
      'Pairing by Donor is not one-to-one: D1 has 2 Stim samples; d5 has no Ctrl',
    )
    expect(out.dropped.map((d) => d.label).sort()).toEqual(['s1', 's1b', 's5'])
  })
  it('a shared key like $TOT (every sample the same) is refused, never paired with the first match', () => {
    const a = g('Ctrl', [1, 2, 3, 4], ['30000', '30000', '30000', '30000'])
    const b = g('Stim', [5, 6, 7, 8], ['30000', '30000', '30000', '30000'])
    const out = compareGroupsFull([a, b], { paired: true, pairName: 'tot' })
    expect(out.rows).toHaveLength(0)
    expect(out.error).toContain('30000 has 4 Ctrl samples')
  })
  it('a one-to-one design runs and never reuses a sample', () => {
    const stim = g('Stim', [2, 3, 5, 5.5], ['D4', 'D3', 'D2', 'D1'])
    const out = compareGroupsFull([ctrl, stim], { paired: true, pairName: 'Donor' })
    expect(out.error).toBeUndefined()
    expect(out.rows[0]?.nA).toBe(4)
    expect(out.rows[0]?.test).toBe('Paired t-test')
  })
  it('samples without a key are reported', () => {
    const a = g('Ctrl', [1, 2, 3], ['D1', 'D2', undefined], ['c1', 'c2', 'c3'])
    const b = g('Stim', [2, 3, 4], ['D1', 'D2', 'D3'])
    const out = compareGroupsFull([a, b], { paired: true, pairName: 'Donor' })
    expect(out.error).toContain('c3 has no Donor value')
  })
  it('average mode: n is the number of keys, incomplete keys are dropped and listed', () => {
    const a = g('Ctrl', [1, 3, 2, 4, 9], ['D1', 'D1', 'D2', 'D3', 'D9'], ['a', 'b', 'c', 'd', 'e'])
    const b = g('Stim', [4, 5, 6], ['D1', 'D2', 'D3'], ['x', 'y', 'z'])
    const al = alignPairs([a, b], 'average', 'Donor')
    expect(al.values).toEqual([
      [2, 2, 4],
      [4, 5, 6],
    ])
    expect(al.dropped).toEqual([
      { group: 'Ctrl', label: 'e', reason: 'no Stim sample for Donor D9' },
    ])
  })
  it('three paired groups: repeated-measures ANOVA with epsilon, then paired post-hoc', () => {
    const keys = ['a', 'b', 'c', 'd', 'e']
    const rows = compareGroups(
      [
        g('X', [1, 2, 3, 4, 5], keys),
        g('Y', [2, 4, 5, 7, 9], keys),
        g('Z', [4, 5, 8, 8, 12], keys),
      ],
      { paired: true, pairName: 'Donor' },
    )
    expect(rows[0]?.test).toContain('Repeated-measures ANOVA')
    expect(rows[0]?.epsilon).toBeGreaterThan(0.5)
    expect(rows.filter((r) => !r.omnibus).every((r) => r.test === 'Paired t-test')).toBe(true)
    const np = compareGroups(
      [
        g('X', [1, 2, 3, 4, 5], keys),
        g('Y', [2, 4, 5, 7, 9], keys),
        g('Z', [4, 5, 8, 8, 12], keys),
      ],
      { paired: true, family: 'nonparametric', pairName: 'Donor' },
    )
    expect(np[0]?.test).toBe('Friedman')
    expect(np.filter((r) => !r.omnibus).every((r) => r.test === 'Wilcoxon signed-rank')).toBe(true)
  })
})

describe('degenerate cases', () => {
  const g = (name: string, values: number[]) => ({ name, values })
  it('a group with n < 2 is left out with a note, never an n/a row', () => {
    const out = compareGroupsFull([g('A', [1, 2, 3]), g('B', [4, 5, 6]), g('C', [9])])
    expect(out.excluded).toEqual(['C'])
    expect(out.notes[0]).toContain('C has n = 1')
    expect(out.rows.every((r) => Number.isFinite(r.p))).toBe(true)
    expect(out.rows.every((r) => r.nameA !== 'C' && r.nameB !== 'C')).toBe(true)
  })
  it('eight groups of one sample give no rows and one note', () => {
    const out = compareGroupsFull(Array.from({ length: 8 }, (_, i) => g(`G${i}`, [i])))
    expect(out.rows).toHaveLength(0)
    expect(out.notes).toEqual(['8 groups have n = 1: left out of the tests'])
  })
  it('all values equal: p = 1 with a note (every test)', () => {
    const out = compareGroupsFull([g('A', [0, 0, 0, 0]), g('B', [0, 0, 0, 0])])
    for (const r of out.rows) expect(r.p).toBe(1)
    expect(out.notes.join(' ')).toContain('all values are equal')
    expect(
      kruskalWallis([
        [1, 1],
        [1, 1],
      ]).p,
    ).toBe(1)
    expect(
      anova([
        [2, 2],
        [2, 2],
      ]).p,
    ).toBe(1)
  })
  it('Wilcoxon with one pair needs at least 2 pairs', () => {
    const r = wilcoxon([3], [1])
    expect(Number.isNaN(r.p)).toBe(true)
    expect(r.note).toBe('needs at least 2 pairs')
    expect(Number.isNaN(pairedT([3], [1]).p)).toBe(true)
  })
  it('Tukey and Dunnett fall back with a note when the design does not allow them', () => {
    const out = compareGroupsFull([g('A', [1, 2, 3]), g('B', [2, 3, 4]), g('C', [5, 6, 7])], {
      family: 'nonparametric',
      adjust: 'tukey',
    })
    expect(out.notes.join(' ')).toContain('Tukey HSD needs the parametric unpaired design')
    expect(
      out.rows.filter((r) => !r.omnibus).every((r) => r.adjustment === 'Benjamini-Hochberg'),
    ).toBe(true)
  })
  it('Dunnett lists only comparisons with the control', () => {
    const out = compareGroupsFull(
      [g('A', [1, 2, 3, 4]), g('B', [2, 3, 4, 5]), g('C', [5, 6, 7, 8]), g('D', [1, 2, 2, 3])],
      { adjust: 'dunnett', control: 2 },
    )
    const pw = out.rows.filter((r) => !r.omnibus)
    expect(pw).toHaveLength(3)
    expect(pw.every((r) => r.nameA === 'C')).toBe(true)
  })
  it('the first adjusted p is always present (equal to the raw p when BH leaves it)', () => {
    const rows = compareGroups([
      g('A', [1, 2, 3, 4]),
      g('B', [6, 7, 8, 9]),
      g('C', [6.5, 7.5, 8.5, 9.5]),
    ])
    for (const r of rows.filter((x) => !x.omnibus)) expect(Number.isFinite(r.adj)).toBe(true)
  })
})
