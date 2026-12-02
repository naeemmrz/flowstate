import { describe, expect, it } from 'vitest'
import { dataCutOff } from './dataEnd'

/** A 58-byte FCS header with the given DATA end offset. */
const header = (end: number) =>
  `FCS3.0    ${'58'.padStart(8)}${'1000'.padStart(8)}${'1001'.padStart(8)}${String(end).padStart(8)}${'0'.padStart(8)}${'0'.padStart(8)}`

describe('dataCutOff', () => {
  it('reads the DATA end offset at bytes 34-41', () => {
    expect(header(5000).slice(34, 42).trim()).toBe('5000')
  })
  it('accepts a whole file and the usual one-byte writer slip', () => {
    expect(dataCutOff(header(4999), 5000)).toBe(false) // end is the last byte
    expect(dataCutOff(header(5000), 5000)).toBe(false) // PengQiu: end one past the last byte
    expect(dataCutOff(header(5001), 5000)).toBe(false)
  })
  it('flags a real shortfall', () => {
    expect(dataCutOff(header(5002), 5000)).toBe(true)
    expect(dataCutOff(header(9999), 5000)).toBe(true)
  })
  it('ignores offsets kept in the TEXT keywords', () => {
    expect(dataCutOff(header(0), 10)).toBe(false)
  })
})
