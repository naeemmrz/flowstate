import { useAtom } from 'jotai'
import { THEMES } from '../design-system/themes'
import { themeAtom } from './atoms'
import { Logo } from './Logo'

export function SettingsView() {
  const [theme, setTheme] = useAtom(themeAtom)
  const cards = [
    ...THEMES,
    {
      id: 'system' as const,
      label: 'Match system',
      blurb: 'Follow the operating system (light or dark)',
      swatch: ['#f1f1ef', '#fafaf8', '#141518', '#1c1d21'],
    },
  ]
  return (
    <div className="fs-settings">
      <div className="fs-brand">
        <Logo size={44} wordmark />
      </div>
      <h2>Settings</h2>
      <h3>Theme</h3>
      <fieldset className="fs-theme-grid" aria-label="Theme">
        {cards.map((t) => (
          <button
            type="button"
            key={t.id}
            className="fs-theme-card"
            aria-pressed={theme === t.id}
            data-tip={t.blurb}
            onClick={() => setTheme(t.id)}
          >
            <span className="fs-theme-swatch" aria-hidden="true">
              {t.swatch.map((c) => (
                <i key={c} style={{ background: c }} />
              ))}
            </span>
            <strong>{t.label}</strong>
            <small>{t.blurb}</small>
          </button>
        ))}
      </fieldset>
    </div>
  )
}
