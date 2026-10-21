import { describe, expect, it } from 'vitest'
import { BASE_RESIDENT, batchPeak, MEMORY_BUDGET, PEAK_FACTOR, planMemory } from './runtime'

const f = (name: string, events: number, params: number) => ({ name, events, params })

describe('memory model', () => {
  it('estimates the measured peak of a 5M x 47 file (2.8 GB)', () => {
    const peak = batchPeak([f('huge', 5_000_000, 47)], 0) ?? 0
    expect(peak).toBeGreaterThan(2.6e9)
    expect(peak).toBeLessThan(3.0e9)
    expect(peak).toBeCloseTo(BASE_RESIDENT + 940e6 * PEAK_FACTOR, -6)
  })
  it('lets a file that fits through without a question', () => {
    expect(planMemory([f('huge', 5_000_000, 47)], 0)).toBeNull()
  })
  it('offers a subsample above what the engine can hold at all, and no full load', () => {
    const c = planMemory([f('giant', 9_000_000, 47)], 0)
    expect(c?.canLoadAll).toBe(false)
    expect(c?.every).toBe(2)
    expect(c?.culprits).toEqual(['giant'])
  })
  it('refuses only when even the coarsest subsample cannot fit', () => {
    const c = planMemory([f('vast', 4_000_000_000, 47)], 0)
    expect(c?.every).toBeNull()
    expect(c?.canLoadAll).toBe(false)
  })
  it('names the big file of a mixed drop, not the small one that tips it over', () => {
    const c = planMemory(
      [
        f('huge_5M', 5_000_000, 47),
        f('big_2M', 2_000_000, 34),
        f('mid_150', 1_000_000, 37),
        f('panel_donor1', 300_000, 25),
      ],
      0,
    )
    expect(c).not.toBeNull()
    expect(c?.culprits).toEqual(['huge_5M'])
    expect(c?.canLoadAll).toBe(true)
    expect(c?.fitFirst).toBeGreaterThanOrEqual(1)
  })
  it('one decision for a plate: same subsample for every well, or the first N', () => {
    const wells = Array.from({ length: 48 }, (_, i) => f(`well_${i + 1}`, 300_000, 25))
    const c = planMemory(wells, 0)
    expect(c?.every).toBe(2)
    expect(c?.fitFirst).toBeGreaterThan(30)
    expect(c?.fitFirst).toBeLessThan(48)
    expect(c?.culprits.length).toBe(48 - (c?.fitFirst ?? 0))
    expect(c?.culprits.at(-1)).toBe('well_48')
    expect(c?.budget).toBe(MEMORY_BUDGET)
  })
})
