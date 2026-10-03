import { describe, expect, it } from 'vitest'
import { apply, type History, redo, undo } from './commands'
import { newId, newWorkspace } from './document'

describe('command log', () => {
  it('apply → undo returns a deep-equal document; redo re-applies', () => {
    const d0 = newWorkspace('A')
    const id = newId()
    const a1 = apply(d0, {
      type: 'addSample',
      sample: { id, name: 's1', eventCount: 10, parameterNames: [], keywords: {} },
    })
    const a2 = apply(a1.doc, { type: 'renameSample', id, name: 's1-renamed' })
    let h: History = { past: [a1.entry, a2.entry], future: [] }
    expect(a2.doc.samples[id]?.name).toBe('s1-renamed')
    expect(a2.doc.rev).toBe(2)

    let r = undo(a2.doc, h)
    expect(r.doc).toEqual(a1.doc)
    r = undo(r.doc, r.history)
    expect(r.doc).toEqual(d0)
    h = r.history
    expect(h.past).toHaveLength(0)
    expect(h.future).toHaveLength(2)

    r = redo(r.doc, h)
    r = redo(r.doc, r.history)
    expect(r.doc).toEqual(a2.doc)
  })
})
