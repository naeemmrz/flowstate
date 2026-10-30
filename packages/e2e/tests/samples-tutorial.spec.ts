import { expect, test } from '@playwright/test'

// Needs the tutorial data staged by scripts/stage-samples.sh; skipped on a build without it.
test('Try with sample data loads the tutorial data in two groups', async ({ page, request }) => {
  const m = await request.get('/samples/tutorials.json')
  test.skip(!m.ok() || (m.headers()['content-type'] ?? '').includes('html'), 'data not staged')
  test.setTimeout(240_000)
  await page.addInitScript(() => localStorage.removeItem('flowstate.samples'))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/)
  await page.getByTestId('load-samples').click()
  await expect(page.locator('.fsx-ws-count')).toHaveText('19 samples', { timeout: 200_000 })
  await expect(page.getByText('conventional_facs').first()).toBeVisible()
  await expect(page.getByText('cytof').first()).toBeVisible()
  // The Gating sample list follows the workspace groups.
  await page.keyboard.press('2')
  const heads = page.locator('.fs-g-grouphead')
  await expect(heads).toHaveCount(2)
  await expect(heads.nth(1)).toContainText('cytof')
  await heads.nth(1).getByRole('button').click()
  await expect(page.locator('.fs-g-samplebtn')).toHaveCount(3)
  await page.keyboard.press('1')
  // The CyTOF files carry Condition and Patient tags, shown as columns.
  await expect(page.getByRole('columnheader', { name: /Condition/ })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'BCR-XL', exact: true }).first()).toBeAttached()
  await expect(page.getByRole('cell', { name: 'P8', exact: true }).first()).toBeAttached()
})

test('a sample table adds tags to the samples by file name', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/)
  await page.getByTestId('load-samples').click()
  await expect(page.locator('.fsx-ws-count')).toHaveText('3 samples')
  await page.getByTestId('table-input').setInputFiles({
    name: 'table.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('file,Donor,Dose\ndemo_pbmc,D1,10\nfortessa_fcs30.fcs,D2,20\n'),
  })
  await expect(page.getByText(/Added Donor, Dose to 2 samples/)).toBeVisible()
  await expect(page.getByRole('columnheader', { name: /Donor/ })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'D2' })).toBeVisible()
})
