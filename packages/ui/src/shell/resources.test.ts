import { describe, expect, it } from 'vitest'
import { fmtGB, fromNative, pressure, systemPressure, tabsTotal } from './resources'

describe('resources', () => {
  it('rates memory pressure by the share of the limit', () => {
    expect(pressure({ usedBytes: 1, limitBytes: 10 })).toBe('ok')
    expect(pressure({ usedBytes: 7, limitBytes: 10 })).toBe('warn')
    expect(pressure({ usedBytes: 9.5, limitBytes: 10 })).toBe('high')
    expect(pressure({ usedBytes: 5, limitBytes: 0 })).toBe('ok')
  })
  it('formats sizes', () => {
    expect(fmtGB(1.46e9)).toBe('1.46 GB')
    expect(fmtGB(0.45e9)).toBe('450 MB')
    expect(fmtGB(32e9)).toBe('32 GB')
    expect(fmtGB(48e6)).toBe('48 MB')
  })
  it('rates the desktop by the memory taken on the whole computer', () => {
    expect(systemPressure({ totalBytes: 16e9, availableBytes: 12e9 })).toBe('ok')
    expect(systemPressure({ totalBytes: 16e9, availableBytes: 3e9 })).toBe('warn')
    expect(systemPressure({ totalBytes: 16e9, availableBytes: 1e9 })).toBe('high')
    expect(fmtGB(16 * 1024 ** 3, true)).toBe('16 GB')
  })
  it('adds up the tabs of a window', () => {
    expect(tabsTotal([614e6, 1.0e9, 679e6])).toEqual({ n: 3, bytes: 2.293e9 })
    expect(tabsTotal([])).toEqual({ n: 0, bytes: 0 })
  })
  it('reads the desktop numbers', () => {
    const r = fromNative({
      appBytes: 2e9,
      totalBytes: 16e9,
      availableBytes: 6e9,
      appCpu: 12.4,
      systemCpu: 40.2,
    })
    expect(r).toMatchObject({
      usedBytes: 2e9,
      limitBytes: 16e9,
      cpu: 12,
      systemCpu: 40,
      measured: true,
    })
  })
})
