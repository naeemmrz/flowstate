import { describe, expect, it } from 'vitest'
import {
  clearOfHandles,
  fitLabel,
  freeSpot,
  freeWidth,
  labelAnchor,
  labelWidth,
  makeMapper,
  markerSigned,
  nameSigns,
  shortenDistinct,
  shortenMiddle,
  shortenSigned,
  textUnits,
} from './index'

describe('gate labels', () => {
  it('shortens long names in the middle and keeps the percentage whole', () => {
    expect(shortenMiddle('CD3+ CD4+', 12)).toBe('CD3+ CD4+')
    expect(shortenMiddle('CD3+ CD4+ Very Long Population Name', 16)).toBe('CD3+ CD…ion Name')
    expect(shortenMiddle('CD3+ CD4+ Very Long Population Name', 16)).toHaveLength(16)
    const long = 'CD3+ CD4+ Very Long Population Name For Truncation Test'
    const fitted = fitLabel(long, '23.8%', 140)
    expect(fitted).toContain('…')
    expect(labelWidth(`${fitted}  23.8%`)).toBeLessThanOrEqual(140 + 2 * 6.6)
    // never below the minimum, however narrow the gate; a signed name keeps its signs
    expect(fitLabel('Lymphocytes of the blood sample', '23.8%', 10)).toHaveLength(12)
    expect(fitLabel(long, '23.8%', 10)).toBe('3+ 4+ …')
    // a name that fits is left alone
    expect(fitLabel('Lymphocytes', '45.0%', 200)).toBe('Lymphocytes')
  })

  it('measures the room beside quadrant lines', () => {
    const vline: [[number, number], [number, number]] = [
      [200, 0],
      [200, 300],
    ]
    const hline: [[number, number], [number, number]] = [
      [0, 150],
      [400, 150],
    ]
    const band = { y0: 10, y1: 24 }
    // from the left edge rightwards: up to the vertical line less the gap
    expect(freeWidth(band, 6, 1, [vline, hline], 400)).toBe(188)
    // from the right edge leftwards
    expect(freeWidth(band, 394, -1, [vline, hline], 400)).toBe(188)
    // a tilted line crossing the band limits it where it crosses
    const tilted: [[number, number], [number, number]] = [
      [200, 150],
      [50, 0],
    ]
    expect(freeWidth(band, 6, 1, [tilted], 400)).toBeLessThan(60)
    // a line through the band at the start leaves no room
    expect(freeWidth({ y0: 140, y1: 160 }, 6, 1, [hline], 400)).toBe(0)
    // nothing in the way: the whole limit
    expect(freeWidth(band, 6, 1, [], 400)).toBe(400)
  })

  it('moves a label off the handles it covers', () => {
    const box = { id: 'a', x: 100, y: 20, w: 60, h: 14 }
    expect(clearOfHandles(box, [[100, 60]], 6)).toBe(0)
    // a handle under the label: the label goes below it
    const down = clearOfHandles(box, [[100, 20]], 6, 0, 300)
    expect(down).toBeGreaterThan(6 + 7)
    // and above it when below would leave the plot
    const up = clearOfHandles({ ...box, y: 290 }, [[100, 290]], 6, 0, 300)
    expect(up).toBeLessThan(0)
    // a handle beside the label (outside its width) does not move it
    expect(clearOfHandles(box, [[140, 20]], 6)).toBe(0)
  })

  it('labels a gate at the top of the frame inside its top edge', () => {
    const m = makeMapper({ x: 50, y: 10, w: 400, h: 300 }, [0, 1], [0, 1])
    const low = labelAnchor({ kind: 'rect', x: [0.2, 0.6], y: [0.2, 0.6] }, m)
    expect(low?.[1]).toBeCloseTo(m.py(0.6) - 6)
    const top = labelAnchor({ kind: 'rect', x: [0.2, 0.6], y: [0.5, 1] }, m)
    expect(top?.[1]).toBeCloseTo(m.py(1) + 18)
  })

  it('never shortens away a + or − sign', () => {
    const signs = (t: string) => nameSigns(t).map((x) => x.sign)
    const names = ['CD3+ CD4+', 'CD3- CD4+', 'CD3+ CD4-', 'CD3- CD4-']
    for (const max of [9, 8, 7, 6, 5, 3, 1]) {
      const out = names.map((n) => shortenSigned(n, (t) => t.length <= max))
      // every sign stays, so the four quadrants stay apart
      for (const [i, o] of out.entries()) expect(signs(o)).toEqual(signs(names[i] as string))
      expect(new Set(out).size).toBe(4)
    }
    // "…3+" is no narrower than "CD3+": straight to the signs
    expect(shortenSigned('CD3+ CD4-', (t) => t.length <= 7)).toBe('3+ 4-')
    expect(shortenSigned('CD3+ CD4-', (t) => t.length <= 5)).toBe('3+ 4-')
    // the end of a long marker tells it apart, never with its number split ("…5RA" hides the 4)
    expect(shortenSigned('CD45RA+ CD45RO-', (t) => t.length <= 12)).toBe('…RA+ …RO-')
    // "CD127" never becomes "…27" (CD27 is another marker); the last resort keeps the numbers
    expect(shortenSigned('CD25+ CD127-', (t) => t.length <= 10)).toBe('25+ 127-')
    expect(shortenSigned('CD25+ CD127-', (t) => t.length <= 11)).not.toContain('…27')
    // a long name keeps its markers and drops the words
    const rect = 'CD3+ CD4+ helper T cells activated memory subset'
    expect(shortenSigned(rect, (t) => t.length <= 22)).toBe('CD3+ CD4+ …mory subset')
    expect(shortenSigned(rect, (t) => t.length <= 12)).toBe('CD3+ CD4+ …')
    // a name without signs is cut in the middle as before
    expect(shortenSigned('Double negative cells', (t) => t.length <= 12)).toBe(
      shortenMiddle('Double negative cells', 12),
    )
    // a hyphen inside a name is not a sign
    expect(signs('HLA-DR+ CD45-RA')).toEqual(['+'])
  })

  it('fits a label to its gate', () => {
    const name = 'CD3+ CD4+ helper T cells activated memory subset'
    for (const w of [120, 200, 300]) {
      const t = fitLabel(name, '16.1%', w, 5)
      expect(labelWidth(`${t}  16.1%`)).toBeLessThanOrEqual(w)
      expect(signs2(t)).toBe(2)
    }
    // narrower still: the signs stay even though the label is then a little wider
    expect(fitLabel(name, '16.1%', 40, 5)).toBe('3+ 4+ …')
    // a few letters at least, however narrow
    expect(fitLabel('Lymphocytes', '45.0%', 10, 5)).toBe('Ly…es')
  })

  it("never shortens a name into another population's name", () => {
    const rect = 'CD3+ CD4+ helper T cells activated memory subset'
    // dropped words always leave an ellipsis, so it never reads as the quadrant "CD3+ CD4+"
    for (const max of [30, 20, 14, 12, 10, 8, 6, 4]) {
      const t = shortenSigned(rect, (s) => s.length <= max)
      expect(t).toContain('…')
      expect(['CD3+ CD4+', '3+ 4+', 'CD3+ CD4-']).not.toContain(t)
    }
    // two names that shorten alike: the second keeps more of itself
    const fits = (s: string) => s.length <= 16
    const a = shortenSigned('CD3+ CD4+ naive cells', fits)
    const taken = (s: string) => s === a
    const b = shortenDistinct('CD3+ CD4+ memory cells', fits, taken)
    expect(b).not.toBe(a)
    expect(b).toContain('…')
    // nothing free fits the room: a little more of the name, never the whole long name
    const narrow = (s: string) => s.length <= 4
    const first = shortenSigned('CD3+ CD4+ helper T cells activated memory subset', narrow)
    const second = shortenDistinct(
      'CD3+ CD4+ helper T cells resting naive subset',
      narrow,
      (s) => s === first,
    )
    expect(second).not.toBe(first)
    expect(second).toContain('…')
    expect(second.length).toBeLessThan(first.length + 6)
    // nothing shorter is free: the name stays whole
    expect(
      shortenDistinct(
        'CD3+ CD4+ x',
        (s) => s.length <= 3,
        () => true,
      ),
    ).toBe('CD3+ CD4+ x')
    // on the plot, the label of a long name is never the text of a quadrant beside it
    const quad = 'CD3+ CD4+'
    const t = fitLabel(rect, '4.76%', 110, 5, (s) => s === quad)
    expect(t).not.toBe(quad)
    expect(t).toContain('…')
  })

  it('makes no shortening that saves no room', () => {
    expect(shortenSigned('Gate 1', () => false)).toBe('Gate 1')
    expect(shortenSigned('CD3-', (s) => s.length <= 3)).toBe('3-')
    expect(shortenSigned('CD3-', () => false)).toBe('3-')
    // a cut hides three characters or more
    for (const n of ['Lymphocytes', 'Gate 12', 'Singlets']) {
      for (let max = 2; max < n.length; max++) {
        const t = shortenSigned(n, (s) => s.length <= max)
        expect(textUnits(t) < textUnits(n) || t === n).toBe(true)
      }
    }
    expect(labelWidth('…3+')).toBe(labelWidth('CD3+'))
  })

  it('moves a label to the nearest clear spot', () => {
    const box = { id: 'a', x: 100, y: 20, w: 80, h: 12 }
    // a selected gate's vertical edge through the label: below the gate
    const edge: [[number, number], [number, number]] = [
      [120, 0],
      [120, 60],
    ]
    const dy = freeSpot(box, { segments: [edge] }, 0, 300)
    expect(box.y + dy - box.h / 2).toBeGreaterThanOrEqual(60)
    // another label: just past it
    const other = { id: 'b', x: 110, y: 22, w: 80, h: 12 }
    const d2 = freeSpot(box, { boxes: [other] }, 0, 300)
    expect(Math.abs(box.y + d2 - other.y)).toBeGreaterThanOrEqual(12)
    expect(Math.abs(d2)).toBeLessThanOrEqual(16)
    // clear already, or nowhere clear: stays
    expect(freeSpot(box, { boxes: [{ ...other, y: 200 }] }, 0, 300)).toBe(0)
    expect(
      freeSpot(
        box,
        {
          segments: [
            [
              [120, 0],
              [120, 300],
            ],
          ],
        },
        0,
        300,
      ),
    ).toBe(0)
    // a soft line (another gate's edge) is avoided when a spot is near, crossed when none is
    const across: [[number, number], [number, number]] = [
      [0, 20],
      [300, 20],
    ]
    const d3 = freeSpot(box, { soft: [across] }, 0, 300)
    expect(d3).not.toBe(0)
    expect(Math.abs(d3)).toBeLessThanOrEqual(16)
    const wall: [[number, number], [number, number]] = [
      [110, 0],
      [110, 300],
    ]
    expect(freeSpot(box, { soft: [wall] }, 0, 300)).toBe(0)
    // but it still leaves another label it would sit on
    const d4 = freeSpot(box, { soft: [wall], boxes: [other] }, 0, 300)
    expect(Math.abs(box.y + d4 - other.y)).toBeGreaterThanOrEqual(12)
  })
})

