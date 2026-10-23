import { useEffect, useState } from 'react'

export type ThemeId = 'system' | 'flowstate-dark' | 'flowstate-light' | 'contrast'

/** Theme presets: Graphite (neutral dark) and Slate (cool neutral light), plus high contrast. */
export const THEMES: { id: ThemeId; label: string; blurb: string; swatch: string[] }[] = [
  {
    id: 'flowstate-dark',
    label: 'Graphite',
    blurb: 'Neutral dark with a cool accent',
    swatch: ['#15181c', '#1c2026', '#4cc3dc', '#e8eaed'],
  },
  {
    id: 'flowstate-light',
    label: 'Slate',
    blurb: 'Cool neutral light',
    swatch: ['#f4f5f7', '#ffffff', '#0f6f8f', '#1a1d21'],
  },
  {
    id: 'contrast',
    label: 'High contrast',
    blurb: 'Black and white with yellow accents',
    swatch: ['#000000', '#0a0a0a', '#ffd400', '#ffffff'],
  },
]

export const DEFAULT_THEME: ThemeId = 'flowstate-dark'
const KEY = 'flowstate.theme'
/** Theme ids from earlier versions mapped to their closest current preset. */
const LEGACY: Record<string, ThemeId> = {
  dark: 'flowstate-dark',
  light: 'flowstate-light',
  midnight: 'flowstate-dark',
  flowstate: 'flowstate-dark',
  paper: 'flowstate-light',
}

export function loadTheme(): ThemeId {
  try {
    const v = localStorage.getItem(KEY)
    if (v && LEGACY[v]) return LEGACY[v] as ThemeId
    if (v === 'system' || THEMES.some((t) => t.id === v)) return v as ThemeId
  } catch {
    /* storage unavailable */
  }
  return DEFAULT_THEME
}

export function applyTheme(theme: ThemeId): void {
  const root = document.documentElement
  if (theme === 'system') root.removeAttribute('data-theme')
  else root.setAttribute('data-theme', theme)
  try {
    localStorage.setItem(KEY, theme)
  } catch {
    /* storage unavailable */
  }
}

export interface PlotTheme {
  bg: string
  ink: string
  grid: string
  /** Colour for scatter/dot points; chosen per theme for contrast against `bg`. */
  dot: string
  accent: string
  muted: string
}

export function readPlotTheme(el: Element = document.documentElement): PlotTheme {
  const cs = getComputedStyle(el)
  const v = (n: string, f: string) => cs.getPropertyValue(n).trim() || f
  return {
    bg: v('--fs-plot-bg', '#fff'),
    ink: v('--fs-fg', '#222'),
    grid: v('--fs-plot-grid', '#ddd'),
    dot: v('--fs-plot-dot', '#222'),
    accent: v('--fs-accent', '#2563eb'),
    muted: v('--fs-fg-faint', '#999'),
  }
}

/** Current plot palette; re-reads when the theme changes. */
export function usePlotTheme(): PlotTheme {
  const [t, setT] = useState(() => readPlotTheme())
  useEffect(() => {
    const update = () => setT(readPlotTheme())
    const mo = new MutationObserver(update)
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', update)
    return () => {
      mo.disconnect()
      mq.removeEventListener('change', update)
    }
  }, [])
  return t
}
