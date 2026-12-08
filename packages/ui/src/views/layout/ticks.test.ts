import { describe, expect, it } from 'vitest'
import { clickTick, tickedInScope } from './atoms'

const scope = ['a', 'b', 'c', 'd', 'e']

describe('Layout sidebar sample ticks', () => {
  it('belong to the layout they were made in, in the order they were ticked, within its samples', () => {
    const t = { layout: 'L1', ids: ['d', 'x', 'b'] }
    expect(tickedInScope(t, 'L1', scope)).toEqual(['d', 'b'])
    expect(tickedInScope(t, 'L2', scope)).toEqual([])
    expect(tickedInScope(t, null, scope)).toEqual([])
  })
  it('a plain click flips only the clicked sample, every time', () => {
    let on: string[] = []
    on = clickTick(on, scope, 'c', null, false)
    expect(on).toEqual(['c'])
    on = clickTick(on, scope, 'a', 'c', false)
    expect(on).toEqual(['c', 'a'])
    on = clickTick(on, scope, 'c', 'a', false)
    expect(on).toEqual(['a'])
    on = clickTick(on, scope, 'c', 'c', false)
    expect(on).toEqual(['a', 'c'])
  })
  it('Shift+click sets the run from the anchor to the anchor’s state, nothing outside it', () => {
    expect(clickTick(['b'], scope, 'd', 'b', true)).toEqual(['b', 'c', 'd'])
    expect(clickTick(['b'], scope, 'a', 'b', true)).toEqual(['b', 'a'])
    // untick b, then Shift+click d: the run from the (now unticked) anchor is cleared
    const all = ['a', 'b', 'c', 'd', 'e']
    const off = clickTick(all, scope, 'b', 'a', false)
    expect(off).toEqual(['a', 'c', 'd', 'e'])
    expect(clickTick(off, scope, 'd', 'b', true)).toEqual(['a', 'e'])
  })
  it('Shift+click without a usable anchor is a plain click', () => {
    expect(clickTick([], scope, 'c', null, true)).toEqual(['c'])
    expect(clickTick(['c'], scope, 'c', 'c', true)).toEqual([])
    expect(clickTick(['a'], scope, 'zz', 'a', true)).toEqual(['a'])
  })
})
