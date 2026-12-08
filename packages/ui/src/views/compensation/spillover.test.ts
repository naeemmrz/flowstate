import type { ParamInfo } from '@flowstate/schemas'
import { describe, expect, it } from 'vitest'
import {
  diffMatrices,
  identity,
  instrumentMatrix,
  isIdentity,
  isUnstainedName,
  matchControl,
  matchControls,
  parseMatrixText,
  rowDeparture,
  serializeMatrixCsv,
  setCell,
  spilloverFromKeywords,
  validateSpillover,
} from './spillover'

describe('spillover from the file keywords', () => {
  it('reads $SPILLOVER as the engine does: n, detectors, then n×n values', () => {
    const kw = { $SPILLOVER: '2, FITC-A, PE-A, 1, 0.05, 0.02, 1', $TOT: '100' }
    expect(spilloverFromKeywords(kw, ['FSC-A', 'FITC-A', 'PE-A'])).toEqual({
      detectors: ['FITC-A', 'PE-A'],
      values: [1, 0.05, 0.02, 1],
    })
    // the other spellings count too, in the engine's order of preference
    expect(spilloverFromKeywords({ SPILL: '1,APC-A,1' }, [])).toEqual({
      detectors: ['APC-A'],
      values: [1],
    })
  })
  it('reads FCS 3.0 $COMP over the first n parameters', () => {
    expect(spilloverFromKeywords({ $COMP: '2,1,0.1,0,1' }, ['P1', 'P2', 'P3'])).toEqual({
      detectors: ['P1', 'P2'],
      values: [1, 0.1, 0, 1],
    })
    expect(spilloverFromKeywords({ $COMP: '2,1,0.1,0,1' }, ['P1'])).toBeNull()
  })
  it('returns null when there is no matrix or it is malformed', () => {
    expect(spilloverFromKeywords({}, ['A'])).toBeNull()
    expect(spilloverFromKeywords({ $SPILLOVER: '2,A,B,1,0' }, [])).toBeNull()
    expect(spilloverFromKeywords({ $SPILLOVER: '1,A,x' }, [])).toBeNull()
    expect(spilloverFromKeywords({ $SPILLOVER: '0' }, [])).toBeNull()
  })
})

describe('identity matrices', () => {
  it('are those with every off-diagonal value 0', () => {
    expect(isIdentity(identity(['A', 'B', 'C']))).toBe(true)
    expect(isIdentity(setCell(identity(['A', 'B']), 0, 1, 0.001))).toBe(false)
    expect(isIdentity({ detectors: [], values: [] })).toBe(false)
  })
})

