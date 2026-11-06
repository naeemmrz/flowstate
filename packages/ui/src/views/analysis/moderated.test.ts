import { describe, expect, it } from 'vitest'
import ref from './limma.reference.json'
import { digamma, fitFDist, moderatedRows, trigamma, trigammaInverse } from './moderated'

// reference: limma lmFit + eBayes (trend = FALSE), see demo/beta/fix10/da10_reference.R
describe('special functions', () => {
  it('digamma and trigamma', () => {
    expect(digamma(1)).toBeCloseTo(-0.5772156649, 9)
    expect(digamma(0.5)).toBeCloseTo(-1.963510026, 9)
    expect(trigamma(1)).toBeCloseTo(Math.PI ** 2 / 6, 9)
    expect(trigamma(0.5)).toBeCloseTo(Math.PI ** 2 / 2, 9)
  })
  it('trigamma inverse', () => {
    for (const y of [0.3, 1, 4.5, 20]) expect(trigammaInverse(trigamma(y))).toBeCloseTo(y, 5)
  })
  it('fitFDist recovers a known prior roughly', () => {
    const x = Array.from({ length: 2000 }, (_, i) => 0.5 * (1 + ((i * 37) % 100) / 100))
    const f = fitFDist(
      x,
      x.map(() => 6),
    )
    expect(f.s20).toBeGreaterThan(0)
  })
})

describe('moderated t against limma', () => {
  const levels = ref.condition
  const rows = ref.Y as (number | null)[][]
  for (const paired of [true, false]) {
    it(paired ? 'paired design (patient + condition)' : 'unpaired design', () => {
      const out = moderatedRows(
        rows.map((r) => ({
          values: r.map((v) => v ?? undefined),
          levels,
          a: 'A',
          b: 'B',
          pairs: paired ? ref.patient : null,
        })),
      )
      const R = paired ? ref.paired : ref.unpaired
      let n = 0
      out.forEach((o, i) => {
        const rp = R.p[i] as number | null
        if (rp === null || !Number.isFinite(o.p)) return
        n++
        expect(o.t).toBeCloseTo(R.t[i] as number, 4)
        expect(Math.abs(Math.log10(o.p) - Math.log10(rp))).toBeLessThan(0.01)
      })
      expect(n).toBeGreaterThan(25)
    })
  }
})
