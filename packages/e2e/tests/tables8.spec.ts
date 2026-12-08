import { readFileSync } from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { expect, type Page, test } from '@playwright/test'

const DEMO = path.resolve(import.meta.dirname, '../../../demo/demo_pbmc.fcs')

/** Three copies of the demo file, then the group's "Counts and % parent" table. */
async function countsTable(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  const buffer = readFileSync(DEMO)
  await page.getByTestId('fcs-input').setInputFiles(
    ['a_pbmc', 'b_pbmc', 'c_pbmc'].map((name) => ({
      name: `${name}.fcs`,
      mimeType: 'application/octet-stream',
      buffer,
    })),
  )
  await expect(page.getByRole('row', { name: /^Select c_pbmc/ })).toContainText('ready', {
    timeout: 60_000,
  })
  await page.getByRole('button', { name: 'Tables', exact: true }).click()
  await page
    .getByRole('button', { name: /counts and % parent/i })
    .first()
    .click()
  const table = page.getByRole('table', { name: 'Counts and % parent' })
  await expect(table.getByRole('row')).toHaveCount(4)
  await expect(page.getByText(/Computing \d+\/\d+/)).toHaveCount(0, { timeout: 30_000 })
  return table
}

test.describe('tables8: row selection and column widths', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

  test('click, Shift+click, Ctrl+click and Ctrl+A select rows (not the page text); Ctrl+C copies them', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    const table = await countsTable(page)
    const rows = table.getByRole('row')
    const selected = table.locator('tbody tr[aria-selected="true"]')

    await rows.nth(1).click()
    await expect(selected).toHaveCount(1)
    await rows.nth(3).click({ modifiers: ['Shift'] })
    await expect(selected).toHaveCount(3)
    await expect(page.getByText('3 of 3 rows selected')).toBeVisible()
    await rows.nth(2).click({ modifiers: ['ControlOrMeta'] })
    await expect(selected).toHaveCount(2)
    await expect(selected.nth(0)).toContainText('a_pbmc')
    await expect(selected.nth(1)).toContainText('c_pbmc')
    // Shift+click did not paint a text selection.
    expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).toBe('')

    await page.keyboard.press('Escape')
    await expect(selected).toHaveCount(0)

    // Ctrl+A selects every row and leaves the page's text alone.
    await page.keyboard.press('ControlOrMeta+a')
    await expect(selected).toHaveCount(3)
    expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).toBe('')

    // Ctrl+C copies the selected rows with a header line.
    await page.keyboard.press('ControlOrMeta+c')
    await expect(page.getByText('Copied 3 rows as tab-separated text')).toBeVisible()
    const text = await page.evaluate(() => navigator.clipboard.readText())
    const lines = text.trimEnd().split('\n')
    expect(lines[0]).toMatch(/^Sample\t/)
    expect(lines.slice(1).map((l) => l.split('\t')[0])).toEqual(['a_pbmc', 'b_pbmc', 'c_pbmc'])
    expect(lines[1]).toMatch(/\t50,?000\s*$/)

    // A text field keeps its own select-all.
    const name = page.getByLabel('Table name')
    await name.click()
    await page.keyboard.press('ControlOrMeta+a')
    expect(await name.evaluate((el: HTMLInputElement) => el.selectionEnd - el.selectionStart)).toBe(
      'Counts and % parent'.length,
    )
  })

  test('a column header edge drags the column width; it is kept after a reload; double-click resets', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    const table = await countsTable(page)
    const th = table.getByRole('columnheader', { name: /^All events · Count/ })
    const handle = th.getByTestId('column-resizer')
    const before = (await th.boundingBox())?.width ?? 0
    expect(before).toBeGreaterThan(40)

    const hb = await handle.boundingBox()
    if (!hb) throw new Error('no handle')
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
    await page.mouse.down()
    await page.mouse.move(hb.x + hb.width / 2 + 60, hb.y + hb.height / 2, { steps: 5 })
    await page.mouse.up()
    await expect(table).toHaveAttribute('data-fixed')
    const after = (await th.boundingBox())?.width ?? 0
    expect(Math.abs(after - (before + 60))).toBeLessThanOrEqual(3)
    // the drag did not sort the table
    await expect(th).toHaveAttribute('aria-sort', 'none')

    await page.reload()
    await page.getByRole('button', { name: 'Tables', exact: true }).click()
    const again = page
      .getByRole('table', { name: 'Counts and % parent' })
      .getByRole('columnheader', { name: /^All events · Count/ })
    await expect(again).toBeVisible()
    const kept = (await again.boundingBox())?.width ?? 0
    expect(Math.abs(kept - after)).toBeLessThanOrEqual(3)

    // Keyboard: the handle focused, arrows change the width.
    await again.getByTestId('column-resizer').focus()
    await page.keyboard.press('Shift+ArrowLeft')
    const narrower = (await again.boundingBox())?.width ?? 0
    expect(Math.abs(narrower - (kept - 40))).toBeLessThanOrEqual(3)

    await again.getByTestId('column-resizer').dblclick()
    const reset = (await again.boundingBox())?.width ?? 0
    expect(Math.abs(reset - 110)).toBeLessThanOrEqual(3)
  })
})

