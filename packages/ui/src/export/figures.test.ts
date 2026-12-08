import { makeMapper } from '@flowstate/plot-engine'
import { DEFAULT_LAYOUT_STYLE, type LayoutItem, type SampleDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import { problemsHeading, safeName, svgInPoints } from './batch'
import { defaultWidthMm, figureOf } from './charts'
import { populationItemFor, TEXT_TOKENS, unknownTokens } from './render'
import { mapItemParams, stainParam } from './resolve'
import {
  axesSvg,
  fitAxisLabel,
  fitGateText,
  fitTitle,
  middleEllipsis,
  plotBoxOf,
  textWidth,
  titleFit,
  titleFontSize,
} from './tile'

describe('layout SVG in physical units', () => {
  it('sizes the page in points and keeps the viewBox', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="842" height="595.28" viewBox="0 0 842 595.28"><rect width="842" height="595.28"/></svg>'
    const out = svgInPoints(svg)
    expect(out).toContain('width="842pt" height="595.28pt" viewBox="0 0 842 595.28"')
    // only the root element changes
    expect(out).toContain('<rect width="842" height="595.28"/>')
  })
})

describe('gate labels keep their percentage', () => {
  it('shortens the name keeping its start, never the number', () => {
    const t = 'CD8 CD107a+ granule release  2.02%'
    const max = textWidth('CD8 CD1  2.02%', 8) + 6
    const out = fitGateText(t, 'CD8 CD107a+ granule release', 8, max)
    expect(out.endsWith('  2.02%')).toBe(true)
    expect(out).toContain('…')
    // never "…7a+ …": a cut that leaves the start reads as the population it is
    expect(out.startsWith('CD8')).toBe(true)
    expect(textWidth(out, 8)).toBeLessThanOrEqual(max)
  })
  it('keeps the signs of a gate named by markers ("CD25+ CD127-" never "CD…7-")', () => {
    const t = 'CD25+ CD127-  7.91%'
    const out = fitGateText(t, 'CD25+ CD127-', 8, textWidth('CD25+ CD1  7.91%', 8))
    expect(out).not.toBe('CD…7-  7.91%')
    expect(out.endsWith('7.91%')).toBe(true)
  })
  it('falls back to the percentage alone when no name fits', () => {
    expect(fitGateText('Lymphocytes  89.7%', 'Lymphocytes', 8, textWidth('89.7%', 8) + 2)).toBe(
      '89.7%',
    )
  })
  it('leaves a label that fits alone', () => {
    expect(fitGateText('CD4 T  12.5%', 'CD4 T', 8, 500)).toBe('CD4 T  12.5%')
  })
  it('cuts in the middle', () => {
    const s = middleEllipsis('PBMC8_30min_patient1_BCR-XL', 8, textWidth('PBMC8_…BCR-XL', 8))
    expect(s.startsWith('PBMC8')).toBe(true)
    expect(s.endsWith('XL')).toBe(true)
    expect(s).toContain('…')
  })
})

describe('text tokens', () => {
  it('lists every token and flags unknown ones', () => {
    expect(TEXT_TOKENS).toContain('{population}')
    expect(unknownTokens('{sample} {population} {samp} {date} {Group}')).toEqual([
      '{samp}',
      '{Group}',
    ])
  })
  it('{population} follows the nearest plot', () => {
    const plot = (id: string, x: number, y: number) =>
      ({ id, kind: 'plot', x, y, w: 100, h: 100, population: id }) as unknown as LayoutItem
    const text = { id: 't', kind: 'text', x: 300, y: 0, w: 100, h: 20 } as unknown as LayoutItem
    expect(populationItemFor([plot('a', 0, 0), plot('b', 300, 40), text], text)?.id).toBe('b')
    expect(populationItemFor([text], text)).toBeUndefined()
  })
})

describe('overlays match parameters by stain name', () => {
  const smp = (id: string, params: { name: string; stain?: string }[]) =>
    ({ id, name: id, params }) as unknown as SampleDoc
  const pbmc = smp('a', [{ name: 'CD3' }, { name: 'FSC-A' }])
  const comp = smp('b', [{ name: 'PE-Cy7-A', stain: 'CD3' }, { name: 'FSC-A' }])
  const two = smp('c', [
    { name: 'PE-A', stain: 'CD3' },
    { name: 'APC-A', stain: 'CD3' },
  ])
  const doc = { samples: { a: pbmc, b: comp, c: two }, sampleOrder: ['a', 'b', 'c'] }
  it('reads the one channel with that stain', () => {
    expect(stainParam(doc, comp, 'CD3')).toBe('PE-Cy7-A')
    expect(stainParam(doc, pbmc, 'CD3')).toBe('CD3')
  })
  it('does not guess when the stain is on several channels', () => {
    expect(stainParam(doc, two, 'CD3')).toBeUndefined()
  })
  it('keeps matched series and names the left-out samples', () => {
    const dim = { param: 'CD3', transform: { type: 'linear' } }
    const ov = {
      id: 'o',
      kind: 'overlay',
      x: 0,
      y: 0,
      w: 100,
      h: 100,
      x_dim: dim,
      xRange: null,
      title: null,
      series: ['a', 'b', 'c'].map((s) => ({ sample: s, population: null, color: '#000' })),
    } as unknown as LayoutItem
    const r = mapItemParams(doc, ov, 'a')
    expect(r.item.kind === 'overlay' && r.item.series.map((s) => s.sample)).toEqual(['a', 'b'])
    expect(r.missing).toEqual(["c has no parameter 'CD3' (left out of the overlay)"])
  })
})

