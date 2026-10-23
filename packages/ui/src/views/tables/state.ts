import { atom } from 'jotai'

export const selectedTableAtom = atom<string | null>(null)

export type TemplateMode = 'replace' | 'append'
const MODE_KEY = 'flowstate.tableTemplateMode'
const readMode = (): TemplateMode => {
  try {
    return globalThis.localStorage?.getItem(MODE_KEY) === 'append' ? 'append' : 'replace'
  } catch {
    return 'replace'
  }
}
const modeBase = atom<TemplateMode>(readMode())
/** How the last template was applied (kept across sessions): Replace or Append. */
export const templateModeAtom = atom(
  (get) => get(modeBase),
  (_get, set, mode: TemplateMode) => {
    set(modeBase, mode)
    try {
      globalThis.localStorage?.setItem(MODE_KEY, mode)
    } catch {
      // storage blocked: the choice lasts for this session
    }
  },
)

/** The Tables view shows the grid or the statistics charts of the selected table. */
export const tablesModeAtom = atom<'table' | 'charts'>('table')
/** Chart shown in the Charts tab (falls back to the table's first chart). */
export const selectedChartAtom = atom<string | null>(null)
