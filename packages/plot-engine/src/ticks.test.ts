import type { Tick } from '@flowstate/schemas'
import { describe, expect, it } from 'vitest'
import { layoutTicks } from './ticks'

const log10 = (v: number) => Math.log10(v)
/** Decade ticks of a log axis between raw lo and hi, as the engine gives them (scale = log10). */
function logTicks(lo: number, hi: number): Tick[] {
  const out: Tick[] = []
  const sup = '⁰¹²³⁴⁵⁶⁷⁸⁹'
  for (let k = 0; k <= 6; k++)
    for (let m = 1; m <= 9; m++) {
      const v = m * 10 ** k
      if (v < lo || v > hi) continue
      const label = m === 1 ? (k === 0 ? '1' : k === 1 ? '10' : `10${sup[k]}`) : ''
      out.push({ value: log10(v), label, major: m === 1 })
    }
  return out
}

describe('zoomed decade axis', () => {
  const px = (lo: number, hi: number) => (v: number) =>
    ((v - log10(lo)) / (log10(hi) - log10(lo))) * 400

  it('labels minor ticks when fewer than two decades are in view', () => {
    const [lo, hi] = [3e4, 2.5e5]
    const laid = layoutTicks(logTicks(lo, hi), px(lo, hi), log10(lo), log10(hi), 38)
    const labels = laid.filter((t) => t.labelled).map((t) => t.label)
    expect(labels.length).toBeGreaterThanOrEqual(2)
    expect(labels).toContain('10⁵')
    expect(labels).toContain('5×10⁴')
    expect(labels).toContain('2×10⁵')
  })

  it('labels them with no decade in view at all when a major is beside the run', () => {
    // between 10⁴ and 10⁵ only the 10⁴ major and its minors: counted up from it
    const [lo, hi] = [1e4, 9.5e4]
    const laid = layoutTicks(logTicks(lo, hi), px(lo, hi), log10(lo), log10(hi), 38)
    const labels = laid.filter((t) => t.labelled).map((t) => t.label)
    expect(labels).toContain('10⁴')
    expect(labels).toContain('5×10⁴')
  })

  it('uses plain numbers in low decades and leaves full axes alone', () => {
    const [lo, hi] = [150, 1500]
    const laid = layoutTicks(logTicks(lo, hi), px(lo, hi), log10(lo), log10(hi), 38)
    const labels = laid.filter((t) => t.labelled).map((t) => t.label)
    expect(labels).toEqual(expect.arrayContaining(['200', '500']))
    // two decades or more in view: only the decades are labelled
    const full = layoutTicks(logTicks(1, 1e5), px(1, 1e5), 0, 5, 38)
    expect(full.filter((t) => t.labelled).every((t) => t.major)).toBe(true)
  })

  it('counts down from the decade above on a negative axis too', () => {
    // -10³ … -10² in value order: -10³, -9×10², …, -2×10², -10²
    const ticks: Tick[] = [{ value: -3, label: '-10³', major: true }]
    for (let m = 9; m >= 2; m--) ticks.push({ value: -2 - log10(m), label: '', major: false })
    const laid = layoutTicks(ticks, (v) => (v + 3) * 400, -3, -2.2, 38)
    const labels = laid.filter((t) => t.labelled).map((t) => t.label)
    expect(labels).toContain('-10³')
    expect(labels).toContain('-500')
  })
})
