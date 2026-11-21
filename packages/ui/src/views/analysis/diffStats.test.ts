import { describe, expect, it } from 'vitest'
import {
  adjustRows,
  compareCounts,
  compareLevels,
  diffCsv,
  log2Ratio,
  pairing,
} from './differential'

const lv = ['A', 'A', 'A', 'B', 'B', 'B']
const pairs = ['p1', 'p2', 'p3', 'p1', 'p2', 'p3']

describe('compareLevels', () => {
  it('paired: means, difference B minus A and a small p for a consistent shift', () => {
    const r = compareLevels({
      values: [1, 2, 3, 11.1, 12.2, 13.1],
      levels: lv,
      a: 'A',
      b: 'B',
      pairs,
      test: 'parametric',
    })
    expect(r.nA).toBe(3)
    expect(r.meanA).toBeCloseTo(2)
    expect(r.meanB).toBeCloseTo(12.1333, 3)
    expect(r.diff).toBeCloseTo(10.1333, 3)
    expect(r.p).toBeLessThan(0.01)
  })
  it('pairs only count when both sides have a value', () => {
    const r = compareLevels({
      values: [1, 2, 3, 11, undefined, 13],
      levels: lv,
      a: 'A',
      b: 'B',
      pairs,
      test: 'rank',
    })
    expect(r.nA).toBe(2)
    expect(r.nB).toBe(2)
  })
  it('unpaired groups use Welch or Mann-Whitney', () => {
    const base = { values: [1, 2, 3, 10, 11, 12], levels: lv, a: 'A', b: 'B', pairs: null }
    expect(compareLevels({ ...base, test: 'parametric' }).test).toMatch(/Welch/i)
    expect(compareLevels({ ...base, test: 'rank' }).test).toMatch(/Mann/i)
  })
  it('notes a cluster present in one condition only and ranks the percentages instead', () => {
    const r = compareCounts({
      y: [0, 0, 0, 20, 31, 25],
      total: [1000, 1200, 900, 1000, 1200, 900],
      levels: lv,
      a: 'A',
      b: 'B',
      pairs: null,
    })
    expect(r.note).toMatch(/present in one condition only/)
    expect(r.est).toBeUndefined()
    expect(r.test).toMatch(/Mann-Whitney/)
    expect(r.p).toBeLessThan(0.2)
    expect(r.p).toBeGreaterThan(0)
  })
  it('says why there is no p value', () => {
    const r = compareLevels({
      values: [1, 2, 3, 4, 5, 6],
      levels: ['A', 'A', 'A', 'B', undefined, undefined],
      a: 'A',
      b: 'B',
      pairs: null,
      test: 'parametric',
    })
    expect(Number.isNaN(r.p)).toBe(true)
    expect(r.note).toMatch(/fewer/)
  })
})

describe('adjustRows', () => {
  it('adjusts the defined p values and leaves the others empty', () => {
    const a = adjustRows([0.01, Number.NaN, 0.04, 0.03])
    expect(a[0]).toBeCloseTo(0.03)
    expect(Number.isNaN(a[1])).toBe(true)
    expect(a[2]).toBeCloseTo(0.04)
  })
})

describe('helpers', () => {
  it('log2 ratio of percentages is finite for an empty cluster', () => {
    expect(log2Ratio(0, 0)).toBe(0)
    expect(Number.isFinite(log2Ratio(5, 0))).toBe(true)
    expect(log2Ratio(4, 1)).toBeCloseTo(Math.log2(4.01 / 1.01))
  })
  it('writes a CSV with the level names in the header', () => {
    const csv = diffCsv(
      [
        {
          cluster: 'B cells',
          meanA: 1,
          meanB: 2,
          diff: 1,
          nA: 8,
          nB: 8,
          p: 0.01,
          adj: 0.02,
          test: 'paired t',
        },
      ],
      'Reference',
      'BCR-XL',
      false,
    )
    expect(csv.split('\n')[0]).toContain('difference_BCR-XL_minus_Reference')
    expect(csv).toContain('B cells,1,2,1,8,8,paired t,0.01,0.02')
  })
})

describe('pairing', () => {
  it('counts the pairing values present in both levels', () => {
    expect(pairing(lv, pairs, 'A', 'B')).toEqual({ complete: 3, total: 3 })
    expect(pairing(lv, ['x', 'x', 'y', 'y', 'y', 'z'], 'A', 'B')).toEqual({ complete: 1, total: 3 })
    // a key identical to the compared one pairs nothing
    expect(pairing(lv, lv, 'A', 'B').complete).toBe(0)
  })
})

describe('compareCounts', () => {
  it('fits the mixed model and reports the percentages', () => {
    const r = compareCounts({
      y: [10, 12, 9, 25, 30, 22],
      total: [100, 120, 90, 100, 120, 90],
      levels: lv,
      a: 'A',
      b: 'B',
      pairs,
    })
    expect(r.test).toMatch(/GLMM/)
    expect(r.est).toBeGreaterThan(0.5)
    expect(r.p).toBeLessThan(0.05)
    expect(r.meanA).toBeCloseTo(10.0, 0)
  })
  it('says why there is no p value', () => {
    const r = compareCounts({
      y: [0, 0, 0, 0, 0, 0],
      total: [10, 10, 10, 10, 10, 10],
      levels: lv,
      a: 'A',
      b: 'B',
      pairs: null,
    })
    expect(Number.isNaN(r.p)).toBe(true)
    expect(r.note).toMatch(/no cells/)
  })
})

describe('diffCsv columns', () => {
  it('keeps the original columns first and adds ids, medians, log2 FC and per-sample values', () => {
    const csv = diffCsv(
      [
        {
          cluster: 'NK',
          clusterId: 16,
          meanA: 9,
          meanB: 11,
          medA: 8.5,
          medB: 11.5,
          diff: 2,
          fold: 0.3,
          nA: 2,
          nB: 2,
          p: 6.14954e-6,
          adj: 0.05,
          test: 't',
          values: [1, undefined],
          counts: [10, 20],
        },
      ],
      'Ref',
      'Stim',
      false,
      ['s1', 's2'],
    )
    const [h, row] = csv.split('\n')
    expect(
      h?.startsWith(
        'cluster,mean_Ref,mean_Stim,difference_Stim_minus_Ref,n_Ref,n_Stim,test,p_value,p_adjusted_BH,cluster_id',
      ),
    ).toBe(true)
    expect(h).toContain('value_s1,value_s2,count_s1,count_s2')
    expect(row).toContain('6.14954e-6')
    expect(row?.endsWith(',1,,10,20')).toBe(true)
  })
})