test('a "(scale)" column names the scale when a sample of the table lacks the parameter', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  const small = path.resolve(
    import.meta.dirname,
    '../../../fixtures/fcs/small/test_comp_example.fcs',
  )
  await page.getByTestId('fcs-input').setInputFiles([DEMO, small])
  await expect(page.getByRole('row', { name: /^Select test_comp_example/ })).toContainText(
    'ready',
    { timeout: 60_000 },
  )
  await page.getByRole('button', { name: 'Tables', exact: true }).click()
  await page.getByRole('button', { name: /Create counts/ }).click()
  const addBar = page.getByRole('toolbar', { name: 'Add column' })
  await addBar.getByLabel('Statistic').selectOption({ label: 'Median' })
  await addBar.getByLabel('Parameter').selectOption('CD3')
  await addBar.getByLabel('Space').selectOption('scale')
  await addBar.getByRole('button', { name: 'Add column' }).click()
  const grid = page.getByRole('table', { name: /./ }).last()
  // test_comp_example has no CD3 (no scale for it): demo_pbmc's logicle names the column
  await expect(grid.locator('th', { hasText: 'Median (CD3) (logicle 0-1)' })).toBeVisible({
    timeout: 20_000,
  })
})

/** Entries of a zip written with sizes in its local headers (stored or deflated). */
function unzip(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {}
  let o = 0
  while (buf.readUInt32LE(o) === 0x04034b50) {
    const method = buf.readUInt16LE(o + 8)
    const size = buf.readUInt32LE(o + 18)
    const nameLen = buf.readUInt16LE(o + 26)
    const extra = buf.readUInt16LE(o + 28)
    const name = buf.toString('utf8', o + 30, o + 30 + nameLen)
    const data = buf.subarray(o + 30 + nameLen + extra, o + 30 + nameLen + extra + size)
    out[name] = (method === 8 ? zlib.inflateRawSync(data) : Buffer.from(data)).toString('utf8')
    o += 30 + nameLen + extra + size
  }
  return out
}

test('Tables › More formats saves an Excel workbook with numbers as numbers', async ({ page }) => {
  test.setTimeout(120_000)
  await countsTable(page)
  const more = page.getByLabel('Export in another format')
  // the CSV for Excel stays
  await expect(more.locator('option[value="excel"]')).toHaveCount(1)
  const dl = page.waitForEvent('download')
  await more.selectOption('xlsx')
  const file = await dl
  expect(file.suggestedFilename()).toBe('Counts and pct parent.xlsx')
  const parts = unzip(readFileSync(await file.path()))
  expect(Object.keys(parts)).toEqual(
    expect.arrayContaining([
      '[Content_Types].xml',
      'xl/workbook.xml',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
    ]),
  )
  expect(parts['xl/workbook.xml']).toContain('<sheet name="Counts and % parent"')
  const sheet = parts['xl/worksheets/sheet1.xml'] ?? ''
  expect(sheet).toContain('state="frozen"')
  // every sample's All events count is a numeric cell (no t="inlineStr"), 50000 events
  const counts = [...sheet.matchAll(/<c r="B(\d)" s="\d+"><v>([^<]+)<\/v><\/c>/g)]
  expect(counts.map((m) => [m[1], m[2]])).toEqual([
    ['2', '50000'],
    ['3', '50000'],
    ['4', '50000'],
  ])
  expect(sheet).toContain('<t xml:space="preserve">a_pbmc</t>')
})
