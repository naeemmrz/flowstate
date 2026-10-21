import path from 'node:path'
import { expect, test } from '@playwright/test'

const demo = path.resolve(import.meta.dirname, '../../../demo/demo_pbmc.fcs')

test('an edit made just before a reload is not lost', async ({ page }) => {
  test.setTimeout(120_000)
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(demo)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
  // Let the import settle, then rename and reload at once, several times over.
  await page.waitForTimeout(1500)
  let name = 'demo_pbmc'
  for (const next of ['donor A', 'donor B', 'donor C']) {
    await page.getByRole('row', { name: new RegExp(`^Select ${name}`) }).click()
    const field = page.getByLabel('Inspector').getByLabel('Name', { exact: true })
    await field.fill(next)
    await field.press('Enter')
    await page.reload()
    await expect(page.getByRole('row', { name: new RegExp(`^Select ${next}`) })).toBeVisible({
      timeout: 30_000,
    })
    name = next
  }
})
