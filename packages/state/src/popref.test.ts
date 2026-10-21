import { describe, expect, it } from 'vitest'
import { apply, type reduce } from './commands'
import {
  type GateDoc,
  type LayoutDoc,
  newLayout,
  newWorkspace,
  type SampleDoc,
  type TableDoc,
  type WorkspaceDoc,
} from './document'
import { migrate } from './persist'
import {
  findByPath,
  gatePath,
  missingText,
  rebindColumns,
  resolveFor,
  resolveIn,
  scopeGroups,
  scopeSamples,
} from './popref'

const dim = { param: 'FSC-A', transform: { type: 'linear' } as const }
const gate = (id: string, name: string, parent: string | null): GateDoc => ({
  id,
  name,
  parent,
  dims: [dim],
  shape: { kind: 'rect', x: [0, 10], y: [null, null] },
})
const sample = (id: string, groupId: string): SampleDoc => ({
  id,
  name: id,
  nEvents: 10,
  params: [],
  keywords: {},
  spillover: null,
  fcsKey: id,
  groupId,
  compensationId: null,
  transforms: {},
  tags: {},
})

/** Unstim and Stim with the same tree (different ids); Stim has no CD8/Act. */
function twoGroups(): WorkspaceDoc {
  let doc = newWorkspace()
  const run = (c: Parameters<typeof reduce>[1]) => {
    doc = apply(doc, c).doc
  }
  run({ type: 'addGroup', id: 'U', name: 'Unstim' })
  run({ type: 'addGroup', id: 'S', name: 'Stim' })
  run({
    type: 'addGates',
    groupId: 'U',
    gates: [
      gate('u-cells', 'Cells', null),
      gate('u-cd4', 'CD4', 'u-cells'),
      gate('u-cd4-act', 'Act', 'u-cd4'),
      gate('u-cd8', 'CD8', 'u-cells'),
      gate('u-cd8-act', 'Act', 'u-cd8'),
    ],
  })
  run({
    type: 'addGates',
    groupId: 'S',
    gates: [
      gate('s-cells', 'Cells', null),
      gate('s-cd4', 'CD4', 's-cells'),
      gate('s-cd4-act', 'Act', 's-cd4'),
      gate('s-cd8', 'CD8', 's-cells'),
    ],
  })
  run({ type: 'addSample', sample: sample('u1', 'U') })
  run({ type: 'addSample', sample: sample('s1', 'S') })
  run({ type: 'addSample', sample: sample('u2', 'U') })
  return doc
}

const table = (columns: TableDoc['columns'], scope?: TableDoc['scope']): TableDoc => ({
  id: 't',
  name: 'T',
  groupId: 'U',
  columns,
  ...(scope ? { scope } : {}),
})

