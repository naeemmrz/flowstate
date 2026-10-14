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
  it('offers FlowState Dark, FlowState Light and High contrast, defaulting to Dark', () => {
    expect(THEMES.map((t) => t.label)).toEqual([
      'FlowState Dark',
      'FlowState Light',
      'High contrast',
    ])
    expect(DEFAULT_THEME).toBe('flowstate-dark')
    expect(loadTheme()).toBe('flowstate-dark')
  })
  it('maps theme ids saved by earlier versions', () => {
    store.set('flowstate.theme', 'dark')
    expect(loadTheme()).toBe('flowstate-dark')
    store.set('flowstate.theme', 'flowstate')
    expect(loadTheme()).toBe('flowstate-dark')
    store.set('flowstate.theme', 'paper')
    expect(loadTheme()).toBe('flowstate-light')
    store.set('flowstate.theme', 'nonsense')
    expect(loadTheme()).toBe('flowstate-dark')
  })
})
