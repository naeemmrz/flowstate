export const inTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

/** Desktop: native save dialog + write. Resolves false when not running in Tauri; true when handled (even if cancelled). */
export async function nativeSave(name: string, data: Uint8Array | string): Promise<boolean> {
  if (!inTauri()) return false
  const { save } = await import('@tauri-apps/plugin-dialog')
  const path = await save({ defaultPath: name })
  if (!path) return true
  const { writeFile } = await import('@tauri-apps/plugin-fs')
  await writeFile(path, typeof data === 'string' ? new TextEncoder().encode(data) : data)
  return true
}

/** Save bytes to the user's disk: native dialog in the desktop app, Blob + anchor in the browser. */
export function downloadBytes(
  name: string,
  data: Uint8Array | string,
  mime = 'application/octet-stream',
) {
  name = safeFullName(name)
  if (inTauri()) {
    void nativeSave(name, data)
    return
  }
  const part: BlobPart = typeof data === 'string' ? data : (data as Uint8Array<ArrayBuffer>)
  const url = URL.createObjectURL(new Blob([part], { type: mime }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** Open the native file picker and resolve with the chosen files (empty when cancelled). */
export function pickFiles(accept: string, multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.multiple = multiple
    input.style.display = 'none'
    input.addEventListener('change', () => {
      resolve(Array.from(input.files ?? []))
      input.remove()
    })
    input.addEventListener('cancel', () => {
      resolve([])
      input.remove()
    })
    document.body.appendChild(input)
    input.click()
  })
}

/** Excel opens UTF-8 CSV correctly only with a BOM. */
export const withBom = (csv: string) => `﻿${csv}`

import { safeFullName } from '../export/filename'

export { safeFileName } from '../export/filename'