describe('population paths', () => {
  it('derives and finds name paths, telling same-name gates apart by parent', () => {
    const doc = twoGroups()
    const U = doc.groups.U as WorkspaceDoc['groups'][string]
    const S = doc.groups.S as WorkspaceDoc['groups'][string]
    expect(gatePath(U.gates, 'u-cd8-act')).toEqual(['Cells', 'CD8', 'Act'])
    expect(gatePath(U.gates, null)).toEqual([])
    expect(findByPath(S.gates, ['Cells', 'CD4', 'Act'])).toBe('s-cd4-act')
    expect(findByPath(S.gates, ['Cells', 'CD8', 'Act'])).toBeNull()
    expect(findByPath(S.gates, [])).toBeNull()
  })

  it('resolves a home-group id in another group by path, or says what is missing', () => {
    const doc = twoGroups()
    expect(resolveFor(doc, 'U', 'u-cd4-act', undefined, 'u1')).toEqual({
      ok: true,
      id: 'u-cd4-act',
    })
    expect(resolveFor(doc, 'U', 'u-cd4-act', undefined, 's1')).toEqual({
      ok: true,
      id: 's-cd4-act',
    })
    expect(resolveFor(doc, 'U', null, undefined, 's1')).toEqual({ ok: true, id: null })
    const miss = resolveFor(doc, 'U', 'u-cd8-act', undefined, 's1')
    expect(miss.ok).toBe(false)
    if (!miss.ok) expect(missingText(miss)).toBe('No population /Cells/CD8/Act in group Stim')
    // an id from another group (an overlay series picked there) resolves too
    expect(resolveIn(doc, 'U', 's-cd8', undefined, 'U')).toEqual({ ok: true, id: 'u-cd8' })
  })

  it('a deleted gate still resolves elsewhere through its saved path', () => {
    let doc = twoGroups()
    doc = apply(doc, {
      type: 'addTable',
      table: table([{ id: 'c', population: 'u-cd4-act', stat: 'count', param: null, label: '' }]),
    }).doc
    expect(doc.tables.t?.columns[0]?.path).toEqual(['Cells', 'CD4', 'Act'])
    doc = apply(doc, { type: 'removeGate', groupId: 'U', gateId: 'u-cd4-act' }).doc
    const col = doc.tables.t?.columns[0]
    expect(col?.missing).toBe('/Cells/CD4/Act')
    expect(resolveIn(doc, 'U', 'u-cd4-act', col?.path, 'S')).toEqual({ ok: true, id: 's-cd4-act' })
    expect(resolveIn(doc, 'U', 'u-cd4-act', col?.path, 'U').ok).toBe(false)
  })

  it('renaming or moving the home gate updates stored paths of tables and layouts', () => {
    let doc = twoGroups()
    const layout: LayoutDoc = newLayout('L', 'L', 'U')
    ;(layout.pages[0] as LayoutDoc['pages'][number]).items = [
      {
        id: 'p',
        kind: 'plot',
        x: 0,
        y: 0,
        w: 10,
        h: 10,
        sample: null,
        population: 'u-cd4',
        x_dim: dim,
        y_dim: null,
        plotKind: 'histogram',
        xRange: null,
        yRange: null,
        title: null,
      },
      {
        id: 'o',
        kind: 'overlay',
        x: 0,
        y: 0,
        w: 10,
        h: 10,
        x_dim: dim,
        xRange: null,
        title: null,
        series: [{ sample: 's1', population: 'u-cd4-act', color: '#000', label: null }],
      },
    ]
    doc = apply(doc, { type: 'addLayout', layout }).doc
    doc = apply(doc, {
      type: 'addTable',
      table: table([{ id: 'c', population: 'u-cd4', stat: 'count', param: null, label: '' }]),
    }).doc
    const items = () => doc.layouts.L?.pages[0]?.items ?? []
    expect((items()[0] as { path?: string[] }).path).toEqual(['Cells', 'CD4'])
    doc = apply(doc, {
      type: 'updateGate',
      groupId: 'U',
      gateId: 'u-cd4',
      patch: { name: 'CD4+' },
    }).doc
    expect(doc.tables.t?.columns[0]?.path).toEqual(['Cells', 'CD4+'])
    expect((items()[0] as { path?: string[] }).path).toEqual(['Cells', 'CD4+'])
    const ov = items()[1]
    expect(ov?.kind === 'overlay' && ov.series[0]?.path).toEqual(['Cells', 'CD4+', 'Act'])
    doc = apply(doc, { type: 'reparentGate', groupId: 'U', gateId: 'u-cd4', parent: null }).doc
    expect(doc.tables.t?.columns[0]?.path).toEqual(['CD4+'])
  })

  it('migrates older documents: paths are filled, nothing else changes', () => {
    const doc = twoGroups()
    const old = structuredClone(doc) as WorkspaceDoc
    old.tables.t = table([
      { id: 'a', population: null, stat: 'count', param: null, label: '' },
      { id: 'b', population: 'u-cd8-act', stat: 'percent_parent', param: null, label: 'x' },
    ])
    old.tableOrder = ['t']
    const l = newLayout('L', 'L', 'U')
    ;(l.pages[0] as LayoutDoc['pages'][number]).items = [
      {
        id: 'tb',
        kind: 'table',
        x: 0,
        y: 0,
        w: 1,
        h: 1,
        sample: null,
        populations: [null, 'u-cd4'],
        stats: ['count'],
        param: null,
        fontSize: 8,
      },
      {
        id: 'lb',
        kind: 'label',
        x: 0,
        y: 0,
        w: 1,
        h: 1,
        sample: null,
        population: 'u-cd8',
        fontSize: 8,
      },
    ]
    old.layouts.L = l
    old.layoutOrder = ['L']
    delete old.tableTemplates
    const m = migrate(JSON.parse(JSON.stringify(old)))
    expect(m.tables.t?.columns.map((c) => c.path)).toEqual([undefined, ['Cells', 'CD8', 'Act']])
    expect(m.tables.t?.columns[1]?.label).toBe('x')
    const [tb, lb] = m.layouts.L?.pages[0]?.items ?? []
    expect(tb?.kind === 'table' && tb.paths).toEqual([null, ['Cells', 'CD4']])
    expect(lb?.kind === 'label' && lb.path).toEqual(['Cells', 'CD8'])
    expect(m.tableTemplates).toBeUndefined()
    // already-migrated documents come back the same
    expect(migrate(JSON.parse(JSON.stringify(m)))).toEqual(m)
  })

  it('re-binds columns to another home group by path and keeps every column', () => {
    const doc = twoGroups()
    const cols: TableDoc['columns'] = [
      { id: 'a', population: null, stat: 'count', param: null, label: '' },
      { id: 'b', population: 'u-cd4-act', stat: 'count', param: null, label: '' },
      { id: 'c', population: 'u-cd8-act', stat: 'median', param: 'FSC-A', label: '' },
      {
        id: 'd',
        population: 'u-cd4-act',
        stat: 'percent_ancestor',
        param: null,
        label: '',
        ancestor: 'u-cells',
      },
      {
        id: 'e',
        population: null,
        stat: 'formula',
        param: null,
        label: '',
        formula: 'A/B',
        refs: ['b', 'c'],
      },
    ]
    const out = rebindColumns(doc, 'U', 'S', cols, { a: 'A', b: 'B', c: 'C', d: 'D', e: 'E' })
    expect(out).toHaveLength(5)
    expect(out.map((c) => c.population)).toEqual([
      null,
      's-cd4-act',
      'u-cd8-act',
      's-cd4-act',
      null,
    ])
    expect(out[2]?.path).toEqual(['Cells', 'CD8', 'Act'])
    expect(out[3]?.ancestor).toBe('s-cells')
    expect(out[4]?.refs).toEqual(['B', 'C'])
    expect(out.map((c) => c.id)).toEqual(['A', 'B', 'C', 'D', 'E'])
  })

  it('scopes cover the home group, listed groups or all groups, samples in group order', () => {
    const doc = twoGroups()
    expect(scopeGroups(doc, 'U', undefined)).toEqual(['U'])
    expect(scopeGroups(doc, 'U', ['S', 'U', 'gone'])).toEqual(['U', 'S'])
    expect(scopeGroups(doc, 'U', 'all')).toEqual(['all-samples', 'U', 'S'])
    expect(scopeSamples(doc, 'U', undefined)).toEqual(['u1', 'u2'])
    // compensation controls stay out of 'all' unless listed
    const withControls = {
      ...doc,
      groups: { ...doc.groups, S: { ...doc.groups.S, controls: true } },
    }
    expect(scopeGroups(withControls as WorkspaceDoc, 'U', 'all')).toEqual(['all-samples', 'U'])
    expect(scopeGroups(withControls as WorkspaceDoc, 'U', ['U', 'S'])).toEqual(['U', 'S'])
    expect(scopeSamples(doc, 'U', ['U', 'S'])).toEqual(['u1', 'u2', 's1'])
  })

  it('table templates are saved and removed, undoably', () => {
    const doc = twoGroups()
    const tpl = { id: 'tp', name: 'MFI', columns: [] }
    const a = apply(doc, { type: 'saveTableTemplate', template: tpl })
    expect(a.doc.tableTemplates?.tp?.name).toBe('MFI')
    const b = apply(a.doc, { type: 'removeTableTemplate', id: 'tp' })
    expect(b.doc.tableTemplates?.tp).toBeUndefined()
  })
})
