import { describe, expect, it } from 'vitest'
import { apply } from './commands'
import { newWorkspace } from './document'
import { migrate } from './persist'

describe('layout templates', () => {
  const tpl = { id: 'lt', name: 'Panel', page: { width: 842, height: 595 }, items: [] }
  it('are saved and removed, undoably', () => {
    const doc = newWorkspace()
    const a = apply(doc, { type: 'saveLayoutTemplate', template: tpl })
    expect(a.doc.layoutTemplates?.lt?.name).toBe('Panel')
    const b = apply(a.doc, { type: 'removeLayoutTemplate', id: 'lt' })
    expect(b.doc.layoutTemplates?.lt).toBeUndefined()
  })
  it('survive a save and reload, and a damaged one is dropped', () => {
    const a = apply(newWorkspace(), { type: 'saveLayoutTemplate', template: tpl }).doc
    const raw = JSON.parse(JSON.stringify(a))
    raw.layoutTemplates.bad = { id: 'bad' }
    const out = migrate(raw)
    expect(out.layoutTemplates?.lt?.name).toBe('Panel')
    expect(out.layoutTemplates?.bad).toBeUndefined()
  })
})
