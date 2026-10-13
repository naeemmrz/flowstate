/** Save bytes to the user's disk. Browser: Blob + anchor. (Tauri will swap this for a native save dialog.) */
export function downloadBytes(
  name: string,
  data: Uint8Array | string,
  mime = 'application/octet-stream',
) {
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

export const safeFileName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'export'
