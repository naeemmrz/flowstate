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

test('a duplicated tab (same session id) does not share or overwrite the original project', async ({
  context,
}) => {
  test.setTimeout(120_000)
  const a = await context.newPage()
  await a.goto('/')
  await expect(a.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await a.getByTestId('fcs-input').setInputFiles(demo)
  const row = (p: typeof a) => p.getByRole('row', { name: /^Select demo_pbmc/ })
  await expect(row(a)).toContainText('ready', { timeout: 30_000 })
  await a.waitForTimeout(1500)
  const id = await a.evaluate(() => sessionStorage.getItem('flowstate-doc-id'))
  expect(id).toBeTruthy()

  // what "Duplicate tab" does: the copy starts with the original's sessionStorage
  const b = await context.newPage()
  await b.addInitScript((v) => {
    if (!sessionStorage.getItem('flowstate-doc-id')) sessionStorage.setItem('flowstate-doc-id', v)
  }, id as string)
  await b.goto('/')
  await expect(b.getByTestId('held-notice')).toContainText('open in another tab', {
    timeout: 30_000,
  })
  await expect(row(b)).toHaveCount(0)
  await b.getByRole('button', { name: 'Open a copy here' }).click()
  await expect(row(b)).toContainText('ready', { timeout: 30_000 })
  await expect(b.getByTestId('project-name')).toContainText('(copy)')
  await b.getByRole('row', { name: /^Select demo_pbmc/ }).click()
  const field = b.getByLabel('Inspector').getByLabel('Name', { exact: true })
  await field.fill('renamed in B')
  await field.press('Enter')
  await b.waitForTimeout(1500)
  expect(await b.evaluate(() => sessionStorage.getItem('flowstate-doc-id'))).not.toBe(id)

  // the original keeps its own name for the sample
  await a.reload()
  await expect(row(a)).toContainText('ready', { timeout: 30_000 })
  await expect(a.getByRole('row', { name: /^Select renamed in B/ })).toHaveCount(0)
})
