import { Plus } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { keywordPickerSections } from './samples'

/** "+ keyword column": a searchable list, common keywords first and `$PnX` ones last. */
export function KeywordColumnPicker(props: { names: string[]; onPick: (name: string) => void }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const sections = useMemo(() => keywordPickerSections(props.names, query), [props.names, query])

  useEffect(() => {
    if (!open) return
    const down = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', down, true)
    return () => document.removeEventListener('pointerdown', down, true)
  }, [open])

  const pick = (name: string) => {
    props.onPick(name)
    setOpen(false)
    setQuery('')
  }

  return (
    <div className="fsx-ws-picker" ref={ref}>
      <button
        type="button"
        className="fsx-btn"
        aria-label="Add keyword column"
        title="Show a value from the FCS file header as a column"
        aria-expanded={open}
        disabled={props.names.length === 0}
        onClick={() => setOpen((o) => !o)}
      >
        <Plus size={14} /> Keyword column
      </button>
      {open && (
        <div
          className="fsx-ws-picker-pop"
          role="dialog"
          aria-label="Keyword columns"
          onKeyDown={(e) => {
            if (e.key === 'Escape') setOpen(false)
          }}
        >
          <input
            className="fsx-input"
            type="search"
            // biome-ignore lint/a11y/noAutofocus: popover opened by the user
            autoFocus
            aria-label="Search keywords to add"
            placeholder="Search keywords"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              const first = sections[0]?.names[0]
              if (e.key === 'Enter' && first) pick(first)
            }}
          />
          <div className="fsx-ws-picker-list">
            {sections.map((s) => (
              <section key={s.label} aria-label={s.label}>
                <h4>{s.label}</h4>
                {s.names.map((n) => (
                  <button key={n} type="button" onClick={() => pick(n)}>
                    {n}
                  </button>
                ))}
              </section>
            ))}
            {sections.length === 0 && <p className="fsx-faint">No keywords match.</p>}
          </div>
        </div>
      )}
    </div>
  )
}
