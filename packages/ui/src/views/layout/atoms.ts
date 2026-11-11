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
}
export const exportStateAtom = atom<ExportState>({
  busy: false,
  label: '',
  done: 0,
  total: 0,
  error: null,
})

const stored = <T>(key: string, fallback: T): T => {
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

/** Samples ticked in the Layout sidebar: a population then adds one plot per ticked sample. */
export const acrossSamplesAtom = atom<string[]>([])

/** The drawing tool picked in the Layout sidebar: drag on the page to draw a line or an arrow. */
export const layoutToolAtom = atom<'select' | 'arrow' | 'line'>('select')
