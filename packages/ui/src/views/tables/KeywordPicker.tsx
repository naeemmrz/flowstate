import { Plus, Search } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { RankedKeywords } from './compute'

/** "+ keyword / tag" button with a searchable list: tags, then common keywords, then the rest. */
export function KeywordPicker({
  keywords,
  tags,
  onPick,
}: {
  keywords: RankedKeywords
  tags: string[]
  onPick: (kind: 'kw' | 'tag' | 'qc', key: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', down)
    return () => window.removeEventListener('pointerdown', down)
  }, [open])
  const sections = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const match = (k: string) => k.toLowerCase().includes(needle)
    return [
      {
        title: 'QC',
        kind: 'qc' as const,
        keys: ['QC flag'].filter((k) => match(`${k} qc pass review`)),
      },
      { title: 'Tags', kind: 'tag' as const, keys: tags.filter(match) },
      { title: 'Common keywords', kind: 'kw' as const, keys: keywords.common.filter(match) },
      { title: 'All keywords', kind: 'kw' as const, keys: keywords.other.filter(match) },
    ].filter((s) => s.keys.length > 0)
  }, [tags, keywords, q])
  const pick = (kind: 'kw' | 'tag' | 'qc', key: string) => {
    onPick(kind, key)
    setOpen(false)
    setQ('')
  }
  return (
    <div className="fsx-kwpick" ref={root}>
      <button
        type="button"
        className="fsx-btn"
        aria-label="Add keyword column"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Plus size={14} /> Keyword / tag
      </button>
      {open && (
        <div
          className="fsx-kwpick-pop"
          role="dialog"
          aria-label="Keyword and tag columns"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation()
              setOpen(false)
            }
          }}
        >
          <label className="fsx-kwpick-search">
            <Search size={13} aria-hidden="true" />
            <input
              // biome-ignore lint/a11y/noAutofocus: the search field is the point of opening the list
              autoFocus
              className="fsx-input"
              placeholder="Search keywords"
              aria-label="Search keywords"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                const first = sections[0]
                if (e.key === 'Enter' && first?.keys[0]) pick(first.kind, first.keys[0])
              }}
            />
          </label>
          <div className="fsx-kwpick-list" role="listbox" aria-label="Keywords">
            {sections.length === 0 && <p className="fsx-faint">No matching keyword.</p>}
            {sections.map((s) => (
              // biome-ignore lint/a11y/useSemanticElements: option groups of a listbox, not a form fieldset
              <div key={s.title} role="group" aria-label={s.title}>
                <div className="fsx-kwpick-h">{s.title}</div>
                {s.keys.map((k) => (
                  <div
                    key={`${s.kind}:${k}`}
                    role="option"
                    aria-selected={false}
                    tabIndex={0}
                    className="fsx-kwpick-opt"
                    onClick={() => pick(s.kind, k)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        pick(s.kind, k)
                      }
                    }}
                  >
                    {s.kind === 'tag' ? `# ${k}` : k}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
