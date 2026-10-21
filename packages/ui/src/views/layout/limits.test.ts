import { describe, expect, it } from 'vitest'
import { formatLimit, limitError, parseLimit } from './limits'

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

describe('limit validation', () => {
  const lin = { scale: 'linear', range: 262144 }
  it('accepts sensible limits', () => {
    expect(limitError(150_000, 1, null, lin)).toBeNull()
    expect(limitError(-2000, 0, null, lin)).toBeNull()
    expect(limitError(1000, 0, 150_000, lin)).toBeNull()
    expect(limitError(null, 1, 5, lin)).toBeNull()
  })
  it('rejects impossible ones', () => {
    expect(limitError(-5, 1, null, lin)).toMatch(/above 0/)
    expect(limitError(0, 1, null, lin)).toMatch(/above 0/)
    expect(limitError(1e9, 1, null, lin)).toMatch(/range/)
    expect(limitError(150_000, 1, 200_000, lin)).toMatch(/above the minimum/)
    expect(limitError(200_000, 0, 150_000, lin)).toMatch(/below the maximum/)
    expect(limitError(300_000, 0, null, lin)).toMatch(/below/)
    expect(limitError(0, 0, 1000, { scale: 'log', range: 262144 })).toMatch(/log/)
  })
})
