import { useEffect, useRef, useState } from 'react'

const SELECTOR =
  '[data-tip],button,[role="button"],[role="tab"],[role="menuitem"],a[href],summary,input,select,textarea,[role="separator"]'

function describe(el: HTMLElement): string | null {
  const tip = el.getAttribute('data-tip')
  if (tip) return tip
  // Move native titles into data-tip so the browser's own tooltip does not double up.
  const title = el.getAttribute('title')
  if (title) {
    el.setAttribute('data-tip', title)
    el.removeAttribute('title')
    if (!el.getAttribute('aria-label') && !el.textContent?.trim())
      el.setAttribute('aria-label', title)
    return title
  }
  const aria = el.getAttribute('aria-label')
  if (aria && aria.trim() !== (el.textContent ?? '').trim()) return aria
  return null
}

/**
 * The app's one tooltip (so two never show at once): the description of the hovered or
 * keyboard-focused control.
 */
export function TooltipLayer() {
  const [tip, setTip] = useState<{
    text: string
    key: string | null
    x: number
    y: number
  } | null>(null)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => {
    const hide = () => {
      window.clearTimeout(timer.current)
      setTip(null)
    }
    const show = (target: EventTarget | null, delay: number) => {
      window.clearTimeout(timer.current)
      const el = (target as HTMLElement | null)?.closest?.<HTMLElement>(SELECTOR)
      if (!el || el.dataset.noTip !== undefined) return setTip(null)
      const text = describe(el)
      if (!text) return setTip(null)
      timer.current = window.setTimeout(() => {
        if (!el.isConnected) return
        const r = el.getBoundingClientRect()
        const key = el.getAttribute('data-tip-key')
        // Rail buttons: to the right of the button.
        if (el.getAttribute('data-tip-side') === 'right')
          return setTip({ text, key, x: r.right + 8, y: r.top + r.height / 2 - 12 })
        // Menu items: beside the menu, never over the next item (Rename's tip hid Duplicate).
        const menu = el.closest<HTMLElement>('[role="menu"]')
        if (menu) {
          const m = menu.getBoundingClientRect()
          const x = m.right + 288 <= window.innerWidth ? m.right + 8 : Math.max(8, m.left - 288)
          return setTip({ text, key, x, y: r.top })
        }
        const x = Math.min(window.innerWidth - 290, Math.max(8, r.left + r.width / 2 - 100))
        // the tip is about 36 characters wide per line, 16 px per line
        const h = Math.ceil(text.length / 36) * 16 + 16
        const below = r.bottom + h + 12 < window.innerHeight
        setTip({ text, key, x, y: below ? r.bottom + 6 : Math.max(4, r.top - h - 6) })
      }, delay)
    }
    const over = (e: Event) => show(e.target, 450)
    const focus = (e: Event) => {
      if ((e.target as HTMLElement).matches?.(':focus-visible')) show(e.target, 150)
    }
    document.addEventListener('pointerover', over)
    document.addEventListener('focusin', focus)
    document.addEventListener('pointerdown', hide, true)
    document.addEventListener('keydown', hide, true)
    document.addEventListener('focusout', hide)
    document.addEventListener('scroll', hide, true)
    return () => {
      document.removeEventListener('pointerover', over)
      document.removeEventListener('focusin', focus)
      document.removeEventListener('pointerdown', hide, true)
      document.removeEventListener('keydown', hide, true)
      document.removeEventListener('focusout', hide)
      document.removeEventListener('scroll', hide, true)
      window.clearTimeout(timer.current)
    }
  }, [])

  if (!tip) return null
  return (
    <div className="fs-tip" role="tooltip" style={{ left: tip.x, top: tip.y }}>
      {tip.text}
      {tip.key && <kbd className="fs-kbd fs-tip-key">{tip.key}</kbd>}
    </div>
  )
}
