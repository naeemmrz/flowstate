import path from 'node:path'
import { expect, test } from '@playwright/test'

const demo = path.resolve(import.meta.dirname, '../../../demo/demo_pbmc.fcs')

test('import an FCS file, organise groups, edit tags, remove and undo', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })

  await page.getByTestId('fcs-input').setInputFiles(demo)
  const row = page.getByRole('row', { name: /demo_pbmc/ })
  await expect(row).toBeVisible({ timeout: 30_000 })
  await expect(row).toContainText('50,000')
  await expect(page.getByTestId('import-report')).toContainText('Imported 1 file')

  // group: create, drag-free move via the inspector-less path is covered by unit tests; check it renders
  await page.getByRole('button', { name: 'New group' }).click()
  await page.getByLabel('New group name').fill('Treated')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('option', { name: /Treated/ })).toBeVisible()

  // tag column + value
  await page.getByRole('button', { name: /Tag column/ }).click()
  await page.getByLabel('New tag name').fill('Dose')
  await page.keyboard.press('Enter')
  await page.getByLabel('Dose for demo_pbmc').fill('10')
  await expect(page.getByLabel('Dose for demo_pbmc')).toHaveValue('10')

  // inspector shows the sample
  await row.click()
  await expect(page.getByLabel('Inspector')).toContainText('50,000')

  // remove + undo
  await page.getByRole('region', { name: 'Samples' }).focus()
  await page.keyboard.press('Delete')
  await expect(page.getByRole('row', { name: /demo_pbmc/ })).toHaveCount(0)
  await page.keyboard.press('Control+z')
  await expect(page.getByRole('row', { name: /demo_pbmc/ })).toBeVisible()
  expect(errors).toEqual([])
})

test('compensation and transforms views render for an imported sample', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(demo)
  await expect(page.getByRole('row', { name: /demo_pbmc/ })).toBeVisible({ timeout: 30_000 })

  await page.keyboard.press('5')
  await page.getByRole('button', { name: /New blank matrix/ }).click()
  await expect(page.getByRole('table', { name: 'Spillover matrix' })).toBeVisible()
  await expect(page.getByText('invertible', { exact: true })).toBeVisible()

  await page.getByRole('tab', { name: 'Transforms' }).click()
  await expect(page.getByRole('table', { name: 'Parameter transforms' })).toBeVisible()
  await expect(page.getByLabel('Transform of CD3')).toHaveValue('logicle')
})

test('tables view builds a counts table', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(demo)
  await expect(page.getByRole('row', { name: /demo_pbmc/ })).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('4')
  await page.getByRole('button', { name: /Create counts/ }).click()
  await expect(page.getByRole('table', { name: /Counts and % parent/ })).toContainText('50,000', { timeout: 30_000 })
})
