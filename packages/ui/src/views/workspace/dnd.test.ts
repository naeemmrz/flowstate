import { describe, expect, it } from 'vitest'
import { collectDroppedGroups } from './dnd'

const file = (name: string) => ({
  isFile: true,
  isDirectory: false,
  name,
  file: (ok: (f: File) => void) => ok(new File(['x'], name)),
})
const dir = (name: string, children: unknown[]) => {
  let done = false
  return {
    isFile: false,
    isDirectory: true,
    name,
    createReader: () => ({
      readEntries: (ok: (e: unknown[]) => void) => {
        ok(done ? [] : children)
        done = true
      },
    }),
  }
}
const drop = (entries: unknown[]) =>
  ({
    items: entries.map((e) => ({ webkitGetAsEntry: () => e })),
    files: [],
  }) as unknown as DataTransfer

describe('collectDroppedGroups', () => {
  it('makes a group per folder holding FCS files', async () => {
    const r = await collectDroppedGroups(
      drop([
        dir('Plate1', [file('a.fcs'), file('notes.txt'), dir('Ctrl', [file('b.fcs')])]),
        file('loose.fcs'),
      ]),
    )
    expect(r.groups.map((g) => [g.name, g.files.length])).toEqual([
      ['Plate1', 1],
      ['Plate1 / Ctrl', 1],
    ])
    expect(r.loose.map((f) => f.name)).toEqual(['loose.fcs'])
    expect(r.skipped).toEqual(['notes.txt'])
  })

  it('hands a FlowJo workspace or Gating-ML file on to the import, even inside a folder', async () => {
    const r = await collectDroppedGroups(
      drop([dir('Plate1', [file('a.fcs'), file('gates.wsp')]), file('template.xml')]),
    )
    expect(r.loose.map((f) => f.name).sort()).toEqual(['gates.wsp', 'template.xml'])
    expect(r.skipped).toEqual([])
  })
})
