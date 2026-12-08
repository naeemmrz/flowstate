import { expect, type Page, test } from '@playwright/test'
import { buildFcs, noise } from './fcsBuild'

/** Twelve samples: Ctrl / Mid / Stim x 4 donors, grouped by the Condition keyword. */
const FILES = ['Ctrl', 'Mid', 'Stim'].flatMap((c, ci) =>
  [1, 2, 3, 4].map((d) => ({ name: `${c.toLowerCase()}_d${d}`, cond: c, d, ci })),
)

async function boot(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
}

async function addTwelve(page: Page) {
  await page.getByTestId('fcs-input').setInputFiles(
    FILES.map((f, k) => ({
      name: `${f.name}.fcs`,
      mimeType: 'application/octet-stream',
      buffer: buildFcs(
        [
          { name: 'FSC-A', values: noise(150000, 100000, 20000, k + 1) },
          { name: 'CD3', values: noise(150000, 5000 * (1 + f.ci), 1000, k + 31) },
        ],
        `${f.name}.fcs`,
        { Condition: f.cond, Donor: `D${f.d}` },
      ),
    })),
  )
  await expect(page.getByRole('row', { name: /^Select stim_d4/ })).toContainText('ready', {
    timeout: 90_000,
  })
}

async function groupByCondition(page: Page) {
  await page.getByRole('button', { name: 'Create group from a keyword rule' }).click()
  const d = page.getByRole('dialog')
  await d.getByLabel('One group per value').check()
  await d.getByRole('button', { name: /^Create \d+ groups/ }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

test.describe('tables7: every sample of the table is computed', () => {
  test('12 samples across three groups all get values; progress reaches 12/12', async ({
    page,
  }) => {
    test.setTimeout(240_000)
    await boot(page)
    await addTwelve(page)
    await groupByCondition(page)
    await page.getByRole('button', { name: 'Tables', exact: true }).click()
    await page.getByRole('button', { name: 'New blank table' }).click()
    // a new table takes the rows of every group (no ticking needed)
    await page.getByRole('button', { name: 'Add column', exact: true }).click()
    for (const g of ['Ctrl', 'Mid', 'Stim'])
      await expect(page.getByLabel(g, { exact: true })).toBeChecked()
    const table = page.getByRole('table', { name: 'Untitled table' })
    await expect(table.getByRole('row')).toHaveCount(13, { timeout: 30_000 })
    await expect(page.getByText(/Computing \d+\/\d+/)).toHaveCount(0, { timeout: 30_000 })
    const cells = await table.getByRole('row').nth(12).getByRole('cell').allInnerTexts()
    expect(cells.some((c) => /\d/.test(c))).toBe(true)
    for (let i = 1; i <= 12; i++) {
      const text = await table.getByRole('row').nth(i).innerText()
      expect(text, `row ${i}`).toMatch(/\d/)
      expect(text, `row ${i}`).not.toMatch(/—\s*$/)
    }
  })

  test('find a column by words; delete asks when the table has charts', async ({ page }) => {
    test.setTimeout(240_000)
    await boot(page)
    await addTwelve(page)
    await groupByCondition(page)
    await page.getByRole('button', { name: 'Tables', exact: true }).click()
    await page.getByRole('button', { name: 'New blank table' }).click()
    const find = page.getByLabel('Find column')
    await find.fill('median cd3')
    const matches = page.getByRole('list', { name: 'Matching columns' })
    await expect(matches.getByRole('button')).toHaveCount(1)
    const listed = await matches.getByRole('button').innerText()
    await find.press('Enter')
    // the list closes after a pick (it covered Add several…)
    await expect(matches).toHaveCount(0)
    await find.fill('all count')
    await matches.getByRole('button').first().click()
    await expect(matches).toHaveCount(0)
    await page.getByRole('button', { name: /Add several/ }).click({ trial: true })
    const table = page.getByRole('table', { name: 'Untitled table' })
    await expect(table.getByRole('row')).toHaveCount(13, { timeout: 30_000 })
    await expect(table.getByRole('columnheader')).toHaveCount(4)
    await expect(table.getByRole('columnheader').nth(2)).toContainText('Median')
    // the header reads as the find list did
    await expect(table.getByRole('columnheader').nth(2)).toContainText(listed)
    // a chart on the table: deleting the table asks first
    await page.getByRole('tab', { name: 'Charts' }).click()
    await page.getByRole('button', { name: 'New chart' }).first().click()
    await page.getByRole('tab', { name: 'Table' }).click()
    await page.getByRole('button', { name: 'Delete table' }).click()
    const dlg = page.getByTestId('confirm-dialog')
    await expect(dlg).toContainText('Delete table and its 1 chart?')
    await dlg.getByTestId('confirm-cancel').click()
    await expect(table).toBeVisible()
    await page.getByRole('button', { name: 'Delete table' }).click()
    await page.getByTestId('confirm-dialog').getByRole('button', { name: 'Delete' }).click()
    await expect(table).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(page.getByRole('table', { name: 'Untitled table' })).toBeVisible()
  })

  test('an imported file goes by the keyword rule, not the selected group; the report says where', async ({
    page,
  }) => {
    test.setTimeout(240_000)
    await boot(page)
    await addTwelve(page)
    await groupByCondition(page)
    await page.getByRole('option', { name: /^Ctrl/ }).click()
    await page.getByTestId('fcs-input').setInputFiles({
      name: 'stim_d5.fcs',
      mimeType: 'application/octet-stream',
      buffer: buildFcs(
        [
          { name: 'FSC-A', values: noise(500, 100000, 20000, 99) },
          { name: 'CD3', values: noise(500, 9000, 1000, 98) },
        ],
        'stim_d5.fcs',
        { Condition: 'Stim', Donor: 'D5' },
      ),
    })
    const placed = page.getByTestId('import-placed')
    await expect(placed).toContainText('stim_d5', { timeout: 30_000 })
    await expect(placed).toContainText('Stim (by group rule)')
  })

  test('a long sample name does not squeeze the other workspace columns at 1280', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await boot(page)
    const name = `Donor_01_PBMC_Stim_PMA_Ionomycin_${'x'.repeat(40)}`
    await page.getByTestId('fcs-input').setInputFiles({
      name: `${name}.fcs`,
      mimeType: 'application/octet-stream',
      buffer: buildFcs([{ name: 'FSC-A', values: noise(300, 100000, 20000, 5) }], `${name}.fcs`),
    })
    const row = page.getByRole('row', { name: new RegExp(`^Select ${name.slice(0, 20)}`) })
    await expect(row).toContainText('ready', { timeout: 30_000 })
    const wrap = page.locator('.fsx-ws-table-wrap')
    const total = (await wrap.boundingBox())?.width ?? 0
    const nameW = (await row.locator('td.fsx-ws-namecol').boundingBox())?.width ?? 0
    expect(nameW).toBeLessThanOrEqual(total * 0.4 + 2)
    const group = (await row.locator('td.fsx-ws-groupcell').boundingBox())?.width ?? 0
    expect(group).toBeGreaterThanOrEqual(90)
    await expect(row.locator('td.fsx-ws-namecol')).toHaveAttribute('title', name)
    await page.screenshot({ path: '../../demo/out/shots/u7/ws-longname-1280.png' })
  })
})
