import { describe, expect, it } from 'vitest'
import { formatLimit, parseLimit } from './limits'

describe('axis limits', () => {
  it('parses suffixes, exponents and plain numbers', () => {
    expect(parseLimit('500K')).toBe(500_000)
    expect(parseLimit('500k')).toBe(500_000)
    expect(parseLimit('0.5M')).toBe(500_000)
    expect(parseLimit('1e5')).toBe(100_000)
    expect(parseLimit('500000')).toBe(500_000)
    expect(parseLimit('500,000')).toBe(500_000)
    expect(parseLimit(' -2k ')).toBe(-2000)
    expect(parseLimit('.5')).toBe(0.5)
  })
  it('empty or auto means automatic; junk is rejected', () => {
    expect(parseLimit('')).toBeNull()
    expect(parseLimit('Auto')).toBeNull()
    expect(parseLimit('abc')).toBeUndefined()
    expect(parseLimit('5KK')).toBeUndefined()
  })
  it('formats the way it parses', () => {
    expect(formatLimit(500_000)).toBe('500K')
    expect(formatLimit(1_200_000)).toBe('1.2M')
    expect(formatLimit(-2000)).toBe('-2K')
    expect(formatLimit(0.25)).toBe('0.25')
    expect(formatLimit(null)).toBe('')
    for (const v of [500_000, 1_234_567, 262_144, 12, -150]) {
      expect(parseLimit(formatLimit(v))).toBeCloseTo(v, 0)
    }
  })
})
