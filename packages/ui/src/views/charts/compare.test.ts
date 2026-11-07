import { describe, expect, it } from 'vitest'
import { compareGroupsFull } from './compare'

const two = [
  { name: 'A', values: [1, 2, 3, 4.5] },
  { name: 'B', values: [3, 4, 5.5, 6] },
]

describe('Tukey and Dunnett with two groups', () => {
  for (const adjust of ['tukey', 'dunnett'] as const) {
    it(`${adjust} says it is the Welch t-test`, () => {
      const r = compareGroupsFull(two, { adjust })
      expect(r.notes.some((n) => /two groups is the Welch t-test/.test(n))).toBe(true)
      expect(r.rows.some((x) => x.test.startsWith('Welch'))).toBe(true)
    })
  }
  it('Tukey rows with three groups carry the studentized range statistic', () => {
    const r = compareGroupsFull([...two, { name: 'C', values: [6, 7, 8, 9.5] }], {
      adjust: 'tukey',
    })
    expect(r.rows.some((x) => x.test === 'Tukey HSD')).toBe(true)
    expect(r.notes.some((n) => /two groups/.test(n))).toBe(false)
    expect(r.rows.filter((x) => x.test === 'Tukey HSD').every((x) => x.statistic >= 0)).toBe(true)
  })
})