const signs2 = (t: string) => nameSigns(t).length

describe('stain names in signed labels', () => {
  it('reduces each signed stain to its marker', () => {
    expect(markerSigned('Helios-PE-A− FoxP3-Alexa Fluor™ 647-A+')).toBe('Helios− FoxP3+')
    expect(markerSigned('CD25+ CD127-')).toBe('CD25+ CD127-')
    expect(markerSigned('HLA-DR-PE+ T cells')).toBe('HLA-DR+ T cells')
  })
  it('shortens a quadrant of stain names to its markers, never to the channel suffix', () => {
    const q = 'Helios-PE-A− FoxP3-Alexa Fluor™ 647-A+'
    expect(shortenSigned(q, (s) => s.length <= 16)).toBe('Helios− FoxP3+')
    expect(shortenSigned(q, (s) => s.length <= 10)).not.toContain('A−')
  })
  it('keeps the start of named markers: never "s− 3+"', () => {
    const q = 'Helios− FoxP3+'
    const forms = [14, 12, 10, 9, 8, 6, 1].map((n) => shortenSigned(q, (s) => textUnits(s) <= n))
    for (const f of forms) {
      expect(f).toMatch(/^Hel/)
      expect(f).toMatch(/Fox/)
    }
    expect(forms.at(-1)).toBe('Hel− Fox+')
    expect(shortenSigned('CD45RA+ CD45RO-', () => false)).toBe('45RA+ 45RO-')
  })
})
