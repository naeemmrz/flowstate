import type { QcReport } from '@flowstate/engine'
import { newWorkspace } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import {
  bands,
  barcodeChannels,
  DEFAULT_QC_FORM,
  driftChannels,
  firstProblem,
  latestQc,
  middleEllipsis,
  missingGaussParams,
  niceTicks,
  paramLabel,
  pctRemoved,
  qcParams,
  qcReportCsv,
  severity,
  validateDebarcodeForm,
  validateGaussForm,
  validateQcForm,
} from './qcLib'

const report = (): QcReport => ({
  n_events: 1000,
  n_removed: 120,
  by_reason: { flow_rate: 100, signal: 20 },
  flow_rate: { bin_centers: [1, 2, 3], rates: [10, 11, 10] },
  signal_bin_centers: [],
  channel_medians: {},
  flagged_bins: [
    { reason: 'flow_rate', bin: 2, start_s: 2, end_s: 3, n_events: 50 },
    { reason: 'flow_rate', bin: 1, start_s: 1, end_s: 2, n_events: 50 },
    { reason: 'signal', bin: 5, start_s: 8, end_s: 9, n_events: 20 },
  ],
  warnings: [],
})

describe('qc helpers', () => {
  it('computes severity from percent removed', () => {
    expect(severity(pctRemoved(report()))).toBe('warn')
    expect(severity(2)).toBe('good')
    expect(severity(40)).toBe('bad')
    expect(pctRemoved({ n_events: 0, n_removed: 0 })).toBe(0)
  })
  it('merges adjacent flagged bins of one reason', () => {
    expect(bands(report(), 'flow_rate')).toEqual([{ x0: 1, x1: 3 }])
    expect(bands(report(), 'signal')).toEqual([{ x0: 8, x1: 9 }])
  })
  it('serialises form to the QcParams shape', () => {
    const p = qcParams({ ...DEFAULT_QC_FORM, binEvents: 250 })
    expect(p.flow_binning).toEqual({ mode: 'events', n: 250 })
    expect(p.margin_fluor_low).toBe(false)
  })
  it('finds the latest report for a sample', () => {
    const d = newWorkspace()
    d.steps.a = {
      id: 'a',
      kind: 'qc',
      name: 'QC',
      sampleIds: ['s1', 's2'],
      request: {},
      columns: [],
      summary: null,
      createdAt: 0,
    }
    d.stepOrder = ['a']
    const res = {
      a: {
        kind: 'qc' as const,
        value: [
          { name: 'QC', report: report() },
          { name: 'QC', report: { ...report(), n_removed: 1 } },
        ],
      },
    }
    expect(latestQc(d, res, 's2')?.report.n_removed).toBe(1)
    expect(latestQc(d, res, 'nope')).toBeNull()
  })
  it('makes nice ticks', () => {
    expect(niceTicks(0, 100, 5)).toEqual([0, 20, 40, 60, 80, 100])
  })
})

