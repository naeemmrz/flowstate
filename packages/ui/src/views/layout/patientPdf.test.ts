import { newWorkspace, type SampleDoc, type WorkspaceDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import {
  acquisitionText,
  headerHeight,
  headerLines,
  headerSubject,
  type PatientHeader,
  patientHeader,
  withHeader,
} from './patientPdf'

const head: PatientHeader = {
  sample: 'panel_donor1',
  file: 'panel_donor1.fcs',
  acquired: '05-MAR-2024 10:20:30',
  exported: '2026-03-04',
  layout: 'TBNK',
  preset: 'TBNK v2',
  operator: 'AB',
  qc: 'review',
  rows: [
    { name: 'Lymphocytes', count: 224860, pct: 74.95 },
    { name: 'CD3+', count: 150000, pct: 66.7 },
  ],
}

describe('per-sample PDF header', () => {
  it('names the sample, file, dates, preset, operator and QC flag', () => {
    const text = headerLines(head).join('\n')
    for (const s of [
      'panel_donor1',
      'File: panel_donor1.fcs',
      'Acquired: 05-MAR-2024 10:20:30',
      'Exported: 2026-03-04',
      'Preset: TBNK v2',
      'Operator: AB',
      'QC: review',
    ])
      expect(text).toContain(s)
    expect(headerSubject(head)).toContain('QC review')
    expect(headerLines({ ...head, acquired: '', qc: '', preset: '' }).join('\n')).toContain(
      'Acquired: not recorded',
    )
  })

  it('keeps the page size, scales the content and draws the population table', () => {
    const page = {
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="595" height="842" viewBox="0 0 595 842"><rect width="595" height="842" fill="#ffffff"/><g id="x"/></svg>',
      width: 595,
      height: 842,
    }
    const out = withHeader(page, head)
    expect(out.width).toBe(595)
    expect(out.height).toBe(842)
    expect(out.svg.startsWith('<svg xmlns')).toBe(true)
    expect(out.svg).toContain('data-fs-header')
    expect(out.svg).toContain('224,860')
    expect(out.svg).toContain('74.95%')
    expect(out.svg).toContain('<g id="x"/>')
    expect(headerHeight(head, 595)).toBeLessThan(842 / 4)
  })

  it('is built from the file keywords and the gate counts', () => {
    const d: WorkspaceDoc = newWorkspace()
    const s = {
      id: 's1',
      name: 'p1',
      groupId: 'all-samples',
      keywords: { $DATE: '05-MAR-2024', $BTIM: '10:20:30', $FIL: 'P1_final.fcs', $OP: 'Sam' },
      tags: {},
    } as unknown as SampleDoc
    expect(acquisitionText(s)).toBe('05-MAR-2024 10:20:30')
    d.samples.s1 = s
    d.sampleOrder = ['s1']
    const h = patientHeader(d, 's1', {
      counts: { total: 10, counts: {} },
      layout: 'L',
      preset: '',
      operator: '',
      qc: 'pass',
      today: new Date('2026-01-02T00:00:00Z'),
    })
    // the sample's own file name; $FIL (the instrument's, possibly shared) follows when it differs
    expect(h).toMatchObject({
      file: 'p1.fcs ($FIL P1_final.fcs)',
      operator: 'Sam',
      exported: '2026-01-02',
      qc: 'pass',
    })
  })
})
