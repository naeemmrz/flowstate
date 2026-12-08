import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import zlib, { constants } from 'node:zlib'
import { expect, type Page, test } from '@playwright/test'

/** Clinical workflow: default counts table, LIMS CSV, one PDF per sample, preset default, Enter on the tree. */

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

async function loadDemo(page: Page, files: string[]) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  const buffer = readFileSync(DEMO)
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles(files.map((name) => ({ name, mimeType: 'application/octet-stream', buffer })))
  await expect(page.getByText(files[0]?.replace('.fcs', '') ?? '').first()).toBeVisible({
    timeout: 30_000,
  })
}

async function drawGate(page: Page) {
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await page.getByTestId('tool-rect').click()
  const box = await page.getByTestId('gate-hitarea').boundingBox()
  if (!box) throw new Error('plot not rendered')
  const at = (fx: number, fy: number) => ({
    x: box.x + fx * box.width,
    y: box.y + (1 - fy) * box.height,
  })
  const a = at(0.27, 0.1)
  const b = at(0.52, 0.26)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
}

function unzip(buf: Buffer): Record<string, Buffer> {
  const out: Record<string, Buffer> = {}
  let o = 0
  while (buf.readUInt32LE(o) === 0x04034b50) {
    const method = buf.readUInt16LE(o + 8)
    const size = buf.readUInt32LE(o + 18)
    const nameLen = buf.readUInt16LE(o + 26)
    const extra = buf.readUInt16LE(o + 28)
    const name = buf.toString('utf8', o + 30, o + 30 + nameLen)
    const data = buf.subarray(o + 30 + nameLen + extra, o + 30 + nameLen + extra + size)
    out[name] = method === 8 ? zlib.inflateRawSync(data) : Buffer.from(data)
    o += 30 + nameLen + extra + size
  }
  return out
}

/** The text runs of a PDF, decoded through the fonts' ToUnicode maps. */
function pdfTexts(pdf: Buffer): string[] {
  const s = pdf.toString('latin1')
  const streams: string[] = []
  const re = /stream\r?\n/g
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const start = m.index + m[0].length
    const end = s.indexOf('endstream', start)
    if (end < 0) break
    const dict = s.slice(s.lastIndexOf(' obj', m.index), m.index)
    let data = pdf.subarray(start, end)
    if (dict.includes('FlateDecode'))
      try {
        data = zlib.inflateSync(data, { finishFlush: constants.Z_SYNC_FLUSH })
      } catch {
        data = Buffer.alloc(0)
      }
    streams.push(data.toString('latin1'))
    re.lastIndex = end + 'endstream'.length
  }
  const utf16 = (h: string) =>
    String.fromCharCode(...(h.match(/.{4}/g) ?? []).map((x) => Number.parseInt(x, 16)))
  const maps = streams
    .filter((t) => t.includes('begincmap'))
    .map((t) => {
      const map = new Map<number, string>()
      for (const b of t.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
        for (const [, src, dst] of (b[1] ?? '').matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g))
          map.set(Number.parseInt(src ?? '', 16), utf16(dst ?? ''))
      for (const b of t.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
        for (const [, lo, hi, dst] of (b[1] ?? '').matchAll(
          /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g,
        )) {
          const d = Number.parseInt(dst ?? '', 16)
          const l = Number.parseInt(lo ?? '', 16)
          for (let c = l; c <= Number.parseInt(hi ?? '', 16); c++)
            map.set(c, String.fromCharCode(d + c - l))
        }
      return map
    })
  const decode = (h: string) => {
    const codes = (h.match(/.{4}/g) ?? []).map((x) => Number.parseInt(x, 16))
    for (const m of maps)
      if (codes.every((c) => m.has(c))) return codes.map((c) => m.get(c)).join('')
    return '?'
  }
  return streams
    .filter((t) => /\bBT\b/.test(t) && !t.includes('begincmap'))
    .flatMap((t) =>
      [...t.matchAll(/<([0-9a-fA-F]*)>\s*Tj|\[([^\]]*)\]\s*TJ/g)].map((m) =>
        (m[1] !== undefined
          ? [m[1]]
          : [...(m[2] ?? '').matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => x[1] ?? '')
        )
          .map(decode)
          .join(''),
      ),
    )
}

