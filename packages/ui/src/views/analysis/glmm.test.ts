import { describe, expect, it } from 'vitest'
import counts from './bcrxl-counts.json'
import { fitBinomialGlmm } from './glmm'
import ref from './glmm.reference.json'

// reference: lme4::glmer (Laplace), see demo/beta/fix10/da10_reference.R
const samples = counts.samples
const cond = samples.map((s) => (s.condition === 'BCR-XL' ? 1 : 0))
const patients = [...new Set(samples.map((s) => s.patient))]
const group = samples.map((s) => patients.indexOf(s.patient))
const totals = samples.map((s) => s.counts.reduce((a, b) => a + b, 0))
const x = cond.map((c) => [1, c])
const log10 = (p: number) => Math.log10(Math.max(p, 1e-300))

describe('binomial GLMM against lme4', () => {
  for (const row of ref.rows) {
    const j = counts.clusters.indexOf(row.cluster)
    for (const paired of [true, false]) {
      const r = paired ? row.paired : row.unpaired
      it(`cluster ${row.cluster}${paired ? ', patient effect' : ', sample effect only'}`, () => {
        const fit = fitBinomialGlmm({
          y: samples.map((s) => s.counts[j] as number),
          m: totals,
          x,
          group: paired ? group : null,
        })
        expect(fit).not.toBeNull()
        if (!fit) return
        expect(fit.beta[1]).toBeCloseTo(r.estimate, 2)
        expect((fit.se[1] ?? 0) / r.se).toBeGreaterThan(0.97)
        expect((fit.se[1] ?? 0) / r.se).toBeLessThan(1.03)
        expect(Math.abs(log10(fit.p[1] as number) - log10(r.p))).toBeLessThan(0.1)
      })
    }
  }
  it('returns null for an empty cluster', () => {
    expect(
      fitBinomialGlmm({
        y: [0, 0, 0, 0],
        m: [10, 10, 10, 10],
        x: [
          [1, 0],
          [1, 0],
          [1, 1],
          [1, 1],
        ],
      }),
    ).toBeNull()
  })
})
