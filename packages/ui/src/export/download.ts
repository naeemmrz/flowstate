import { nativeSave } from '../project/download'

/** Save a Blob to the user's disk: object URL plus a hidden anchor. */
export function downloadBlob(name: string, blob: Blob): void {
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    void blob.arrayBuffer().then((b) => nativeSave(name, new Uint8Array(b)))
    return
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
