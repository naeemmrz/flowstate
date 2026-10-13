import type { QcReport } from '@flowstate/engine'
import { newWorkspace } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import {
  bands,
  DEFAULT_QC_FORM,
  latestQc,
  niceTicks,
  pctRemoved,
  qcParams,
  severity,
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
