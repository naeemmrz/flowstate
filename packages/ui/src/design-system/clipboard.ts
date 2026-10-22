import { getDefaultStore } from 'jotai'
import { toastAtom } from '../shell/atoms'

/** Save a blob through a hidden anchor (kept free of project/export imports: no cycles). */
function saveBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** Plain-language toast text for a clipboard write that fell back to a file. */
export const clipboardFallbackText = (fileName: string): string =>
  `Clipboard not available here; saved ${fileName} instead`

export interface ClipboardOptions {
  /** File saved when the clipboard refuses. */
  fileName: string
  /** Override the download (the desktop app has its own save dialog). */
  save?: (name: string, blob: Blob) => void
  /** Raise the toast (default: the app toast). */
  notify?: (text: string) => void
}

const notifyDefault = (text: string) => getDefaultStore().set(toastAtom, { id: Date.now(), text })

/**
 * Write text to the clipboard. A refusal (no permission, insecure context, no API) never reaches
 * the user as a raw DOMException: the text is saved as a file instead, with a plain toast.
 * Returns true when it reached the clipboard.
 */
export async function copyTextOrSave(text: string, o: ClipboardOptions): Promise<boolean> {
  try {
    if (!navigator.clipboard?.writeText) throw new Error('no clipboard')
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
    ;(o.save ?? saveBlob)(o.fileName, blob)
    ;(o.notify ?? notifyDefault)(clipboardFallbackText(o.fileName))
    return false
  }
}

/** As `copyTextOrSave`, for an image (PNG) blob. */
export async function copyImageOrSave(blob: Blob, o: ClipboardOptions): Promise<boolean> {
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined')
      throw new Error('no clipboard')
    await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })])
    return true
  } catch {
    ;(o.save ?? saveBlob)(o.fileName, blob)
    ;(o.notify ?? notifyDefault)(clipboardFallbackText(o.fileName))
    return false
  }
}
