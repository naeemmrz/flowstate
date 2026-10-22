import { describe, expect, it } from 'vitest'
import { safeFile, safeFileName, safeFullName } from './filename'

describe('safeFileName', () => {
  it('replaces unsafe characters, collapses runs and trims', () => {
    expect(safeFileName('a/b\\c:d*e?f"g<h>i|j%k')).toBe('a_b_c_d_e_f_g_h_i_j_k')
    expect(safeFileName('  CD3+ // T:cells  ')).toBe('CD3+ _ T_cells')
    expect(safeFileName('% of parent')).toBe('of parent')
    expect(safeFileName('x\u0000\u001fy')).toBe('x_y')
    expect(safeFileName('...hidden. ')).toBe('hidden')
  })
  it('keeps unicode letters and single spaces', () => {
    expect(safeFileName('Zellen  αβ  Ünïcode 細胞')).toBe('Zellen αβ Ünïcode 細胞')
  })
  it('falls back for empty and reserved names', () => {
    expect(safeFileName('///')).toBe('export')
    expect(safeFileName('', 'page')).toBe('page')
    expect(safeFileName('CON')).toBe('export')
  })
  it('limits the length', () => {
    expect(safeFileName('x'.repeat(500)).length).toBeLessThanOrEqual(120)
  })
  it('builds full names keeping the extension', () => {
    expect(safeFile('S1 / Live: CD3+', 'fcs')).toBe('S1 _ Live_ CD3+.fcs')
    expect(safeFullName('a%b/c.csv')).toBe('a_b_c.csv')
    expect(safeFullName('Lymph CD3.flowstate-gating.json')).toBe('Lymph CD3.flowstate-gating.json')
    expect(safeFullName('qc_report_demo_pbmc.csv')).toBe('qc_report_demo_pbmc.csv')
  })
})
