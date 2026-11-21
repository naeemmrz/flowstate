import { describe, expect, it } from 'vitest'
import { layoutSampleName, sharedNamePrefix, trimSampleName } from './sampleName'

describe('sharedNamePrefix', () => {
  it('cuts the shared start back to a separator', () => {
    expect(
      sharedNamePrefix([
        '20251218_ExperimentX-Project-SpinZ_CART-GFP-D12',
        '20251218_ExperimentX-Project-SpinZ_CART-NT-D7',
        '20251218_ExperimentX-Project-SpinZ_Untransduced',
      ]),
    ).toBe('20251218_ExperimentX-Project-SpinZ_')
    expect(sharedNamePrefix(['Exp_A-D12', 'Exp_A-D7'])).toBe('Exp_A-')
  })
  it('is empty with no separator in the shared part, one name, or nothing shared', () => {
    expect(sharedNamePrefix(['Sample10', 'Sample11'])).toBe('')
    expect(sharedNamePrefix(['run_1'])).toBe('')
    expect(sharedNamePrefix(['a_1', 'b_1'])).toBe('')
    expect(sharedNamePrefix([])).toBe('')
  })
})

describe('trimSampleName', () => {
  it('removes typed text anywhere, then the prefix', () => {
    expect(trimSampleName('2025_ExpX_CART-D12', { remove: '2025_', prefix: '' })).toBe(
      'ExpX_CART-D12',
    )
    expect(trimSampleName('a_X_b_X', { remove: 'X_', prefix: '' })).toBe('a_b_X')
    expect(trimSampleName('Exp_A-D12', { remove: '', prefix: 'Exp_A-' })).toBe('D12')
  })
  it('keeps the full name rather than leave nothing', () => {
    expect(trimSampleName('Exp_', { remove: '', prefix: 'Exp_' })).toBe('Exp_')
    expect(trimSampleName('abc', { remove: 'abc', prefix: '' })).toBe('abc')
  })
})

describe('layoutSampleName', () => {
  const sample = (id: string, name: string) => ({ id, name, groupId: 'g' })
  const doc = {
    groups: { g: { id: 'g', name: 'All' } },
    groupOrder: ['g'],
    sampleOrder: ['s1', 's2', 's3'],
    samples: {
      s1: sample('s1', '20251218_ExpX-SpinZ_CART-GFP-D12'),
      s2: sample('s2', '20251218_ExpX-SpinZ_CART-NT-D12'),
      s3: sample('s3', '20251218_ExpX-SpinZ_Mock'),
    },
  } as unknown as Parameters<typeof layoutSampleName>[0]
  const layout = (style: Record<string, unknown>) =>
    ({ groupId: 'g', scope: undefined, style }) as unknown as Parameters<typeof layoutSampleName>[1]

  it('is the full name unless the layout asks otherwise', () => {
    expect(layoutSampleName(doc, layout({}), 's1')).toBe('20251218_ExpX-SpinZ_CART-GFP-D12')
  })
  it('drops the prefix the layout’s samples share', () => {
    expect(layoutSampleName(doc, layout({ trimSamplePrefix: true }), 's1')).toBe('CART-GFP-D12')
    expect(layoutSampleName(doc, layout({ trimSamplePrefix: true }), 's3')).toBe('Mock')
  })
  it('removes typed text, and the shared prefix of what is left', () => {
    expect(layoutSampleName(doc, layout({ sampleNameRemove: '20251218_' }), 's2')).toBe(
      'ExpX-SpinZ_CART-NT-D12',
    )
    expect(
      layoutSampleName(doc, layout({ sampleNameRemove: '-D12', trimSamplePrefix: true }), 's1'),
    ).toBe('CART-GFP')
  })
})
