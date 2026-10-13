import { describe, expect, it } from 'vitest'
import { sniffFormat } from './sniff'

describe('sniffFormat', () => {
  it('uses the root element, not namespaces mentioned in the header', () => {
    const wsp = `<?xml version="1.0"?><!-- c --><Workspace xmlns:gating="http://www.isac-net.org/std/Gating-ML/v2.0/gating" version="20.0">`
    expect(sniffFormat(wsp)).toBe('wsp')
  })
  it('recognises Gating-ML with or without a prefix', () => {
    expect(sniffFormat('<?xml version="1.0"?><gating:Gating-ML xmlns:gating="x">')).toBe('gatingml')
    expect(sniffFormat('<Gating-ML xmlns="x">')).toBe('gatingml')
  })
  it('falls back to wsp for anything else', () => {
    expect(sniffFormat('garbage')).toBe('wsp')
  })
})
