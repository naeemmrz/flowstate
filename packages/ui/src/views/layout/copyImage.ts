import type { LayoutSheet } from '@flowstate/state'
import { getDefaultStore } from 'jotai'
import { exportPng, type RenderEnv } from '../../export'
import { toastAtom } from '../../shell/atoms'
import { copyItems } from './actions'

/** Resolution of the picture put on the clipboard (a slide shows it far smaller than a print). */
const CLIPBOARD_DPI = 220

const say = (text: string) => getDefaultStore().set(toastAtom, { id: Date.now(), text })

/**
 * Copy layout items for pasting back into the layout, and also put them on the system clipboard
 * as a picture (PNG), so they paste into PowerPoint, Word or an e-mail. The picture is drawn for
 * the sample on show and cropped to the selected items. Returns how many items were copied.
 */
export function copyItemsWithImage(
  layout: LayoutSheet,
  ids: string[],
  env: RenderEnv | null,
  sampleId: string | null,
): number {
  const n = copyItems(layout, ids)
  if (n === 0 || !env || !sampleId) return n
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
  if (!clipboard?.write || typeof ClipboardItem === 'undefined') {
    say(
      `Copied ${n} item${n === 1 ? '' : 's'} (this browser cannot put a picture on the clipboard)`,
    )
    return n
  }
  const sheet: LayoutSheet = { ...layout, items: layout.items.filter((i) => ids.includes(i.id)) }
  // the picture is handed over as a promise: the write keeps the permission of the key press
  const png = exportPng(env, sheet, sampleId, CLIPBOARD_DPI, 'content')
  clipboard
    .write([new ClipboardItem({ 'image/png': png })])
    .then(() =>
      say(
        `Copied ${n} item${n === 1 ? '' : 's'}: paste in FlowState, or as a picture in PowerPoint or Word`,
      ),
    )
    .catch(() =>
      say(
        `Copied ${n} item${n === 1 ? '' : 's'} for pasting in FlowState (the picture could not be copied)`,
      ),
    )
  return n
}