describe('spillover matrices', () => {
  it('round-trips through CSV in percent with a units comment', () => {
    const spec = setCell(identity(['FITC-A', 'PE-A', 'APC-A']), 0, 1, 0.123)
    const csv = serializeMatrixCsv(spec)
    expect(csv.split('\n')[0]).toMatch(/^# .*percent/)
    expect(csv.split('\n')[2]).toBe('FITC-A,100,12.3,0')
    const parsed = parseMatrixText(csv)
    if (!parsed.ok) throw new Error(parsed.error)
    expect(parsed.units).toBe('percent')
    expect(parsed.spec.detectors).toEqual(spec.detectors)
    for (const [i, v] of parsed.spec.values.entries())
      expect(v).toBeCloseTo(spec.values[i] as number, 12)
  })
  it('accepts tab-separated, unlabelled and percent matrices', () => {
    const r = parseMatrixText('A\tB\n100\t5\n2\t100')
    expect(r).toMatchObject({ ok: true, units: 'percent', headerless: false })
    expect(r.ok && r.spec).toEqual({ detectors: ['A', 'B'], values: [1, 0.05, 0.02, 1] })
  })
  it('guesses units without silently scaling fractions, and honours the choice', () => {
    // diagonal 99.9: still percent (values well above 1)
    const p = parseMatrixText('A,B\n99.9,5\n2,100')
    expect(p).toMatchObject({ ok: true, units: 'percent', guessed: 'percent' })
    // fractions stay fractions
    const f = parseMatrixText(',A,B\nA,1,0.16\nB,0.015,1')
    expect(f.ok && f.spec.values).toEqual([1, 0.16, 0.015, 1])
    expect(f).toMatchObject({ units: 'fraction', guessed: 'fraction' })
    // the user's choice wins over the guess
    const forced = parseMatrixText('A,B\n1,0.5\n0,1', { units: 'percent' })
    expect(forced.ok && forced.spec.values).toEqual([0.01, 0.005, 0, 0.01])
    expect(forced).toMatchObject({ units: 'percent', guessed: 'fraction' })
  })
  it('reads corner cells, row labels, decimal commas and trailing tabs', () => {
    const want = { detectors: ['A', 'B'], values: [1, 0.055, 0.06, 1] }
    for (const t of [
      'Spill\tA\tB\nA\t100\t5,5\nB\t6\t100',
      'x;A;B\nA;100;5,5\nB;6;100',
      'A\tB\t\r\n100\t5.5\t\r\n6\t100\t\r\n',
      'A,100,5.5\nB,6,100',
      'My comp\n<\n>\nA\tB\n100\t5.5\n6\t100',
    ]) {
      const r = parseMatrixText(t)
      if (!r.ok) throw new Error(`${t}: ${r.error}`)
      expect(r.spec.detectors).toEqual(want.detectors)
      for (const [i, v] of r.spec.values.entries())
        expect(v).toBeCloseTo(want.values[i] as number, 12)
    }
  })
  it('puts rows labelled in another order back in header order', () => {
    const r = parseMatrixText(',A,B\nB,0.2,1\nA,1,0.1')
    expect(r.ok && r.spec.values).toEqual([1, 0.1, 0.2, 1])
  })
  it('reads detector names from a commented header line (FlowKit, numpy.savetxt)', () => {
    const r = parseMatrixText('# FITC A,PE A\n1.000000,0.014139\n0.000000,1.000000\n')
    expect(r.ok && r.headerless).toBe(false)
    expect(r.ok && r.spec.detectors).toEqual(['FITC A', 'PE A'])
    expect(r.ok && r.spec.values).toEqual([1, 0.014139, 0, 1])
    // prose comments are not taken for names
    const p = parseMatrixText('# values in fraction, rows = fluorochrome\n1,0.1\n0,1', {
      detectors: ['A', 'B'],
    })
    expect(p.ok && p.headerless).toBe(true)
  })
  it('maps a headerless square block to the given detectors, or explains why not', () => {
    const block = '100,5,0\n6,100,3\n0,4,100'
    expect(parseMatrixText(block)).toMatchObject({
      ok: false,
      error: expect.stringContaining('header'),
    })
    expect(parseMatrixText(block, { detectors: ['A', 'B'] })).toMatchObject({
      ok: false,
      error: expect.stringContaining('2 fluorescence detectors'),
    })
    const r = parseMatrixText(block, { detectors: ['A', 'B', 'C'] })
    expect(r).toMatchObject({ ok: true, headerless: true, units: 'percent' })
    expect(r.ok && r.spec.detectors).toEqual(['A', 'B', 'C'])
  })
  it('reads FlowJo .mtx XML and Gating-ML spectrum matrices', () => {
    const mtx = `<?xml version="1.0" encoding="UTF-8"?>
<gating:gatingML>
<transforms:spilloverMatrix name="Comp" prefix="Comp-">
<data-type:parameters><data-type:parameter data-type:name="FITC-A"/><data-type:parameter data-type:name="PE-A"/></data-type:parameters>
<transforms:spillover data-type:parameter="FITC-A" userProvidedCompInfix="FITC-A">
<transforms:coefficient data-type:parameter="FITC-A" transforms:value="1"/>
<transforms:coefficient data-type:parameter="PE-A" transforms:value="0.2"/>
</transforms:spillover>
<transforms:spillover data-type:parameter="PE-A">
<transforms:coefficient data-type:parameter="FITC-A" transforms:value="0.01"/>
<transforms:coefficient data-type:parameter="PE-A" transforms:value="1"/>
</transforms:spillover>
</transforms:spilloverMatrix>
</gating:gatingML>`
    const r = parseMatrixText(mtx)
    expect(r.ok && r.spec).toEqual({ detectors: ['FITC-A', 'PE-A'], values: [1, 0.2, 0.01, 1] })
    const gml = `<transforms:spectrumMatrix transforms:id="s">
<transforms:fluorochromes><data-type:fcs-dimension data-type:name="FITC"/><data-type:fcs-dimension data-type:name="PE"/></transforms:fluorochromes>
<transforms:detectors><data-type:fcs-dimension data-type:name="FITC-A"/><data-type:fcs-dimension data-type:name="PE-A"/></transforms:detectors>
<transforms:spectrum><transforms:coefficient transforms:value="1"/><transforms:coefficient transforms:value="0.2"/></transforms:spectrum>
<transforms:spectrum><transforms:coefficient transforms:value="0.01"/><transforms:coefficient transforms:value="1"/></transforms:spectrum>
</transforms:spectrumMatrix>`
    expect(parseMatrixText(gml)).toMatchObject({
      ok: true,
      spec: { detectors: ['FITC-A', 'PE-A'] },
    })
    expect(
      parseMatrixText(
        '<?xml version="1.0"?>\n<gating:spilloverMatrix name="x">\n</gating:spilloverMatrix>',
      ),
    ).toMatchObject({ ok: false, error: expect.stringContaining('no spillover values') })
  })
  it('reports shape and numeric errors precisely', () => {
    expect(parseMatrixText('A,B\n1,0')).toMatchObject({ ok: false })
    expect(parseMatrixText('A,B\n1,x\n0,1')).toMatchObject({
      ok: false,
      error: expect.stringContaining('"x"'),
    })
    expect(parseMatrixText('A,A\n1,0\n0,1')).toMatchObject({
      ok: false,
      error: expect.stringContaining('unique'),
    })
    expect(parseMatrixText('A,B,C\n1,0\n0,1')).toMatchObject({
      ok: false,
      error: 'The header names 3 detectors but there are 2 rows of values',
    })
  })
  it('detects singular matrices', () => {
    expect(validateSpillover(identity(['A', 'B'])).ok).toBe(true)
    const s = validateSpillover({ detectors: ['A', 'B'], values: [1, 1, 1, 1] })
    expect(s.ok).toBe(false)
    expect(s.error).toMatch(/singular/)
    expect(
      validateSpillover({ detectors: ['A', 'B'], values: [1, 0.9, 0.9, 1] }).pivotRatio,
    ).toBeGreaterThan(4)
  })
  it('diffs by detector name', () => {
    const ref = identity(['A', 'B'])
    const cur = { detectors: ['B', 'A'], values: [1, 0.2, 0, 1] }
    expect(diffMatrices(cur, ref)).toEqual([{ row: 0, col: 1, from: 0, to: 0.2 }])
  })
})

describe('control matching', () => {
  const params = [
    { index: 1, name: 'FSC-A', stain: null, kind: 'scatter' },
    { index: 2, name: 'FITC-A', stain: 'CD3', kind: 'fluor' },
    { index: 3, name: 'PE-A', stain: 'CD19', kind: 'fluor' },
  ] as never
  it('matches by stain or channel name, longest wins', () => {
    expect(matchControl('SingleStain_CD19.fcs', params)).toBe('PE-A')
    expect(matchControl('FITC only', params)).toBe('FITC-A')
    expect(matchControl('mystery', params)).toBeNull()
  })
  it('recognises unstained controls', () => {
    expect(isUnstainedName('Unstained 01')).toBe(true)
    expect(isUnstainedName('CD3 FITC')).toBe(false)
  })

  // an Attune NxT run: bead compensation controls, single-stained cells and FMOs in one group
  const attune = [
    ['FSC-A', 'FSC-A', 'scatter'],
    ['BL1-A', 'LINE-EGFP-A', 'fluor'],
    ['BL2-A', 'CD4-PerCP-Cy5.5-A', 'fluor'],
    ['YL1-A', 'Helios-PE-A', 'fluor'],
    ['RL1-A', 'FoxP3-Alexa Fluor™ 647-A', 'fluor'],
    ['RL3-A', 'LD-Fixable Near IR-A', 'fluor'],
    ['VL5-A', 'CD8-Brilliant Violet 711-A', 'fluor'],
  ].map(([name, stain, kind], i) => ({ index: i + 1, name, stain, kind })) as never
  const run = (names: string[]) =>
    names.map((n, i) => ({ id: `s${i}`, name: `240611_EXP07_D07_${n}`, params: attune }))
  const detOf = (m: ReturnType<typeof matchControls>, n: string) =>
    m.controls.find((c) => c.sampleName.endsWith(n))?.detector ?? null

  it('reads the marker of an Attune stain and leaves FMOs out', () => {
    expect(matchControl('SinglLabelControls_LD-NIR', attune)).toBe('RL3-A')
    expect(matchControl('Controls_FoxP3-FMO', attune)).toBeNull()
    expect(matchControl('FMO_Helios', attune)).toBeNull()
    expect(matchControl('PBMC12_LINEA2', attune)).toBeNull()
  })

  it('keeps one control per detector, from the compensation set, with its own negatives', () => {
    const m = matchControls(
      run([
        'Compensation_BL1-A',
        'Compensation_BL2-A',
        'Compensation_RL3-A',
        'Controls_FoxP3-FMO',
        'Controls_Unstained',
        'PBMC12_WT',
        'SinglLabelControls_CD4-PCP5.5',
        'SinglLabelControls_LD-NIR',
        'SinglLabelControls_Unstained',
      ]),
    )
    expect(detOf(m, 'Compensation_BL2-A')).toBe('BL2-A')
    expect(detOf(m, 'Compensation_RL3-A')).toBe('RL3-A')
    expect(detOf(m, 'SinglLabelControls_CD4-PCP5.5')).toBeNull()
    expect(detOf(m, 'SinglLabelControls_LD-NIR')).toBeNull()
    expect(detOf(m, 'Controls_FoxP3-FMO')).toBeNull()
    // beads have no unstained of their own: each control's own negatives are used
    expect(m.unstained).toBeNull()
  })

  it("takes the cell controls' own unstained when they are the set", () => {
    const m = matchControls(
      run([
        'Controls_Unstained',
        'SinglLabelControls_CD4-PCP5.5',
        'SinglLabelControls_LD-NIR',
        'SinglLabelControls_Unstained',
      ]),
    )
    expect(m.controls.find((c) => c.sampleId === m.unstained)).toBeUndefined()
    expect(m.unstained).toBe('s3')
    expect(detOf(m, 'SinglLabelControls_LD-NIR')).toBe('RL3-A')
  })

  it('a plain folder of controls keeps its unstained', () => {
    const m = matchControls(
      ['Unstained.fcs', 'CD3.fcs', 'CD19.fcs'].map((name, i) => ({ id: `c${i}`, name, params })),
    )
    expect(m.unstained).toBe('c0')
    expect(m.controls.map((c) => c.detector)).toEqual(['FITC-A', 'PE-A'])
  })
})

import { canApply, detectorNames } from './spillover'

describe('applicability', () => {
  it('requires every detector to exist in the sample', () => {
    expect(canApply(identity(['A', 'B']), [{ name: 'A' }, { name: 'B' }, { name: 'C' }])).toBe(true)
    expect(canApply(identity(['A', 'B']), [{ name: 'A' }])).toBe(false)
  })
  it('blank matrices use colour channels only', () => {
    const params = [
      { name: 'FSC-A', kind: 'scatter' },
      { name: 'FITC-A', kind: 'fluor' },
      { name: 'Time', kind: 'time' },
    ] as never
    expect(detectorNames(params)).toEqual(['FITC-A'])
  })
})

import {
  applyBlockReason,
  isUnusual,
  moveCell,
  parseCellInput,
  uncoveredDetectors,
} from './spillover'

describe('cell entry', () => {
  it('reads decimal commas and percent signs, rejects letters', () => {
    expect(parseCellInput('0,5')).toEqual({ ok: true, value: 0.005 })
    expect(parseCellInput('12.5 %')).toEqual({ ok: true, value: 0.125 })
    expect(parseCellInput('abc')).toMatchObject({ ok: false, error: '"abc" is not a number' })
    expect(parseCellInput('')).toMatchObject({ ok: false })
    expect(parseCellInput('0x10')).toMatchObject({ ok: false })
  })
  it('flags values outside 0-100 % as unusual', () => {
    expect(isUnusual(-0.05)).toBe(true)
    expect(isUnusual(2.5)).toBe(true)
    expect(isUnusual(0.3)).toBe(false)
  })
})

describe('matrix keyboard navigation', () => {
  const shown = [0, 1, 2, 3]
  it('moves in four directions and skips the diagonal', () => {
    expect(moveCell(shown, 0, 1, 'ArrowDown')).toEqual({ row: 2, col: 1 })
    // Enter keeps the edited cell (and the pair preview) in place.
    expect(moveCell(shown, 0, 1, 'Enter')).toBeNull()
    expect(moveCell(shown, 2, 1, 'ArrowUp')).toEqual({ row: 0, col: 1 })
    expect(moveCell(shown, 1, 0, 'ArrowRight')).toEqual({ row: 1, col: 2 })
    expect(moveCell(shown, 1, 2, 'ArrowLeft')).toEqual({ row: 1, col: 0 })
  })
  it('stops at the edges and follows the shown detectors only', () => {
    expect(moveCell(shown, 0, 1, 'ArrowUp')).toBeNull()
    expect(moveCell(shown, 3, 2, 'ArrowRight')).toBeNull()
    expect(moveCell([0, 2, 4], 0, 2, 'ArrowDown')).toEqual({ row: 4, col: 2 })
    expect(moveCell(shown, 0, 1, 'Tab')).toBeNull()
  })
})

describe('singular guard', () => {
  it('refuses singular matrices and engine errors, allows invertible ones', () => {
    expect(applyBlockReason(identity(['A', 'B']))).toBeNull()
    expect(applyBlockReason({ detectors: ['A', 'B'], values: [1, 1, 1, 1] })).toMatch(/singular/)
    expect(applyBlockReason(identity(['A', 'B']), 'detector "B" is not a column')).toMatch(
      /engine cannot use/,
    )
  })
  it('lists sample detectors a partial matrix leaves uncompensated', () => {
    const params = [
      { name: 'FSC-A', kind: 'scatter' },
      { name: 'A-A', kind: 'fluor' },
      { name: 'B-A', kind: 'fluor' },
      { name: 'B-H', kind: 'fluor' },
      { name: 'C-A', kind: 'fluor' },
    ] as never
    expect(uncoveredDetectors(identity(['A-A', 'B-A']), params)).toEqual(['C-A'])
  })
})

describe('stain names in a pasted matrix', () => {
  const p = (name: string, stain: string | null, kind: ParamInfo['kind'] = 'fluor'): ParamInfo => ({
    index: 0,
    name,
    stain,
    range: 1048576,
    kind,
    min: 0,
    max: 1,
    p01: 0,
    p99: 1,
    log_decoded: false,
  })
  const params = [
    p('Time', null, 'time'),
    p('BL1-A', 'LINE-EGFP-A'),
    p('BL2-A', 'CD4-PerCP-Cy5.5-A'),
    p('VL5-A', 'CD8-BV711-A'),
  ]
  it('reads stain names, with or without -A, or the marker, as their detectors', () => {
    const r = parseMatrixText(
      ',LINE-EGFP-A,CD4-PerCP-Cy5.5,CD8\nLINE-EGFP-A,100,5,0\nCD4-PerCP-Cy5.5,1,100,2\nCD8,0,7,100',
      { params },
    )
    expect(r.ok && r.spec.detectors).toEqual(['BL1-A', 'BL2-A', 'VL5-A'])
    expect(r.ok && r.renamed).toEqual([
      ['LINE-EGFP-A', 'BL1-A'],
      ['CD4-PerCP-Cy5.5', 'BL2-A'],
      ['CD8', 'VL5-A'],
    ])
    expect(r.ok && r.spec.values[1]).toBeCloseTo(0.05)
  })
  it('leaves out a Time row that takes part in no spillover', () => {
    const r = parseMatrixText('Time,BL1-A,BL2-A\n100,0,0\n0,100,5\n0,3,100', { params })
    expect(r.ok && r.spec.detectors).toEqual(['BL1-A', 'BL2-A'])
    expect(r.ok && r.dropped).toEqual(['Time'])
    expect(r.ok && r.spec.values).toEqual([1, 0.05, 0.03, 1])
  })
  it('keeps names it cannot place, and ambiguous ones', () => {
    const r = parseMatrixText('Foo,BL1-A\n100,1\n2,100', { params })
    expect(r.ok && r.spec.detectors).toEqual(['Foo', 'BL1-A'])
    expect(r.ok && r.renamed).toEqual([])
  })
})

describe('a computed row against the instrument matrix', () => {
  it('finds the cell that departs most, beyond 3 points', () => {
    const ref = { detectors: ['A', 'B', 'C'], values: [1, 0.1, 0.02, 0, 1, 0, 0, 0, 1] }
    const got = { detectors: ['A', 'B', 'C'], values: [1, 0.15, 0.03, 0, 1, 0.01, 0, 0, 1] }
    expect(rowDeparture(got, ref, 'A')).toEqual({ to: 'B', got: 0.15, ref: 0.1 })
    expect(rowDeparture(got, ref, 'B')).toBeNull()
    expect(instrumentMatrix([{ spillover: ref }, { spillover: identity(['A', 'B', 'C']) }])).toBe(
      ref,
    )
  })
})
