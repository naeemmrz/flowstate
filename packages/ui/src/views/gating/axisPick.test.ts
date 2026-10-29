import { describe, expect, it } from 'vitest'
import { matchRank } from './AxisControl'

const p = (name: string, stain?: string) => ({ name, ...(stain ? { stain } : {}) })
const best = (list: ReturnType<typeof p>[], t: string) =>
  [...list].sort((a, b) => matchRank(a, t) - matchRank(b, t))[0]?.name

describe('parameter picker ranking', () => {
  it('prefers a whole word over a longer marker that starts with it', () => {
    const mass = [p('CD45(In115)Dd', 'CD45'), p('CD4(Nd145)Dd', 'CD4'), p('CD7(Yb176)Dd', 'CD7')]
    expect(best(mass, 'cd4')).toBe('CD4(Nd145)Dd')
    expect(best(mass, 'cd45')).toBe('CD45(In115)Dd')
    const fluor = [p('CD45RA BV605-A'), p('CD4 PE-Cy7 FLR-A'), p('CD8 PerCP-Cy55 FLR-A')]
    expect(best(fluor, 'cd4')).toBe('CD4 PE-Cy7 FLR-A')
  })
  it('ranks an exact name or marker first and keeps prefix before substring', () => {
    expect(matchRank(p('FSC-A'), 'fsc-a')).toBe(0)
    expect(matchRank(p('B2-A', 'CD3'), 'cd3')).toBe(0)
    expect(matchRank(p('FSC-A'), 'fsc')).toBe(1)
    expect(matchRank(p('IFNg APC FLR-A'), 'ifn')).toBe(2)
    expect(matchRank(p('IFNg APC FLR-A'), 'pc')).toBe(3)
  })
})
