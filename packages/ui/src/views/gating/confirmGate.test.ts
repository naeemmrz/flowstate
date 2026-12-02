import { describe, expect, it } from 'vitest'
import { gateUsesText } from './confirmGate'

describe('what a gate delete would leave without its population', () => {
  const doc = {
    tables: {
      t: {
        id: 't',
        columns: [
          { id: 'c1', population: 'g' },
          { id: 'c2', population: null },
        ],
      },
      u: { id: 'u', columns: [{ id: 'c3', population: 'h' }] },
    },
    charts: { k: { id: 'k', tableId: 't', columnIds: ['c1'] } },
    layouts: {
      l: {
        pages: [
          {
            items: [
              { kind: 'plot', population: 'g' },
              { kind: 'table', populations: [null, 'g'] },
            ],
          },
          { items: [{ kind: 'overlay', series: [{ population: 'g' }] }, { kind: 'text' }] },
        ],
      },
    },
  } as never
  it('counts the tables, charts and layout items using it', () => {
    expect(gateUsesText(doc, new Set(['g']), 'CD4+')).toBe(
      'CD4+ is used by 1 table, 1 chart and 3 layout items; they will show it as missing.',
    )
    expect(gateUsesText(doc, new Set(['h']), 'CD8+')).toBe(
      'CD8+ is used by 1 table; they will show it as missing.',
    )
  })
  it('says nothing when nothing uses it', () => {
    expect(gateUsesText(doc, new Set(['z']), 'Other')).toBe('')
  })
})
