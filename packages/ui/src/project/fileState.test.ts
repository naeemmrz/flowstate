import { newWorkspace, useWorkspace } from '@flowstate/state'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  baseName,
  hasLocation,
  isDirty,
  markSaved,
  projectName,
  startProject,
  stripExt,
  useProjectFile,
  windowTitle,
} from './fileState'

const dirty = () => isDirty(useWorkspace.getState().doc, useProjectFile.getState())

describe('dirty tracking', () => {
  beforeEach(() => {
    useWorkspace.getState().reset(newWorkspace())
    startProject(useWorkspace.getState().doc, null)
  })

  it('a new project is clean; any command makes it dirty', () => {
    expect(dirty()).toBe(false)
    useWorkspace.getState().dispatch({ type: 'renameWorkspace', name: 'Exp 1' })
    expect(dirty()).toBe(true)
  })

  it('saving marks the saved document clean, later edits dirty again', () => {
    useWorkspace.getState().dispatch({ type: 'renameWorkspace', name: 'Exp 1' })
    markSaved(useWorkspace.getState().doc, { name: 'exp.flowstate', path: '/data/exp.flowstate' })
    expect(dirty()).toBe(false)
    expect(useProjectFile.getState().file?.path).toBe('/data/exp.flowstate')
    useWorkspace.getState().dispatch({ type: 'renameWorkspace', name: 'Exp 2' })
    expect(dirty()).toBe(true)
  })

  it('a document captured before an edit stays dirty after saving it', () => {
    const before = useWorkspace.getState().doc
    useWorkspace.getState().dispatch({ type: 'renameWorkspace', name: 'late edit' })
    markSaved(before, { name: 'x.flowstate' })
    expect(dirty()).toBe(true)
  })

  it('undo after an edit is still a change from the saved document', () => {
    useWorkspace.getState().dispatch({ type: 'renameWorkspace', name: 'Exp 1' })
    useWorkspace.getState().undo()
    expect(dirty()).toBe(true)
  })

  it('a never-saved restored session is dirty', () => {
    useProjectFile.setState({ savedDoc: null })
    expect(dirty()).toBe(true)
  })

  it('opening a file with a location skips the first-save prompt', () => {
    startProject(useWorkspace.getState().doc, { name: 'a.flowstate', path: 'C:\\a.flowstate' })
    expect(useProjectFile.getState().prompted).toBe(true)
    startProject(useWorkspace.getState().doc, { name: 'a.flowstate' })
    expect(useProjectFile.getState().prompted).toBe(false)
  })
})

describe('names', () => {
  it('strips the extension and directories', () => {
    expect(stripExt('Run 3.flowstate')).toBe('Run 3')
    expect(stripExt('Run 3.FLOWSTATE')).toBe('Run 3')
    expect(stripExt('notes.txt')).toBe('notes.txt')
    expect(baseName('C:\\Users\\me\\Run 3.flowstate')).toBe('Run 3.flowstate')
    expect(baseName('/home/me/Run 3.flowstate')).toBe('Run 3.flowstate')
  })
  it('project name prefers the file, then the document name', () => {
    const doc = { ...newWorkspace(), name: 'Doc name' }
    expect(projectName({ name: 'File.flowstate' }, doc)).toBe('File')
    expect(projectName(null, doc)).toBe('Doc name')
    expect(projectName(null, { ...doc, name: '' })).toBe('Untitled')
  })
  it('window title carries the unsaved dot', () => {
    expect(windowTitle('Run 3', true)).toBe('• Run 3 — FlowState')
    expect(windowTitle('Run 3', false)).toBe('Run 3 — FlowState')
  })
  it('only paths and handles are locations', () => {
    expect(hasLocation(null)).toBe(false)
    expect(hasLocation({ name: 'a.flowstate' })).toBe(false)
    expect(hasLocation({ name: 'a.flowstate', path: '/a.flowstate' })).toBe(true)
  })
})
