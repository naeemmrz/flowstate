import type { Gate, SampleInfo } from '@flowstate/schemas'
import { DEFAULT_GROUP_ID, gatesForSample, newWorkspace, reduce } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import { gatingMl } from '../export/gatingml'
import { planImport } from './convert'
import type { ImportedWorkspace } from './types'

// node APIs, loaded at run time (the ui package has no node types)
const node = (m: string) => import(/* @vite-ignore */ ['node', m].join(':'))
const { existsSync, readFileSync } = (await node('fs')) as {
  existsSync(p: string): boolean
  readFileSync(p: string): Uint8Array<ArrayBuffer>
}
const path = (await node('path')) as {
  join(...p: string[]): string
  resolve(...p: string[]): string
  dirname(p: string): string
}
const { fileURLToPath } = (await node('url')) as { fileURLToPath(u: string): string }

const here = path.dirname(fileURLToPath(String(import.meta.url)))
const repo = path.resolve(here, '../../../..')
const WASM = path.join(repo, 'packages/engine/wasm/flowstate_bg.wasm')
const WASM_JS = path.join(repo, 'packages/engine/wasm/flowstate.js')
const ICS = path.join(repo, 'demo/datasets/facs_ics')
const GML = path.join(repo, 'fixtures/wsp/gml/8_color_ICS.xml')

/**
 * FlowKit 1.3.2 on FlowKit's own 8_color_ICS.xml (its Time gate is in seconds) and the three ICS
 * files: `fk.parse_gating_xml(xml).gate_sample(fk.Sample(fcs)).report` (see
 * demo/beta/fix17/time20/flowkit_counts.py).
 */
const FLOWKIT: Record<string, Record<string, number>> = {
  '101_DEN084Y5_15_E01_008_clean.fcs': {
    TimeGate: 290166,
    Singlets: 239001,
    'aAmine-': 164655,
    'CD3-pos': 133670,
    'CD4-pos': 82484,
    'CD8-pos': 47165,
  },
  '101_DEN084Y5_15_E03_009_clean.fcs': {
    TimeGate: 283968,
    Singlets: 236780,
    'aAmine-': 161823,
    'CD3-pos': 132200,
    'CD4-pos': 81855,
    'CD8-pos': 46965,
  },
  '101_DEN084Y5_15_E05_010_clean.fcs': {
    TimeGate: 284846,
    Singlets: 235331,
    'aAmine-': 160955,
    'CD3-pos': 131305,
    'CD4-pos': 81135,
    'CD8-pos': 46546,
  },
}

interface Wasm {
  initSync: (m: { module: Uint8Array }) => unknown
  rpc: (method: string, json: string, bin: Uint8Array) => { json: string; free: () => void }
}

describe.skipIf(!existsSync(WASM) || !existsSync(ICS))('Gating-ML from FlowKit', () => {
  it('gates on Time in seconds give FlowKit’s counts on every 8-colour ICS sample', async () => {
    const wasm = (await import(/* @vite-ignore */ WASM_JS)) as Wasm
    wasm.initSync({ module: readFileSync(WASM) })
    const call = <T>(method: string, req: unknown, bin = new Uint8Array()): T => {
      const out = wasm.rpc(method, JSON.stringify(req), bin)
      const v = JSON.parse(out.json) as T
      out.free()
      return v
    }
    const imp = call<ImportedWorkspace>('parse_gatingml', {}, readFileSync(GML))
    expect(imp.time_in_ticks ?? false).toBe(false)
    const template = imp.samples[0]
    expect(template?.gates).toHaveLength(6)
    if (!template) return

    const doc = newWorkspace()
    const infos = new Map<string, SampleInfo>()
    for (const file of Object.keys(FLOWKIT)) {
      const info = call<SampleInfo>('load_fcs', { name: file }, readFileSync(path.join(ICS, file)))
      infos.set(file, info)
      reduce(doc, {
        type: 'addSample',
        sample: {
          id: file,
          name: file,
          nEvents: info.n_events,
          params: info.params,
          keywords: info.keywords,
          spillover: info.spillover,
          fcsKey: file,
          groupId: DEFAULT_GROUP_ID,
          compensationId: null,
          transforms: {},
          tags: {},
        },
      })
    }
    const pairs = Object.keys(FLOWKIT).map((f) => ({ imported: template, docSampleId: f }))
    const plan = planImport(imp, pairs, doc)
    expect(plan.info).toContain(
      'Gates on Time were converted from seconds to raw ticks using $TIMESTEP (0.01).',
    )
    for (const c of plan.commands) reduce(doc, c)

    const names = new Map(template.gates.map((g) => [g.gate.name, g.gate.id]))
    for (const [file, want] of Object.entries(FLOWKIT)) {
      const info = infos.get(file) as SampleInfo
      call('set_compensation', {
        sample: info.id,
        comp: template.compensation
          ? { detectors: template.compensation.detectors, values: template.compensation.values }
          : null,
      })
      const gates = gatesForSample(doc, file)
      const engineGates: Gate[] = gates.map(({ id, name, parent, dims, shape }) => ({
        id,
        name,
        parent,
        dims,
        shape,
      }))
      const counts = call<{ counts: Record<string, number> }>('evaluate', {
        sample: info.id,
        gates: engineGates,
      }).counts
      const got: Record<string, number> = {}
      for (const g of gates) got[g.name] = counts[g.id] as number
      expect(Object.keys(got).sort()).toEqual([...names.keys()].sort())
      expect(got, file).toEqual(want)
      if (file.includes('E03')) {
        // FlowState's own export of these gates (Time written in seconds, with its marker) read
        // back through the same import path: converted once, never twice, so FlowKit's counts stay
        const xml = (
          await gatingMl({
            gates,
            comp: template.compensation
              ? {
                  spec: {
                    detectors: template.compensation.detectors,
                    values: template.compensation.values,
                  },
                  fromFile: false,
                }
              : null,
            paramRange: (p) => info.params.find((q) => q.name === p)?.range,
            timeStep: (p) => (p === 'Time' ? Number(info.keywords.$TIMESTEP) : undefined),
          })
        ).xml
        expect(xml).toContain('timestep')
        const back = call<ImportedWorkspace>('parse_gatingml', {}, new TextEncoder().encode(xml))
        expect(back.time_in_ticks).toBe(true)
        const tpl = back.samples[0]
        if (!tpl) throw new Error('nothing imported back')
        const doc2 = newWorkspace()
        const sample = doc.samples[file]
        if (!sample) throw new Error('sample missing')
        reduce(doc2, { type: 'addSample', sample: { ...sample, groupId: DEFAULT_GROUP_ID } })
        const plan2 = planImport(back, [{ imported: tpl, docSampleId: file }], doc2)
        expect(plan2.info.join(' ')).not.toContain('converted from seconds')
        for (const c of plan2.commands) reduce(doc2, c)
        const gates2 = gatesForSample(doc2, file)
        const counts2 = call<{ counts: Record<string, number> }>('evaluate', {
          sample: info.id,
          gates: gates2.map(({ id, name, parent, dims, shape }) => ({
            id,
            name,
            parent,
            dims,
            shape,
          })),
        }).counts
        const got2: Record<string, number> = {}
        for (const g of gates2) got2[g.name] = counts2[g.id] as number
        expect(got2, `${file} after FlowState's own export`).toEqual(want)
      }
      call('unload_sample', { sample: info.id })
    }
  }, 120_000)
})
