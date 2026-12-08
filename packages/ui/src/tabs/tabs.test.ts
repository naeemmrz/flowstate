import { describe, expect, it } from 'vitest'
import { tabShortcut } from './protocol'
import {
  initialTabs,
  menuPlacement,
  nextAfterClose,
  TAB_GAP,
  TAB_MIN_WIDTH,
  TAB_WIDTH,
  tabLabel,
  tabSrc,
  tabWidths,
} from './TabHost'

const key = (
  code: string,
  mods: Partial<Record<'alt' | 'ctrl' | 'meta' | 'shift', boolean>> = {},
) => ({
  code,
  key: '',
  altKey: !!mods.alt,
  ctrlKey: !!mods.ctrl,
  metaKey: !!mods.meta,
  shiftKey: !!mods.shift,
})

describe('tab shortcuts', () => {
  it('Alt keys work everywhere, matched by physical key (Option+T on a Mac)', () => {
    expect(tabShortcut(key('KeyT', { alt: true }), false, true)).toEqual({ command: 'new' })
    expect(tabShortcut(key('KeyW', { alt: true }), false, false)).toEqual({ command: 'close' })
    expect(tabShortcut(key('PageDown', { alt: true }), false, false)).toEqual({ command: 'next' })
    expect(tabShortcut(key('PageUp', { alt: true }), false, false)).toEqual({ command: 'prev' })
  })
  it('browser keys only in the desktop app', () => {
    expect(tabShortcut(key('KeyT', { ctrl: true }), false, false)).toBeNull()
    expect(tabShortcut(key('KeyT', { ctrl: true }), true, false)).toEqual({ command: 'new' })
    expect(tabShortcut(key('KeyW', { ctrl: true }), true, false)).toEqual({ command: 'close' })
    expect(tabShortcut(key('Tab', { ctrl: true, shift: true }), true, true)).toEqual({
      command: 'prev',
    })
    expect(tabShortcut(key('Digit3', { meta: true }), true, true)).toEqual({
      command: 'goto',
      index: 2,
    })
    // Cmd+W on a Mac stays the window's
    expect(tabShortcut(key('KeyW', { meta: true }), true, true)).toBeNull()
    // the app's own Ctrl+S and plain keys are not tab keys
    expect(tabShortcut(key('KeyS', { ctrl: true }), true, false)).toBeNull()
    expect(tabShortcut(key('KeyT'), true, false)).toBeNull()
  })
})

describe('tab host', () => {
  it('a reload keeps this window’s tabs; the one in front asks how to start', () => {
    const s = { tabs: [{ id: 'a' }, { id: 'b', docId: 'd' }], active: 'b' }
    expect(initialTabs(s, null, true)).toEqual({
      tabs: [{ id: 'a' }, { id: 'b', docId: 'd', start: true }],
      active: 'b',
    })
  })
  it('the first window after a restart brings back each tab’s project; the front one asks', () => {
    const saved = {
      tabs: [{ id: 'old1', docId: 'd1' }, { id: 'old2' }, { id: 'old3', docId: 'd3' }],
      active: 'old3',
    }
    const { tabs, active } = initialTabs(null, saved, true)
    expect(tabs.map((t) => t.doc ?? (t.fresh ? 'fresh' : '?'))).toEqual(['d1', 'fresh', 'd3'])
    expect(tabs.find((t) => t.id === active)?.doc).toBe('d3')
    expect(tabs.filter((t) => t.start).map((t) => t.doc)).toEqual(['d3'])
  })
  it('a second window starts with one tab and the usual last-session behaviour', () => {
    const saved = { tabs: [{ id: 'x', docId: 'd1' }], active: 'x' }
    const { tabs } = initialTabs(null, saved, false)
    expect(tabs).toHaveLength(1)
    expect(tabs[0]?.doc).toBeUndefined()
    expect(tabs[0]?.fresh).toBeUndefined()
  })
  it('names, pages and where focus goes on close', () => {
    expect(tabSrc({ id: 't1', fresh: true }, '/flowstate/')).toBe('/flowstate/?tab=t1&fresh=1')
    expect(tabSrc({ id: 't2', doc: 'd', start: true }, '/')).toBe('/?tab=t2&doc=d&start=1')
    expect(tabLabel({ id: 'a' })).toBe('Loading…')
    expect(tabLabel({ id: 'a', name: 'Untitled', samples: 0 })).toBe('New tab')
    expect(tabLabel({ id: 'a', name: 'Untitled', samples: 3 })).toBe('Untitled')
    const ts = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    expect(nextAfterClose(ts, 'b')).toBe('c')
    expect(nextAfterClose(ts, 'c')).toBe('b')
    expect(nextAfterClose([{ id: 'a' }], 'a')).toBeNull()
  })
})

describe('tab bar', () => {
  it('tabs keep their full width while they fit, then shrink, then fill the bar in whole tabs', () => {
    expect(tabWidths(1000, 3)).toEqual({ per: TAB_WIDTH, fit: 3 })
    // 6 tabs in 1000 px: 6 * (per + gap) - gap = 1000
    const six = tabWidths(1000, 6)
    expect(six.fit).toBe(6)
    expect(six.per).toBeGreaterThanOrEqual(TAB_MIN_WIDTH)
    expect(six.per).toBeLessThan(TAB_WIDTH)
    expect(6 * (six.per + TAB_GAP) - TAB_GAP).toBeCloseTo(1000, 6)
    // 15 tabs in 914 px: 7 whole tabs of at least the minimum width fill the bar exactly
    const many = tabWidths(914, 15)
    expect(many.fit).toBe(7)
    expect(many.per).toBeGreaterThanOrEqual(TAB_MIN_WIDTH)
    expect(7 * (many.per + TAB_GAP) - TAB_GAP).toBeCloseTo(914, 6)
    // a bar too narrow for even one minimum tab still shows one; an unmeasured bar fits all
    expect(tabWidths(100, 4)).toEqual({ per: 100, fit: 1 })
    expect(tabWidths(0, 4)).toEqual({ per: TAB_WIDTH, fit: 4 })
  })
  it('the menu opens under its tab, left-aligned, or right-aligned at the window edge', () => {
    const tab = { left: 100, right: 300, bottom: 36 }
    expect(menuPlacement(tab, 180, 1280)).toEqual({ left: 100, top: 36 })
    // 1100 + 180 would run past 1280 - 8: align the right edges instead
    const edge = { left: 1100, right: 1272, bottom: 36 }
    expect(menuPlacement(edge, 180, 1280)).toEqual({ left: 1092, top: 36 })
    // a tab running past the window: the menu stays inside the window, at its right edge
    expect(menuPlacement({ left: 300, right: 2000, bottom: 36 }, 180, 400)).toEqual({
      left: 212,
      top: 36,
    })
    // a menu wider than the room to the left of the tab's right edge stays at the left margin
    expect(menuPlacement({ left: 0, right: 100, bottom: 36 }, 500, 400).left).toBe(8)
  })
})
