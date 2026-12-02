import { describe, expect, it } from 'vitest'
import { guideProgress } from './GettingStarted'

describe('guideProgress', () => {
  it('ticks Export once an export finished', () => {
    expect(guideProgress(3, true, true)).toEqual([true, true, true, false])
    expect(guideProgress(3, true, true, true)).toEqual([true, true, true, true])
  })
})