describe('export names and summary', () => {
  it('file-name parts use underscores', () => {
    expect(safeName('All samples strategy')).toBe('All_samples_strategy')
  })
  it('the summary heading says what is wrong', () => {
    const p = (missing: string, skipped?: boolean) => ({
      sample: 's',
      page: 1,
      missing: [missing],
      ...(skipped ? { skipped } : {}),
    })
    expect(
      problemsHeading([p("x has no parameter 'CD3'; map it"), p("y has no parameter 'CD4'")]),
    ).toBe('2 pages: samples without the plotted parameters')
    expect(problemsHeading([p('No population /Cells in group B')])).toBe(
      '1 page: samples without the plotted populations',
    )
    expect(problemsHeading([p("x has no parameter 'CD3'", true)])).toBe(
      '1 page: samples without the plotted parameters; 1 left out',
    )
  })
})

describe('chart figure width', () => {
  it('grows with side-by-side panels unless set', () => {
    expect(defaultWidthMm({ columnIds: ['a'] })).toBe(90)
    expect(defaultWidthMm({ columnIds: ['a', 'b'] })).toBe(140)
    expect(defaultWidthMm({ columnIds: ['a', 'b', 'c', 'd'] })).toBe(180)
    expect(defaultWidthMm({ columnIds: ['a', 'b'], layout: 'grouped' })).toBe(90)
    expect(figureOf({ columnIds: ['a', 'b'], widthMm: 100 }).widthMm).toBe(100)
    expect(figureOf({ columnIds: ['a', 'b'] }).widthMm).toBe(140)
  })
})

