import { useEffect, useState } from 'react'

export type ThemeId = 'system' | 'dark' | 'light' | 'midnight' | 'paper' | 'contrast'

export const THEMES: { id: ThemeId; label: string; blurb: string; swatch: string[] }[] = [
  {
    id: 'dark',
    label: 'Dark',
    blurb: 'Neutral dark with bright cyan events',
    swatch: ['#141518', '#1c1d21', '#60a5fa', '#7dd3fc'],
  },
  {
    id: 'light',
    label: 'Light',
    blurb: 'Soft off-white, easy on the eyes',
    swatch: ['#f1f1ef', '#fafaf8', '#2563eb', '#1f2937'],
  },
  {
    id: 'midnight',
    label: 'Midnight',
    blurb: 'Deep blue with teal accents and yellow events',
    swatch: ['#0d1424', '#131c31', '#5eead4', '#fde047'],
  },
  {
    id: 'paper',
    label: 'Paper',
    blurb: 'Warm sepia, low glare for long sessions',
    swatch: ['#f4ecd8', '#fbf5e6', '#b45309', '#1e3a5f'],
  },
  {
    id: 'contrast',
    label: 'High contrast',
    blurb: 'Black and white with yellow accents',
    swatch: ['#000000', '#0a0a0a', '#ffd400', '#ffffff'],
  },
]

export const DEFAULT_THEME: ThemeId = 'dark'
const KEY = 'flowstate.theme'

export function loadTheme(): ThemeId {
  try {
    const v = localStorage.getItem(KEY)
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
