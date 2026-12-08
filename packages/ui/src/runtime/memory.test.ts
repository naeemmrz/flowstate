import { describe, expect, it } from 'vitest'
import { capForTotal, runMemory, runMemoryProblem } from './runMemory'
import {
  batchPeak,
  deviceBudget,
  ENGINE_HEAP,
  engineBytes,
  MEMORY_BUDGET,
  planMemory,
  WASM_DATA_LIMIT,
} from './runtime'

const f = (name: string, events: number, params: number) => ({ name, events, params })
const donors = 4 * 300_000 * 25 * 4
const big2M = 2_000_000 * 37 * 4
const huge5M = 5_000_000 * 47 * 4

describe('memory model', () => {
  it('estimates the measured engine memory of the stress project (1.42 GB for 1.36 GB of data)', () => {
    const e = engineBytes(donors + big2M + huge5M)
    expect(e).toBeGreaterThan(1.42e9)
    expect(e).toBeLessThan(1.6e9)
  })
  it('one budget, inside what one engine instance can ever hold', () => {
    expect(MEMORY_BUDGET).toBeLessThan(ENGINE_HEAP)
    expect(engineBytes(WASM_DATA_LIMIT)).toBeLessThan(ENGINE_HEAP)
    expect(engineBytes(WASM_DATA_LIMIT)).toBeGreaterThan(MEMORY_BUDGET)
  })
  it('lets a file that fits through without a question', () => {
    expect(planMemory([f('huge', 5_000_000, 47)], 0)).toBeNull()
    expect(planMemory([f('huge', 5_000_000, 47)], donors + big2M)).toBeNull()
  })
  it('counts what is loaded already: a file that fits alone asks on top of a full project', () => {
    const file = [f('huge', 5_000_000, 47)]
    expect(planMemory(file, 0)).toBeNull()
    const c = planMemory(file, 2.4e9)
    expect(c).not.toBeNull()
    expect(c?.loaded).toBeCloseTo(engineBytes(2.4e9), -6)
    expect(c?.estimate).toBeCloseTo(engineBytes(2.4e9 + huge5M), -6)
    expect(c?.estimate).toBeGreaterThan(MEMORY_BUDGET)
    expect(c?.canLoadAll).toBe(true)
    expect(c?.every).toBe(2)
  })
  it('the estimate grows with loaded + new, the same quantity the meter shows', () => {
    expect(batchPeak([f('huge', 5_000_000, 47)], donors)).toBeCloseTo(
      engineBytes(donors + huge5M),
      -3,
    )
    expect(batchPeak([f('x', 1, 1)], WASM_DATA_LIMIT)).toBeNull()
  })
  it('offers a subsample above what the engine can hold at all, and no full load', () => {
    const c = planMemory([f('giant', 20_000_000, 47)], 0)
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
      2.0e9,
    )
    expect(c).not.toBeNull()
    expect(c?.culprits).toEqual(['huge_5M'])
    expect(c?.canLoadAll).toBe(true)
    expect(c?.fitFirst).toBe(2)
  })
  it('one decision for a plate: same subsample for every well, or the first N', () => {
    const wells = Array.from({ length: 48 }, (_, i) => f(`well_${i + 1}`, 1_000_000, 25))
    const c = planMemory(wells, 0)
    expect(c?.every).toBe(2)
    expect(c?.fitFirst).toBeGreaterThan(30)
    expect(c?.fitFirst).toBeLessThan(48)
    expect(c?.culprits.length).toBe(48 - (c?.fitFirst ?? 0))
    expect(c?.culprits.at(-1)).toBe('well_48')
    expect(c?.budget).toBe(MEMORY_BUDGET)
  })
})

describe('run memory against the same budget', () => {
  // the stress run: FlowSOM, 18 markers, 6 samples (8.2M events), 1,000,000 per sample (3.2M)
  const shape = { kind: 'flowsom' as const, total: 8.2e6, fit: 3.2e6, params: 18 }
  const loaded = donors + big2M + huge5M
  it('estimates the measured peaks (samples 3.88 GB, worker 2.62 GB)', () => {
    const m = runMemory(shape, loaded)
    expect(m.samples).toBeGreaterThan(3.88e9)
    expect(m.samples).toBeLessThan(4.1e9)
    expect(m.worker).toBeGreaterThan(2.62e9)
    expect(m.worker).toBeLessThan(2.9e9)
    // the meter's share of the run is what it adds to the samples' engine
    expect(m.samples - m.total).toBeCloseTo(engineBytes(loaded), -3)
  })
  it('refuses it (0.4 GB short of the trap) and offers a size that fits', () => {
    const p = runMemoryProblem(shape, loaded)
    expect(p?.message).toMatch(
      /needs about 4\.0 GB of memory; the browser engine can use about 3\.6 GB/,
    )
    expect(p?.suggest).toBeGreaterThan(1_000_000)
    expect(p?.suggest).toBeLessThan(3_200_000)
    expect(runMemoryProblem({ ...shape, fit: p?.suggest ?? 0 }, loaded)).toBeNull()
  })
  it('counts what is loaded: the same run on fewer samples passes', () => {
    expect(runMemoryProblem(shape, donors)).toBeNull()
  })
  it('turns the suggestion into a per-sample cap for per-sample methods', () => {
    const sizes = [3e5, 3e5, 3e5, 3e5, 2e6, 5e6]
    const c = capForTotal(1_460_000, sizes)
    expect(sizes.reduce((a, z) => a + Math.min(c, z), 0)).toBeLessThanOrEqual(1_460_000)
    expect(sizes.reduce((a, z) => a + Math.min(c + 1, z), 0)).toBeGreaterThan(1_460_000)
    expect(capForTotal(1e9, sizes)).toBe(5e6)
  })
})

describe('budget on smaller computers', () => {
  it('keeps the measured budget at 8 GB and up, or when the browser does not say', () => {
    expect(deviceBudget(8)).toBe(MEMORY_BUDGET)
    expect(deviceBudget(undefined)).toBe(MEMORY_BUDGET)
    expect(deviceBudget(0)).toBe(MEMORY_BUDGET)
  })
  it('scales down below 8 GB', () => {
    expect(deviceBudget(4)).toBeCloseTo(1.8e9, -6)
    expect(deviceBudget(2)).toBeCloseTo(0.9e9, -6)
    expect(deviceBudget(4)).toBeLessThan(MEMORY_BUDGET)
  })
})
