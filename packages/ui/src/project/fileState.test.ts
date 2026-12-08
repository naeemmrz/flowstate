import { newWorkspace, useWorkspace, type WorkspaceDoc } from '@flowstate/state'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  baseName,
  hasLocation,
  isDirty,
  markSaved,
  projectName,
  startProject,
  stripExt,
  suggestProjectName,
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

describe('suggestProjectName', () => {
  it('names a project of several files after the start their names share', () => {
    const d = newWorkspace()
    const smp = (id: string, name: string) =>
      ({ id, name }) as unknown as WorkspaceDoc['samples'][string]
    const doc = {
      ...d,
      samples: {
        a: smp('a', '240611_EXP07_D07_Compensation_BL1-A.fcs'),
        b: smp('b', '240611_EXP07_D07_PBMC12_WT.fcs'),
      },
      sampleOrder: ['a', 'b'],
    }
    expect(suggestProjectName(doc)).toBe('240611_EXP07_D07')
    const apart = { ...doc, samples: { a: smp('a', 'x1.fcs'), b: smp('b', 'y2.fcs') } }
    expect(suggestProjectName(apart)).toBe('x1')
  })
  it('uses the project name, else its one named group, else the first sample, else the date', () => {
    const d = newWorkspace()
    const day = new Date('2026-03-04T10:00:00Z')
    expect(suggestProjectName(d, day)).toBe('FlowState 2026-03-04')
    expect(suggestProjectName({ ...d, name: 'Batch 7' }, day)).toBe('Batch 7')
    const s = { id: 's1', name: 'panel_donor1.fcs' } as unknown as WorkspaceDoc['samples'][string]
    const withSample = { ...d, samples: { s1: s }, sampleOrder: ['s1'] }
    expect(suggestProjectName(withSample, day)).toBe('panel_donor1')
    const g = { id: 'g2', name: 'TBNK week 1' } as unknown as WorkspaceDoc['groups'][string]
    expect(
      suggestProjectName(
        { ...withSample, groups: { ...d.groups, g2: g }, groupOrder: [...d.groupOrder, 'g2'] },
        day,
      ),
    ).toBe('TBNK week 1')
    // two conditions as groups: neither names the project, the first sample does
    const g3 = { id: 'g3', name: 'Stim' } as unknown as WorkspaceDoc['groups'][string]
    expect(
      suggestProjectName(
        {
          ...withSample,
          groups: { ...d.groups, g2: g, g3 },
          groupOrder: [...d.groupOrder, 'g2', 'g3'],
        },
        day,
      ),
    ).toBe('panel_donor1')
  })
})
