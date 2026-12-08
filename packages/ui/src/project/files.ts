import { BUNDLE_EXT } from '@flowstate/state'
import { askConfirm } from '../design-system/confirm'
import { inTauri, pickFiles } from './download'
import { baseName, type ProjectFile } from './fileState'

// File System Access API (Chromium); not in the TypeScript DOM lib yet.
type Perm = 'granted' | 'denied' | 'prompt'
interface PickerType {
  description: string
  accept: Record<string, string[]>
}
interface FsaHandle extends FileSystemFileHandle {
  queryPermission?: (o: { mode: 'read' | 'readwrite' }) => Promise<Perm>
  requestPermission?: (o: { mode: 'read' | 'readwrite' }) => Promise<Perm>
}
interface FsaWindow {
  showSaveFilePicker?: (o: { suggestedName?: string; types?: PickerType[] }) => Promise<FsaHandle>
  showOpenFilePicker?: (o: { types?: PickerType[]; multiple?: boolean }) => Promise<FsaHandle[]>
}
const fsa = () => (typeof window === 'undefined' ? {} : (window as unknown as FsaWindow))

const TYPES: PickerType[] = [
  { description: 'FlowState project', accept: { 'application/x-flowstate': [BUNDLE_EXT] } },
]
const FILTERS = [{ name: 'FlowState project', extensions: [BUNDLE_EXT.slice(1)] }]

/** Can the browser write back to a chosen file (Chromium's File System Access API)? */
export const hasFsAccess = () => !inTauri() && typeof fsa().showSaveFilePicker === 'function'

const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError'

const withExt = (path: string) =>
  path.toLowerCase().endsWith(BUNDLE_EXT) ? path : `${path}${BUNDLE_EXT}`

/**
 * Ask where to save. Null when cancelled; undefined when this platform can only download.
 * Throws when the browser refuses the picker (e.g. no recent user gesture).
 */
export async function chooseSaveTarget(
  suggested: string,
  current?: ProjectFile | null,
): Promise<ProjectFile | null | undefined> {
  if (inTauri()) {
    const { save } = await import('@tauri-apps/plugin-dialog')
    const path = await save({ defaultPath: current?.path ?? suggested, filters: FILTERS })
    return path ? { name: baseName(withExt(path)), path: withExt(path) } : null
  }
  const pick = fsa().showSaveFilePicker
  if (!pick) return undefined
  try {
    const handle = await pick({ suggestedName: suggested, types: TYPES })
    return { name: handle.name, handle }
  } catch (e) {
    if (isAbort(e)) return null
    throw e
  }
}

/** A project to open: where it lives plus, when already in hand, its bytes. */
export interface OpenSource {
  file: ProjectFile
  data?: Blob
}

/** Ask which project to open (native dialog, File System Access picker, or a file input). */
export async function chooseOpenSource(): Promise<OpenSource | null> {
  if (inTauri()) {
    const { open } = await import('@tauri-apps/plugin-dialog')
    const path = await open({ multiple: false, directory: false, filters: FILTERS })
    return typeof path === 'string' ? { file: { name: baseName(path), path } } : null
  }
  const pick = fsa().showOpenFilePicker
  if (pick) {
    const t = performance.now()
    try {
      const [handle] = await pick({ types: TYPES, multiple: false })
      return handle ? { file: { name: handle.name, handle } } : null
    } catch (e) {
      // a real cancel takes a person some time; a picker that "closes" at once never showed
      if (isAbort(e) && performance.now() - t > PICKER_SHOWN_MS) return null
      // Picker unavailable or refused here: fall through to the plain input.
    }
  }
  // The plain input opens only right after a click or key press; when that moment has passed (a
  // question was answered, the picker above used it up), one more click is asked for.
  if (!hasActivation() && !(await askConfirm(CHOOSE_FILE))) return null
  const [f] = await pickFiles(BUNDLE_EXT, false)
  return f ? { file: { name: f.name }, data: f } : null
}

/** Shorter than this, an "aborted" picker was never on screen (ms). */
export const PICKER_SHOWN_MS = 400

const CHOOSE_FILE = {
  title: 'Open project',
  message: 'Choose the FlowState project (.flowstate) to open.',
  confirmLabel: 'Choose file…',
}

/** Does the page still count as acting on the user's click or key press (file inputs need it)? */
function hasActivation(): boolean {
  const ua = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation
  return ua ? ua.isActive : true
}

async function permitted(h: FsaHandle, mode: 'read' | 'readwrite'): Promise<boolean> {
  if (!h.queryPermission) return true
  if ((await h.queryPermission({ mode })) === 'granted') return true
  return (await h.requestPermission?.({ mode })) === 'granted'
}

/** Make sure a kept handle may still be written (asks once per session in Chromium). */
export async function canWrite(f: ProjectFile): Promise<boolean> {
  return f.handle ? permitted(f.handle as FsaHandle, 'readwrite') : !!f.path
}

export async function readSource(src: OpenSource): Promise<Uint8Array> {
  if (src.data) return new Uint8Array(await src.data.arrayBuffer())
  const { file } = src
  if (file.path) {
    const { readFile } = await import('@tauri-apps/plugin-fs')
    return readFile(file.path)
  }
  if (file.handle) {
    if (!(await permitted(file.handle as FsaHandle, 'read')))
      throw new Error('permission to read the file was not granted')
    return new Uint8Array(await (await file.handle.getFile()).arrayBuffer())
  }
  throw new Error('the file cannot be reopened from here')
}

export async function writeTarget(f: ProjectFile, bytes: Uint8Array): Promise<void> {
  if (f.path) {
    const { writeFile } = await import('@tauri-apps/plugin-fs')
    await writeFile(f.path, bytes)
  } else if (f.handle) {
    const w = await f.handle.createWritable()
    await w.write(bytes as Uint8Array<ArrayBuffer>)
    await w.close()
  } else throw new Error('no location to write to')
}

/** Does a remembered file still exist? Unknown (handles before permission) counts as present. */
export async function fileExists(f: ProjectFile): Promise<boolean> {
  try {
    if (f.path) {
      const { exists } = await import('@tauri-apps/plugin-fs')
      return await exists(f.path)
    }
    if (f.handle) {
      const h = f.handle as FsaHandle
      if (h.queryPermission && (await h.queryPermission({ mode: 'read' })) !== 'granted')
        return true
      await h.getFile()
    }
    return true
  } catch {
    return false
  }
}