describe('qc validation and export', () => {
  it('accepts the defaults and names bad fields in plain words', () => {
    expect(validateQcForm(DEFAULT_QC_FORM)).toEqual({})
    const bad = validateQcForm({
      ...DEFAULT_QC_FORM,
      doubletK: -1,
      binEvents: 5,
      flowK: Number.NaN,
    })
    expect(bad.doubletK).toMatch(/doublet threshold must be greater than 0/)
    expect(bad.binEvents).toMatch(/at least 10/)
    expect(bad.flowK).toMatch(/Enter a number/)
    expect(firstProblem(bad)).not.toMatch(/doublet_k/)
    // disabled checks are not validated
    expect(validateQcForm({ ...DEFAULT_QC_FORM, doublet: false, doubletK: -1 })).toEqual({})
    expect(
      validateQcForm({
        ...DEFAULT_QC_FORM,
        flowRate: false,
        signal: false,
        margin: false,
        doublet: false,
      })[''],
    ).toMatch(/at least one/)
  })
  it('validates CyTOF forms', () => {
    const base = {
      mode: 'choose' as const,
      n: 6,
      m: 3,
      csv: '',
      channels: ['a', 'b', 'c', 'd', 'e', 'f'],
      cofactor: 5,
      autoSep: true,
      sep: 0.3,
      autoMahal: true,
      mahal: 30,
    }
    expect(validateDebarcodeForm(base)).toEqual({})
    expect(validateDebarcodeForm({ ...base, m: 6 }).m).toBeTruthy()
    expect(validateDebarcodeForm({ ...base, channels: ['a'] }).channels).toMatch(/6 channels/)
    const g = {
      auto: false,
      nMad: 4,
      manual: {
        event_length: ['', ''],
        center: ['', ''],
        offset: ['', ''],
        width: ['', ''],
        residual: ['', ''],
      },
    }
    expect(validateGaussForm(g as never).manual).toMatch(/at least one/)
    expect(validateGaussForm({ ...g, auto: true, nMad: 0 } as never).nMad).toBeTruthy()
  })
  it('finds missing Gaussian parameters regardless of spelling', () => {
    expect(missingGaussParams([{ name: 'FSC-A' }])).toHaveLength(5)
    expect(
      missingGaussParams(
        ['Event_length', 'center', 'Offset', 'WIDTH', 'Residual'].map((name) => ({ name })),
      ),
    ).toEqual([])
  })
  it('shortens names in the middle and labels markers', () => {
    expect(middleEllipsis('2026-10-20_panel_donor1_stim.fcs', 20)).toBe('2026-10-20…_stim.fcs')
    expect(middleEllipsis('short', 20)).toBe('short')
    expect(paramLabel({ name: 'BUV395-A', stain: 'CD3' })).toBe('BUV395-A · CD3')
    expect(paramLabel({ name: 'Time', stain: null })).toBe('Time')
  })
  it('exports reports as CSV', () => {
    const csv = qcReportCsv([{ sample: 'donor, 1', report: report() }])
    const lines = csv.trim().split('\n')
    expect(lines[0]).toBe('section,sample,reason,events,percent,start_s,end_s,bin,channel')
    expect(lines).toContain('summary,"donor, 1",Flow rate,100,10.000,,,,')
    expect(lines.filter((l) => l.startsWith('flagged_bin'))).toHaveLength(3)
    const r = report()
    r.flagged_bins[2] = {
      ...(r.flagged_bins[2] as QcReport['flagged_bins'][number]),
      channels: ['FL1', 'FL2'],
    }
    expect(qcReportCsv([{ sample: 's', report: r }])).toContain(
      'flagged_bin,s,Signal drift,20,2.000,8.000,9.000,5,FL1; FL2',
    )
  })
  it('hatches drift only on the channels responsible', () => {
    const r = report()
    r.flagged_bins.push({
      reason: 'signal',
      bin: 9,
      start_s: 20,
      end_s: 21,
      n_events: 20,
      channels: ['FL2'],
    })
    r.flagged_bins[2] = {
      ...(r.flagged_bins[2] as QcReport['flagged_bins'][number]),
      channels: ['FL1'],
    }
    expect(bands(r, 'signal', 'FL1')).toEqual([{ x0: 8, x1: 9 }])
    expect(bands(r, 'signal', 'FL2')).toEqual([{ x0: 20, x1: 21 }])
    expect(bands(r, 'signal', 'FL3')).toEqual([])
    expect(driftChannels(r)).toEqual(['FL1', 'FL2'])
    // older reports without channels hatch every channel
    expect(bands(report(), 'signal', 'FL3')).toEqual([{ x0: 8, x1: 9 }])
  })
})

describe('barcode channels', () => {
  it('finds palladium and barcode-named mass channels in mass order', () => {
    const p = (name: string, stain: string | null = null, kind = 'mass') => ({ name, stain, kind })
    expect(
      barcodeChannels([
        p('Pd106Di'),
        p('Pd102Di'),
        p('Cd111Di'),
        p('108Pd', '108Pd_BC4'),
        p('Pd110Di'),
        p('In115Di', 'CD45'),
        p('FL1-A', 'Pd102', 'fluor'),
      ]),
    ).toEqual(['Pd102Di', 'Pd106Di', '108Pd', 'Pd110Di'])
    expect(barcodeChannels([p('Ir191Di'), p('Ir193Di')])).toEqual([])
  })
})
