import { describe, expect, it } from 'vitest'
import { isNewer } from './version'

describe('isNewer', () => {
  it('compares semver', () => {
    expect(isNewer('0.3.0', '0.2.0')).toBe(true)
    expect(isNewer('v0.2.1', '0.2.0')).toBe(true)
    expect(isNewer('0.2.0', '0.2.0')).toBe(false)
    expect(isNewer('0.1.9', '0.2.0')).toBe(false)
    expect(isNewer('1.0', '0.9.9')).toBe(true)
  })
})
