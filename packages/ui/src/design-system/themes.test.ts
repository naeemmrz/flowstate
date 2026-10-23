// @ts-expect-error node types are not part of the ui package
import { readFileSync } from 'node:fs'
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
  it('offers Graphite, Slate and High contrast, defaulting to the system scheme', () => {
    expect(THEMES.map((t) => t.label)).toEqual(['Graphite', 'Slate', 'High contrast'])
    expect(THEMES.map((t) => t.id)).toEqual(['flowstate-dark', 'flowstate-light', 'contrast'])
    expect(DEFAULT_THEME).toBe('system')
    expect(loadTheme()).toBe('system')
  })
  it('maps theme ids saved by earlier versions', () => {
    store.set('flowstate.theme', 'dark')
    expect(loadTheme()).toBe('flowstate-dark')
    store.set('flowstate.theme', 'flowstate')
    expect(loadTheme()).toBe('flowstate-dark')
    store.set('flowstate.theme', 'paper')
    expect(loadTheme()).toBe('flowstate-light')
    store.set('flowstate.theme', 'nonsense')
    expect(loadTheme()).toBe('system')
    store.set('flowstate.theme', 'flowstate-light')
    expect(loadTheme()).toBe('flowstate-light')
  })
})

const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8')
function tokens(theme: string): Record<string, string> {
  const m = css.match(new RegExp(`:root\\[data-theme="${theme}"\\] \\{([^}]*)\\}`))
  const out: Record<string, string> = {}
  for (const d of (m?.[1] ?? '').matchAll(/(--fs-[\w-]+):\s*([^;]+);/g))
    out[d[1] as string] = (d[2] as string).trim()
  return out
}
function lum(hex: string): number {
  const c = [1, 3, 5].map((i) => {
    const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * (c[0] as number) + 0.7152 * (c[1] as number) + 0.0722 * (c[2] as number)
}
function ratio(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number]
  return (x + 0.05) / (y + 0.05)
}

describe.each(['flowstate-dark', 'flowstate-light'])('%s contrast (WCAG AA)', (theme) => {
  const t = tokens(theme)
  const r = (a: string, b: string) => ratio(t[`--fs-${a}`] as string, t[`--fs-${b}`] as string)
  it('body text is at least 7:1 on every surface and the selection', () => {
    for (const bg of ['bg', 'bg-elev', 'bg-sunken', 'selection'])
      expect(r('fg', bg)).toBeGreaterThanOrEqual(7)
  })
  it('muted, faint and accent text meet their minimums', () => {
    expect(r('fg-muted', 'bg')).toBeGreaterThanOrEqual(4.5)
    expect(r('fg-faint', 'bg')).toBeGreaterThanOrEqual(4.5)
    expect(r('accent-fg', 'accent')).toBeGreaterThanOrEqual(4.5)
    expect(r('accent', 'bg')).toBeGreaterThanOrEqual(3)
  })
})
