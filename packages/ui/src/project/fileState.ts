import { BUNDLE_EXT, DEFAULT_GROUP_ID, useWorkspace, type WorkspaceDoc } from '@flowstate/state'
import { create } from 'zustand'

/**
 * Where the open project lives: an absolute path (desktop), a File System Access handle
 * (Chromium), or only a name (opened from / downloaded to a file the app cannot write back to).
 */
export interface ProjectFile {
  name: string
  path?: string
  handle?: FileSystemFileHandle
}

export interface ProjectFileState {
  file: ProjectFile | null
  /** Document as of the last save, open or new; any other document has unsaved changes. Null = never saved. */
  savedDoc: WorkspaceDoc | null
  /** The save prompt shown when data first arrives has been offered for this project. */
  prompted: boolean
}

export const useProjectFile = create<ProjectFileState>(() => ({
  file: null,
  savedDoc: useWorkspace.getState().doc,
  prompted: false,
}))

/**
 * Name to suggest on the first save (and the name of its autosaved session): the project's own
 * name; else its named group when there is just one (a group among several, such as one condition
 * of two, would misname the project); else the first sample's name without its extension; else
 * the date.
 */
export function suggestProjectName(doc: WorkspaceDoc, today: Date = new Date()): string {
  const own = doc.name.trim()
  if (own && own !== 'Untitled') return own
  const named = doc.groupOrder
    .map((g) => doc.groups[g])
    .filter((g) => g && g.id !== DEFAULT_GROUP_ID && g.name.trim() !== '')
  if (named.length === 1 && named[0]) return named[0].name.trim()
  const names = doc.sampleOrder
    .map((id) => doc.samples[id]?.name.replace(/\.(fcs|lmd|csv)$/i, '').trim() ?? '')
    .filter(Boolean)
  // several files: the start they share ("240611_EXP07_D07"), cut at a separator, not the first file
  if (names.length > 1) {
    const a = names[0] as string
    let n = a.length
    for (const b of names) {
      let i = 0
      while (i < n && a[i] === b[i]) i++
      n = i
    }
    const shared = a
      .slice(0, n)
      .replace(/[^_\-\s.]*$/, '')
      .replace(/[_\-\s.]+$/, '')
    if (shared.length >= 4) return shared
  }
  if (names[0]) return names[0]
  return `FlowState ${today.toISOString().slice(0, 10)}`
}

/** Can the app write back to this file without asking where? */
export const hasLocation = (f: ProjectFile | null | undefined): boolean => !!(f?.path || f?.handle)

export const isDirty = (doc: WorkspaceDoc, s: Pick<ProjectFileState, 'savedDoc'>) =>
  doc !== s.savedDoc

/** A new or freshly opened project: clean, at `file` (null = untitled). */
export function startProject(doc: WorkspaceDoc, file: ProjectFile | null) {
  useProjectFile.setState({ file, savedDoc: doc, prompted: hasLocation(file) })
}

/** `doc` was written to `file`. */
export function markSaved(doc: WorkspaceDoc, file: ProjectFile) {
  useProjectFile.setState({ file, savedDoc: doc, prompted: true })
}

export const stripExt = (name: string) =>
  name.toLowerCase().endsWith(BUNDLE_EXT) ? name.slice(0, -BUNDLE_EXT.length) : name

export const baseName = (path: string) => path.split(/[\\/]/).pop() || path

/** Name shown for the project: its file name, else the document name. */
export const projectName = (file: ProjectFile | null, doc: WorkspaceDoc) =>
  file ? stripExt(file.name) : doc.name || 'Untitled'

export const windowTitle = (name: string, dirty: boolean) =>
  `${dirty ? '• ' : ''}${name} — FlowState`

/** Reactive: does the open project have unsaved changes? */
export function useDirty(): boolean {
  const doc = useWorkspace((s) => s.doc)
  const saved = useProjectFile((s) => s.savedDoc)
  return doc !== saved
}
