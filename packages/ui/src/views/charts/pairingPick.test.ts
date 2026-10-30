import { describe, expect, it } from 'vitest'
import { pairingPick } from './ChartSettings'

const opt = (...keys: string[]) => keys.map((k) => [k, k] as const)

describe('pairingPick', () => {
  it('prefers a Patient tag over a file GUID', () => {
    expect(pairingPick(opt('kw:GUID', 'kw:$DATE', 'tag:Condition', 'tag:Patient'))?.[0]).toBe(
      'tag:Patient',
    )
  })
  it('never picks a GUID when anything else exists', () => {
    expect(pairingPick(opt('kw:GUID', 'kw:$DATE'))?.[0]).toBe('kw:$DATE')
  })
  it('finds a donor keyword', () => {
    expect(pairingPick(opt('kw:$DATE', 'kw:Donor'))?.[0]).toBe('kw:Donor')
  })
})
