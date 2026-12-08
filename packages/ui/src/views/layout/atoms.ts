import { atom } from 'jotai'

export const activeLayoutAtom = atom<string | null>(null)
export const layoutSelectionAtom = atom<string[]>([])
/** The page of the active layout being edited (null: the first page). */
export const activePageAtom = atom<string | null>(null)
/** The sample a layout is currently drawn for (iteration). */
export const iterSampleAtom = atom<string | null>(null)
export const zoomAtom = atom(1)
/** Whether the "Gating strategy" options are open. */
export const strategyOpenAtom = atom(false)
export interface ExportState {
  busy: boolean
  label: string
  done: number
  total: number
  error: string | null
  /** Pages drawn with a note because the sample's group lacks a population (one line each). */
  problems?: string[]
  /** What the problem pages have in common ("5 pages: samples without the plotted parameters"). */
  problemsHeading?: string
}
export const exportStateAtom = atom<ExportState>({
  busy: false,
  label: '',
  done: 0,
  total: 0,
  error: null,
})

export const stored = <T>(key: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(key)
    return v === null ? fallback : (JSON.parse(v) as T)
  } catch {
    return fallback
  }
}
export const store = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // storage unavailable: the preference lasts for this session only
  }
}
export const PNG_DPI_KEY = 'fs.layout.pngDpi'
/** The layout last edited, and per layout the page and sample shown (back after a reload). */
export const LAYOUT_VIEW_KEY = 'fs.layout.view'
export interface SavedLayoutView {
  layout?: string
  at?: Record<string, { page: string | null; sample: string | null }>
}
export const PDF_AUTHOR_KEY = 'fs.layout.pdfAuthor'
/** Resolution of PNG exports (pixels per inch, written into the file). */
export const pngDpiAtom = atom<number>(stored(PNG_DPI_KEY, 300))
/** Author written into exported PDFs. */
export const pdfAuthorAtom = atom<string>(stored(PDF_AUTHOR_KEY, ''))
export const PNG_AREA_KEY = 'fs.layout.pngArea'
/** What a PNG covers: the content plus a margin (default) or the whole page. */
export const pngAreaAtom = atom<'content' | 'page'>(
  stored<string>(PNG_AREA_KEY, 'content') === 'page' ? 'page' : 'content',
)

/**
 * Samples ticked in the Layout sidebar, for one layout: a population then adds one plot per ticked
 * sample. Ticks belong to the layout they were made in, so another layout starts with none.
 */
export interface TickedSamples {
  layout: string | null
  ids: string[]
}
export const acrossSamplesAtom = atom<TickedSamples>({ layout: null, ids: [] })

/** The ticked samples that apply to a layout, in the order its sample list shows them. */
export function tickedInScope(
  ticked: TickedSamples,
  layoutId: string | null | undefined,
  scopeIds: readonly string[],
): string[] {
  if (!layoutId || ticked.layout !== layoutId) return []
  // in the order they were ticked: plots of the ticked samples come out in that order
  const scope = new Set(scopeIds)
  return ticked.ids.filter((id) => scope.has(id))
}

/**
 * The ticks after a click on one sample: a plain click flips it; Shift+click from an anchor sets
 * the whole run between them to the state the anchor has, as file managers do. The ticks keep the
 * order they were made in.
 */
export function clickTick(
  chosen: readonly string[],
  scopeIds: readonly string[],
  id: string,
  anchor: string | null,
  shift: boolean,
): string[] {
  const i = scopeIds.indexOf(id)
  if (i < 0) return [...chosen]
  const a = anchor ? scopeIds.indexOf(anchor) : -1
  // kept in the order they were ticked (a Shift run in list order after the earlier ticks)
  const on = new Set(chosen)
  if (shift && a >= 0 && a !== i) {
    const run = scopeIds.slice(Math.min(a, i), Math.max(a, i) + 1)
    const tickRun = on.has(scopeIds[a] as string)
    for (const x of run) tickRun ? on.add(x) : on.delete(x)
  } else if (on.has(id)) on.delete(id)
  else on.add(id)
  const scope = new Set(scopeIds)
  return [...on].filter((x) => scope.has(x))
}

/** The drawing tool picked in the Layout sidebar: drag on the page to draw a line or an arrow. */
export const layoutToolAtom = atom<'select' | 'arrow' | 'line'>('select')
