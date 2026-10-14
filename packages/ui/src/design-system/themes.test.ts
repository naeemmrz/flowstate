import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_THEME, loadTheme, THEMES } from './themes'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
})

describe('themes', () => {
  afterEach(() => store.clear())
  it('has at most five presets and defaults to the logo theme', () => {
    expect(THEMES.length).toBeLessThanOrEqual(5)
    expect(DEFAULT_THEME).toBe('flowstate')
    expect(loadTheme()).toBe('flowstate')
  })
  it('maps theme ids saved by earlier versions', () => {
    store.set('flowstate.theme', 'dark')
    expect(loadTheme()).toBe('flowstate-dark')
    store.set('flowstate.theme', 'midnight')
    expect(loadTheme()).toBe('flowstate')
    store.set('flowstate.theme', 'nonsense')
    expect(loadTheme()).toBe('flowstate')
  })
})