describe('plot titles that name their sample', () => {
  it('lose the middle of the sample name before the count', () => {
    const t = '240611_EXP07_TcellsPanelA_D07_PBMC12_WT · Lymphocyte · n=136,078'
    const svg = fitTitle(0, 0, t, 8, textWidth('PBMC12_WT · Lymphocyte · n=136,078', 8, true))
    const shown = /<\/title>([^<]*)/.exec(svg)?.[1] ?? ''
    expect(shown).toContain('n=136,078')
    expect(shown).toContain('…')
    expect(shown).toContain('Lymphocyte')
    expect(shown).toMatch(/^…\S*_WT · /)
  })
  it('never cut a short population or a quadrant to a stub', () => {
    const shown = (t: string, w: number) =>
      /<\/title>([^<]*)/.exec(fitTitle(0, 0, t, 10, w))?.[1] ?? fitTitle(0, 0, t, 10, w)
    const w = textWidth('PBMC13_LINEA2 · Live · n=3,776', 10, true) * 0.75
    const live = shown('PBMC13_LINEA2 · Live · n=3,776', w)
    expect(live).toContain('Live')
    // two quadrants of one sample never read alike
    const q1 = shown('PBMC12_LINEB025 · Helios-PE-A+ FoxP3-Alexa Fluor™ 647-A− · n=293', 150)
    const q2 = shown('PBMC12_LINEB025 · Helios-PE-A− FoxP3-Alexa Fluor™ 647-A− · n=123', 150)
    expect(q1).not.toBe(q2)
    expect(q1).toMatch(/Hel\S*\+/)
    expect(q2).toMatch(/Hel\S*−/)
  })
  it('cut the sample between words, never inside one', () => {
    const shownAt = (t: string, w: number) => /<\/title>([^<]*)/.exec(fitTitle(0, 0, t, 10, w))?.[1]
    const t = 'PBMC12_LINEB025 · CD25+ CD127- · n=592'
    for (let w = 80; w < textWidth(t, 10, true) * 0.65; w += 4) {
      const s = shownAt(t, w)
      if (!s) continue
      const sample = s.split(' · ')[0] as string
      expect(['PBMC12_LINEB025', '…LINEB025']).toContain(sample)
    }
    // a name of one long word is still cut inside it, as it has nowhere else to be cut
    const one = shownAt('AVeryLongSampleNameWithoutBreaks · Live · n=10', 120) ?? ''
    expect(one).toMatch(/^…\S+ · Live · n=10$/)
  })
  it('in a row share one size: the smallest any title of the row needs', () => {
    const short = 'PBMC12_WT · Live · n=10'
    const long = 'PBMC14_LINEA2 · CD25+ CD127- · n=1,147'
    const w = textWidth(long, 10, true) * 0.9
    const row = Math.min(titleFontSize(short, 10, w), titleFontSize(long, 10, w))
    expect(titleFontSize(short, 10, w)).toBe(10)
    expect(row).toBeLessThan(10)
    const size = (svg: string) => Number(/font-size="([\d.]+)"/.exec(svg)?.[1])
    expect(size(fitTitle(0, 0, short, 10, w, row))).toBe(size(fitTitle(0, 0, long, 10, w, row)))
    // never larger than its own fit, should the row's guess fall short
    expect(size(fitTitle(0, 0, long, 10, w, 10))).toBeLessThan(10)
  })
  it('stay on one line when they fit whole there, a little smaller', () => {
    // the owner's 183 pt layout plots: 135 pt of title room at 10 pt
    const fit = titleFit('PBMC15_WT · Lymphocyte · n=155,248', 10, 135)
    expect(fit.lines).toBe(1)
    expect(fit.size).toBeGreaterThanOrEqual(6.5)
  })
  it('on a small plot go on two lines, keeping the donor and the count', () => {
    // a 113 pt plot of a 5-sample comparison page (round 24): 75 pt of title room
    const t = 'PBMC12_LINEB025 · Helios-PE-A+ FoxP3-Alexa Fluor™ 647-A− · n=293'
    const fit = titleFit(t, 10, 75)
    expect(fit.lines).toBe(2)
    const svg = fitTitle(0, 0, t, 10, 75, fit.size, fit.lines)
    const lines = [...svg.matchAll(/<text[^>]*>(?:<title>[^<]*<\/title>)?([^<]*)/g)].map(
      (m) => m[1],
    )
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe('PBMC12_LINEB025')
    expect(lines[1]).toMatch(/· n=293$/)
    expect(lines[1]).toMatch(/^Hel\S*\+ Fox\S*−/)
  })
  it('never cut the count, even on one line', () => {
    const t = 'PBMC12_LINEB025 · Helios-PE-A+ FoxP3-Alexa Fluor™ 647-A− · n=293'
    for (const w of [60, 80, 100, 140]) {
      const shown = /<\/title>([^<]*)/.exec(fitTitle(0, 0, t, 10, w))?.[1] ?? ''
      expect(shown).toMatch(/n=293$/)
    }
  })
  it('keep the donor and condition: the population gives way before the sample', () => {
    const t = 'PBMC13_LINEB025 · Helios-PE-A+ FoxP3-Alexa Fluor™ 647-A− · n=293'
    const svg = fitTitle(0, 0, t, 10, textWidth('PBMC13_LINEB025 · Helios+ Fo… · n=293', 8.5, true))
    const shown = /<\/title>([^<]*)/.exec(svg)?.[1] ?? ''
    expect(shown).toContain('13_LINEB025')
    expect(shown).toContain('n=293')
    expect(shown).toMatch(/Hel/)
  })
})

describe('axis titles', () => {
  it('shorten to the marker, never running past their plot', () => {
    const label = 'RL1-A · FoxP3-Alexa Fluor™ 647-A'
    expect(fitAxisLabel(label, 8, 400)).toBe(label)
    const mid = fitAxisLabel(label, 8, textWidth('RL1-A · FoxP3', 8) + 1)
    expect(mid).toBe('RL1-A · FoxP3')
    expect(fitAxisLabel(label, 8, textWidth('FoxP3', 8) + 1)).toBe('FoxP3')
    for (const w of [20, 40, 60, 90])
      expect(textWidth(fitAxisLabel(label, 8, w), 8)).toBeLessThanOrEqual(w)
  })
  it('read the same on tiles of one size, whatever their plot titles take', () => {
    const y = {
      range: [0, 1] as [number, number],
      ticks: [],
      label: 'RL1-A · FoxP3-Alexa Fluor™ 647-A',
    }
    const x = { range: [0, 1] as [number, number], ticks: [], label: 'YL1-A · Helios-PE-A' }
    const shown = (lines: 1 | 2) => {
      const m = makeMapper(plotBoxOf(183, 166, DEFAULT_LAYOUT_STYLE, true, lines), [0, 1], [0, 1])
      const svg = axesSvg(m, x, y, DEFAULT_LAYOUT_STYLE, { w: 183, h: 166 })
      return [...svg.matchAll(/<text[^>]*>(?:<title>[^<]*<\/title>)?([^<]*)/g)].map((t) => t[1])
    }
    expect(shown(1)).toEqual(shown(2))
    expect(shown(1)).toContain('RL1-A · FoxP3-Alexa Fluor™ 647-A')
  })
})