test('default counts table has the promised columns; CSV for LIMS is clean', async ({ page }) => {
  test.setTimeout(120_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await loadDemo(page, ['pt_1.fcs', 'pt_2.fcs'])
  await drawGate(page)
  await page.getByRole('button', { name: 'Tables', exact: true }).click()
  await page.getByRole('button', { name: /Create counts/ }).click()
  const table = page.getByRole('table', { name: /Counts and % parent/ })
  await expect(table.getByRole('columnheader', { name: /Gate 1 · Count/ })).toBeVisible({
    timeout: 30_000,
  })
  await expect(table.getByRole('columnheader', { name: /Gate 1 · % of parent/ })).toBeVisible()
  await expect(table.getByRole('row')).toHaveCount(3)
  await expect(page.getByText(/Computing \d+\/\d+/)).toHaveCount(0, { timeout: 30_000 })

  await page.getByLabel('Decimals').selectOption('1')
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByLabel('Export in another format').selectOption('lims'),
  ])
  expect(dl.suggestedFilename()).toBe('Counts_and_pct_parent_lims.csv')
  const text = readFileSync(await dl.path(), 'utf8')
  expect(text).not.toContain('\r')
  expect(/^[\x20-\x7e\n]*$/.test(text)).toBe(true)
  const lines = text.split('\n')
  // header + two samples + the final newline: no blank or footnote rows
  expect(lines).toHaveLength(4)
  expect(lines[0]).toBe('Sample,All events - Count,Gate 1 - Count,Gate 1 - pct of parent')
  expect(lines[1]).toMatch(/^pt_1,50000,\d+,\d+\.\d$/)
  expect(errors).toEqual([])
})

test('one PDF per sample: a zip with a header block on every page', async ({ page }) => {
  test.setTimeout(180_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await loadDemo(page, ['donor_a.fcs', 'donor_b.fcs'])
  await drawGate(page)
  await page.getByRole('button', { name: 'Layout', exact: true }).click()
  await page.getByTestId('layout-strategy-side').click()
  await page.getByRole('checkbox', { name: /One page per sample \(2\)/ }).check()
  await page.getByTestId('strategy-create').click()
  await expect(page.getByTestId('layout-page-thumb')).toHaveCount(2)
  await page.getByTestId('layout-page').click({ position: { x: 3, y: 3 } })
  await page.getByLabel('PDF author').fill('A. Operator')

  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    (async () => {
      await page.getByTestId('layout-export').click()
      await page.getByTestId('export-pdf-each').click()
    })(),
  ])
  expect(dl.suggestedFilename()).toMatch(/_per_sample\.zip$/)
  const files = unzip(readFileSync(await dl.path()))
  const names = Object.keys(files).sort()
  expect(names[0]).toMatch(/donor_a\.pdf$/)
  expect(names[1]).toMatch(/donor_b\.pdf$/)
  const year = String(new Date().getFullYear())
  for (const [n, who] of [
    [0, 'donor_a'],
    [1, 'donor_b'],
  ] as const) {
    const pdf = files[names[n] as string] as Buffer
    expect(pdf.subarray(0, 5).toString('ascii')).toBe('%PDF-')
    const joined = pdfTexts(pdf).join('\n')
    expect(joined).toContain(who)
    expect(joined).toMatch(/Exported: \d{4}-\d\d-\d\d/)
    expect(joined).toContain(`Exported: ${year}`)
    expect(joined).toContain('Acquired:')
    expect(joined).toContain('File:')
    expect(joined).toContain('Operator: A. Operator')
    expect(joined).toContain('QC: not run')
    expect(joined).toContain('Gate 1') // key populations table
    // the other sample's name is not in this file's header
    expect(joined).not.toContain(who === 'donor_a' ? 'File: donor_b' : 'File: donor_a')
  }
  expect(errors).toEqual([])
})

test('applying a preset leaves "move gates" off; Enter on a tree row plots it', async ({
  page,
}) => {
  test.setTimeout(120_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await loadDemo(page, ['demo_pbmc.fcs'])
  await drawGate(page)

  // Enter on a population row plots that population (as a double click does)
  const row = page.getByTestId('tree-Gate 1').first()
  await expect(row).not.toHaveAttribute('aria-current', 'true')
  await row.click()
  await page.keyboard.press('Enter')
  await expect(row).toHaveAttribute('aria-current', 'true')

  await page.getByTestId('preset-save-open').click()
  const save = page.getByTestId('preset-save')
  await save.getByTestId('preset-name').fill('TBNK')
  await expect(save.getByTestId('preset-omitted')).toHaveCount(0)
  await save.getByTestId('preset-save-confirm').click()
  await expect(page.getByTestId('toast')).toContainText('Saved the gating preset')
  await page.getByTestId('preset-apply-open').click()
  const apply = page.getByTestId('preset-apply')
  await expect(apply.getByTestId('preset-adjust')).not.toBeChecked()
  expect(errors).toEqual([])
})
