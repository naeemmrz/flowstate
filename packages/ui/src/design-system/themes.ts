import { useEffect, useState } from 'react'

export type ThemeId =
  | 'system'
  | 'flowstate'
  | 'flowstate-light'
  | 'flowstate-dark'
  | 'paper'
  | 'contrast'

/** Theme presets drawn from the FlowState logo: deep navy, teal-cyan glow, magenta/orange/green cells. */
export const THEMES: { id: ThemeId; label: string; blurb: string; swatch: string[] }[] = [
  {
    id: 'flowstate',
    label: 'FlowState',
    blurb: 'Navy and teal, as in the logo',
    swatch: ['#0e1b3d', '#14244d', '#2ee6d6', '#f2c14e'],
  },
  {
    id: 'flowstate-light',
    label: 'FlowState Light',
    blurb: 'Pale blue-grey with deep teal accents',
    swatch: ['#eaf0f5', '#f7fafc', '#0b8f94', '#0e1b3d'],
  },
  {
    id: 'flowstate-dark',
    label: 'FlowState Dark',
    blurb: 'Near-black with cyan accents for dim rooms',
    swatch: ['#070b16', '#0d1322', '#04f2df', '#ff6fb5'],
  },
  {
    id: 'paper',
    label: 'Paper',
    blurb: 'Warm print-like neutral with a teal accent',
    swatch: ['#f3efe6', '#fbf9f4', '#0e7c80', '#1d2b4f'],
  },
  {
    id: 'contrast',
    label: 'High contrast',
    blurb: 'Black and white with yellow accents',
    swatch: ['#000000', '#0a0a0a', '#ffd400', '#ffffff'],
  },
]

export const DEFAULT_THEME: ThemeId = 'flowstate'
const KEY = 'flowstate.theme'
/** Theme ids from earlier versions mapped to their closest current preset. */
const LEGACY: Record<string, ThemeId> = {
  dark: 'flowstate-dark',
  light: 'flowstate-light',
  midnight: 'flowstate',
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
