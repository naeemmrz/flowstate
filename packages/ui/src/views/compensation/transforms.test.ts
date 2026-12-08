import { describe, expect, it } from 'vitest'
import { defaultTransformFor } from '../gating/lib'
import {
  autoLogicleW,
  BIEX_DEFAULTS,
  defaultSpecFor,
  PRESETS,
  setField,
  specIsValid,
} from './transforms'

describe('transform presets', () => {
  it('logicle auto-W follows the Parks rule and clamps', () => {
    expect(autoLogicleW(262144, 4.5, 0)).toBe(0.5)
    expect(autoLogicleW(262144, 4.5, -150)).toBeCloseTo((4.5 - Math.log10(262144 / 150)) / 2, 9)
    expect(autoLogicleW(262144, 4.5, -1e9)).toBe(2)
  })
  it('presets only touch colour parameters', () => {
    const scatter = { kind: 'scatter', range: 262144, p01: 0 } as never
    const fluor = { kind: 'fluor', range: 262144, p01: -200 } as never
    for (const p of PRESETS) {
      expect(p.make(scatter)).toBeNull()
      expect(p.make(fluor)).not.toBeNull()
    }
  })
  it('FlowJo biex default has width -10 and 4.42 decades', () => {
    expect(defaultSpecFor('biex', 262144)).toMatchObject({
      width: -10,
      positive: 4.41854,
      negative: 0,
      max_range: 262144,
    })
  })
  it('rejects non-finite fields', () => {
    expect(specIsValid(setField(defaultSpecFor('asinh', 1), 'cofactor', Number.NaN))).toBe(false)
    expect(specIsValid(defaultSpecFor('logicle', 1000))).toBe(true)
  })
})

import { fieldText, specError } from './transforms'

describe('transform field validation', () => {
  it('accepts defaults and rejects out-of-range fields with a reason', () => {
    for (const t of ['linear', 'log', 'logicle', 'biex', 'asinh'] as const)
      expect(specError(defaultSpecFor(t, 262144))).toBeNull()
    expect(specError(setField(defaultSpecFor('log', 262144), 'decades', -1))).toMatch(/Decades/)
    expect(specError(setField(defaultSpecFor('log', 262144), 'top', 1e9))).toMatch(/Top/)
    expect(specError(setField(defaultSpecFor('logicle', 262144), 'w', 3))).toMatch(/W/)
    expect(specError(setField(defaultSpecFor('biex', 262144), 'width', 5))).toMatch(/Width/)
    expect(specError(setField(defaultSpecFor('asinh', 1), 'cofactor', 0))).toMatch(/Cofactor/)
  })
})

describe('biexponential defaults', () => {
  it('one source of truth for the axis popover, the Transforms page and the preferences', () => {
    expect(BIEX_DEFAULTS).toEqual({ positive: 4.41854, negative: 0, width: -10 })
    const p = { range: 262144 } as Parameters<typeof defaultTransformFor>[1]
    expect(defaultTransformFor('biex', p)).toEqual(defaultSpecFor('biex', 262144))
  })
})

describe('fieldText', () => {
  it('shows up to six significant digits, rounded', () => {
    expect(fieldText(4.418539922)).toBe('4.41854')
    expect(fieldText(262144)).toBe('262144')
    expect(fieldText(1048576)).toBe('1048576')
    expect(fieldText(0.5)).toBe('0.5')
    expect(fieldText(1)).toBe('1')
  })
})
