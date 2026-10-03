import { describe, expect, it } from 'vitest'
import { FcsSummary } from './index'

describe('FcsSummary schema', () => {
  it('accepts the shape produced by flowstate-core', () => {
    const v = FcsSummary.parse({
      version: 'FCS3.1',
      n_params: 1,
      n_events: 2,
      datatype: 'F',
      byteord: '1,2,3,4',
      cytometer: null,
      parameters: [
        { index: 1, name: 'FSC-A', stain: null, range: '262144', bits: '32', amplification: '0,0' },
      ],
      n_keywords: 9,
    })
    expect(v.parameters[0]?.name).toBe('FSC-A')
  })
})
