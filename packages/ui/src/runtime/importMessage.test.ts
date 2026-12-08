import { describe, expect, it } from 'vitest'
import { headerProblem, importMessage } from './runtime'

describe('import error texts', () => {
  it('a damaged header is said in plain words, the reader’s text kept as the detail', () => {
    const m = importMessage('fake.fcs', 'invalid offset field text_begin: "s is a t"')
    expect(m).toMatch(
      /^Not a readable FCS file \(its header is damaged\)\. Details: invalid offset/,
    )
    expect(headerProblem('not an FCS file: version field "PK\\u0003"')).toMatch(/^Not an FCS file/)
    expect(headerProblem('required keyword $TOT missing')).toMatch(/header is damaged/)
  })
  it('other messages pass through', () => {
    expect(headerProblem('0 events')).toBeNull()
    expect(importMessage('a.fcs', 'something else')).toBe('Something else')
  })
})
