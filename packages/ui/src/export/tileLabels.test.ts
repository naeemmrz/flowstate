import { makeMapper, nameSigns } from '@flowstate/plot-engine'
import { describe, expect, it } from 'vitest'
import { placeGateLabels, textWidth } from './tile'

describe('gate labels on layout pages', () => {
  const names = { UL: 'CD3- CD4+', UR: 'CD3+ CD4+', LR: 'CD3+ CD4-', LL: 'CD3- CD4-' }
  const quads = (['UL', 'UR', 'LR', 'LL'] as const).map((q) => ({
    id: q,
    name: names[q],
    shape: {
      kind: 'rect' as const,
      x: (q.endsWith('L') ? [null, 50] : [50, null]) as [number | null, number | null],
      y: (q.startsWith('U') ? [50, null] : [null, 50]) as [number | null, number | null],
    },
    text: `${names[q]}  12.5%`,
  }))

  it('keeps every quadrant sign, or in a quadrant too narrow for any name the percentage alone', () => {
    for (const w of [200, 120, 90, 70, 50]) {
      const m = makeMapper({ x: 40, y: 20, w, h: 120 }, [0, 100], [0, 100])
      const placed = placeGateLabels(m, quads, 10)
      // the name, on however many lines it takes (one marker a line in a narrow quadrant)
      const shown = placed.map((l) =>
        l.lines
          .map((x) => x.replace(/\s*[\d.]+%$/, ''))
          .filter(Boolean)
          .join(' '),
      )
      const named = shown.filter(Boolean)
      for (const [i, l] of placed.entries()) {
        if (!shown[i]) {
          // never over the split line, the full name as its tooltip
          expect(l.lines).toHaveLength(1)
          expect(l.title).toBe(quads.find((q) => q.id === l.id)?.text)
          continue
        }
        expect(nameSigns(shown[i] as string).map((s) => s.sign)).toEqual(
          nameSigns(names[l.id as keyof typeof names]).map((s) => s.sign),
        )
      }
      expect(new Set(named).size).toBe(named.length)
      if (w >= 90) expect(named).toHaveLength(4)
    }
  })

  it('shortens a long gate name only to the stretch free of other gates', () => {
    const m = makeMapper({ x: 40, y: 20, w: 300, h: 200 }, [0, 100], [0, 100])
    const name = 'CD3+ CD4+ helper T cells activated memory subset'
    const rect = (x: [number, number]) => ({
      kind: 'rect' as const,
      x,
      y: [20, 60] as [number, number],
    })
    const gate = { id: 'g', name, shape: rect([40, 70]), text: `${name}  16.1%` }
    // alone on the plot, the name is not cut: nothing else is drawn beside it
    const [alone] = placeGateLabels(m, [gate], 8)
    expect(alone?.text).toBe(`${name}  16.1%`)
    // a gate to its right: the label stops short of it
    const next = { id: 'h', name: 'B', shape: rect([75, 95]), text: 'B  2.0%' }
    const placed = placeGateLabels(m, [gate, next], 8)
    const l = placed.find((p) => p.id === 'g')
    // the whole name above its percentage when that fits, else shortened on one line
    if (l?.lines.length === 2) expect(l.lines).toEqual([name, '16.1%'])
    else {
      expect(l?.text).toContain('…')
      expect(l?.text.endsWith('  16.1%')).toBe(true)
    }
    const right = (l?.x ?? 0) + (l?.w ?? 0) / 2
    expect(right).toBeLessThanOrEqual(m.px(75))
  })

  it('a cut label by a narrow gate at the edge goes whole, word by word, above its percentage', () => {
    const m = makeMapper({ x: 40, y: 20, w: 120, h: 100 }, [0, 100], [0, 100])
    const rect = (x: [number, number]) => ({
      kind: 'rect' as const,
      x,
      y: [40, 90] as [number, number],
    })
    const gates = [
      { id: 'a', name: 'CD25+ CD127-', shape: rect([5, 70]), text: 'CD25+ CD127-  90.8%' },
      { id: 'b', name: 'CD25+ CD127int', shape: rect([72, 78]), text: 'CD25+ CD127int  1.97%' },
    ]
    const l = placeGateLabels(m, gates, 8).find((p) => p.id === 'b')
    expect(l?.lines.join(' ')).toMatch(/^CD25\+ CD127int( | .* )?1\.97%$|^CD25\+ CD127int 1\.97%$/)
  })

  it('keeps a short signed name whole on a narrow gate when there is room', () => {
    const m = makeMapper({ x: 40, y: 20, w: 300, h: 200 }, [0, 100], [0, 100])
    const gate = {
      id: 'g',
      name: 'CD25+ CD127-',
      shape: {
        kind: 'rect' as const,
        x: [80, 86] as [number, number],
        y: [5, 40] as [number, number],
      },
      text: 'CD25+ CD127-  8.19%',
    }
    const [l] = placeGateLabels(m, [gate], 8)
    expect(l?.text).toBe('CD25+ CD127-  8.19%')
  })

  it('keeps quadrant labels in the plot corners unless they would cover the dense core', () => {
    const m = makeMapper({ x: 40, y: 20, w: 200, h: 160 }, [0, 100], [0, 100])
    const nx = 20
    // a few events in the lower-right corner, the core well inside the quadrant
    const counts = new Float32Array(nx * nx)
    for (let j = 0; j < 3; j++) for (let i = 15; i < 20; i++) counts[j * nx + i] = 5
    for (let j = 3; j < 8; j++) for (let i = 13; i < 17; i++) counts[j * nx + i] = 100
    const placed = placeGateLabels(m, quads, 8, { counts, nx, ny: nx })
    const lr = placed.find((l) => l.id === 'LR')
    expect(lr?.anchor).toBe('end')
    expect(lr?.x).toBeGreaterThan(m.px(90))
    // a label moved beside a split line keeps clear of it
    const core = new Float32Array(nx * nx)
    for (let j = 0; j < 10; j++) for (let i = 15; i < 20; i++) core[j * nx + i] = 100
    const moved = placeGateLabels(m, quads, 8, { counts: core, nx, ny: nx }).find(
      (l) => l.id === 'LR',
    )
    expect(moved?.anchor).toBe('start')
    expect(moved?.x).toBeGreaterThanOrEqual(m.px(50) + 6)
  })
})
