import { describe, expect, it } from 'vitest'
import {
  diffMatrices,
  identity,
  isUnstainedName,
  matchControl,
  parseMatrixText,
  serializeMatrixCsv,
  setCell,
  validateSpillover,
} from './spillover'

describe('spillover matrices', () => {
  it('round-trips through CSV', () => {
    const spec = setCell(identity(['FITC-A', 'PE-A', 'APC-A']), 0, 1, 0.123)
    const parsed = parseMatrixText(serializeMatrixCsv(spec))
    expect(parsed).toEqual({ ok: true, spec })
  })
  it('accepts tab-separated, unlabelled and percent matrices', () => {
    const r = parseMatrixText('A\tB\n100\t5\n2\t100')
    expect(r).toEqual({ ok: true, spec: { detectors: ['A', 'B'], values: [1, 0.05, 0.02, 1] } })
  })
  it('reports shape and numeric errors precisely', () => {
    expect(parseMatrixText('A,B\n1,0')).toMatchObject({ ok: false })
    expect(parseMatrixText('A,B\n1,x\n0,1')).toMatchObject({
      ok: false,
      error: expect.stringContaining('"x"'),
    })
    expect(parseMatrixText('A,A\n1,0\n0,1')).toMatchObject({
      ok: false,
      error: expect.stringContaining('unique'),
    })
  })
  it('detects singular matrices', () => {
    expect(validateSpillover(identity(['A', 'B'])).ok).toBe(true)
    const s = validateSpillover({ detectors: ['A', 'B'], values: [1, 1, 1, 1] })
    expect(s.ok).toBe(false)
    expect(s.error).toMatch(/singular/)
    expect(
      validateSpillover({ detectors: ['A', 'B'], values: [1, 0.9, 0.9, 1] }).pivotRatio,
    ).toBeGreaterThan(4)
  })
  it('diffs by detector name', () => {
    const ref = identity(['A', 'B'])
    const cur = { detectors: ['B', 'A'], values: [1, 0.2, 0, 1] }
    expect(diffMatrices(cur, ref)).toEqual([{ row: 0, col: 1, from: 0, to: 0.2 }])
  })
})

describe('control matching', () => {
  const params = [
    { index: 1, name: 'FSC-A', stain: null, kind: 'scatter' },
    { index: 2, name: 'FITC-A', stain: 'CD3', kind: 'fluor' },
    { index: 3, name: 'PE-A', stain: 'CD19', kind: 'fluor' },
  ] as never
  it('matches by stain or channel name, longest wins', () => {
    expect(matchControl('SingleStain_CD19.fcs', params)).toBe('PE-A')
    expect(matchControl('FITC only', params)).toBe('FITC-A')
    expect(matchControl('mystery', params)).toBeNull()
  })
  it('recognises unstained controls', () => {
    expect(isUnstainedName('Unstained 01')).toBe(true)
    expect(isUnstainedName('CD3 FITC')).toBe(false)
  })
})

import { canApply, detectorNames } from './spillover'

describe('applicability', () => {
  it('requires every detector to exist in the sample', () => {
    expect(canApply(identity(['A', 'B']), [{ name: 'A' }, { name: 'B' }, { name: 'C' }])).toBe(true)
    expect(canApply(identity(['A', 'B']), [{ name: 'A' }])).toBe(false)
  })
  it('blank matrices use colour channels only', () => {
    const params = [
      { name: 'FSC-A', kind: 'scatter' },
      { name: 'FITC-A', kind: 'fluor' },
      { name: 'Time', kind: 'time' },
    ] as never
    expect(detectorNames(params)).toEqual(['FITC-A'])
  })
})
