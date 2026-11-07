import { describe, expect, it } from 'vitest'
import counts from './bcrxl-counts.json'
import { fitBinomialGlmm } from './glmm'
import ref from './glmm.reference.json'
import ubRef from './glmm.unbalanced.reference.json'
import ubCounts from './unbalanced-counts.json'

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
  // unbalanced small design (patients 5 and 6 have no Reference): the SE must be summary(glmer)'s,
  // not the one at fixed variance components (Metacluster 3: p 0.0176, RX would give 0.0016)
  describe('unbalanced 6 v 4 design, Wald p as summary(glmer)', () => {
    const us = ubCounts.samples
    const ux = us.map((s) => [1, s.condition === 'BCR-XL' ? 1 : 0])
    const up = [...new Set(us.map((s) => s.patient))]
    const ug = us.map((s) => up.indexOf(s.patient))
    const um = us.map((s) => s.counts.reduce((a, b) => a + b, 0))
    for (const row of ubRef.rows) {
      const j = ubCounts.clusters.indexOf(row.cluster)
      for (const paired of [true, false]) {
        const r = paired ? row.paired : row.unpaired
        it(`${row.cluster}${paired ? ', patient effect' : ', sample effect only'}`, () => {
          const fit = fitBinomialGlmm({
            y: us.map((s) => s.counts[j] as number),
            m: um,
            x: ux,
            group: paired ? ug : null,
          })
          expect(fit).not.toBeNull()
          if (!fit) return
          expect(fit.beta[1]).toBeCloseTo(r.estimate, 2)
          expect(Math.abs((fit.se[1] ?? 0) / r.se - 1)).toBeLessThan(0.03)
          expect(Math.abs(log10(fit.p[1] as number) - log10(r.p))).toBeLessThan(0.02)
        })
      }
    }
  })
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
