// Apply the saved theme and text size before first paint (no flash of the wrong theme).
;(() => {
  try {
    const root = document.documentElement
    const legacy = {
      dark: 'flowstate-dark',
      light: 'flowstate-light',
      midnight: 'flowstate-dark',
      flowstate: 'flowstate-dark',
      paper: 'flowstate-light',
    }
    const saved = localStorage.getItem('flowstate.theme') || 'system'
    const theme = legacy[saved] || saved
    if (theme !== 'system') root.setAttribute('data-theme', theme)
    const s = JSON.parse(localStorage.getItem('flowstate.settings') || '{}').state || {}
    if (s.fontSize) root.style.setProperty('--fs-font-size', `${s.fontSize}px`)
    if (s.density && s.density !== 'default') root.setAttribute('data-density', s.density)
  } catch {}
})()
