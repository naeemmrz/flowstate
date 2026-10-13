import path from 'node:path'
import { expect, test } from '@playwright/test'

const demo = path.resolve(import.meta.dirname, '../../../demo/demo_pbmc.fcs')

test('run QC, read the report, gate good events and see the gate in Gating', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(demo)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })

  await page.getByRole('button', { name: 'QC dashboard' }).click()
  await expect(page.getByRole('main', { name: 'QC & CyTOF' })).toBeVisible()
  await page.getByRole('button', { name: /Run QC on demo_pbmc/ }).click()
  await expect(page.getByTestId('qc-report')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('qc-report')).toContainText('50,000')
  await expect(page.getByText(/removed/).first()).toBeVisible()

  await page.getByRole('button', { name: /Gate good events/ }).click()
  await expect(page.getByText(/Added gate “QC pass”/)).toBeVisible({ timeout: 30_000 })

  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByText('QC pass').first()).toBeVisible({ timeout: 30_000 })
  expect(errors).toEqual([])
})

test('CyTOF tools fail clearly on a non-CyTOF file and never crash the app', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(demo)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
  await page.getByRole('button', { name: 'QC dashboard' }).click()
  await page.getByRole('tab', { name: /CyTOF tools/ }).click()
  await expect(page.getByRole('tab', { name: 'Bead normalisation' })).toBeVisible()
  await page.getByRole('button', { name: /Normalise demo_pbmc/ }).click()
  await expect(page.getByRole('alert')).toBeVisible({ timeout: 30_000 })
  // the failed step can be removed and the Gaussian filter section still opens
  await page.getByRole('tab', { name: 'Gaussian filter' }).click()
  await expect(page.getByRole('button', { name: /Filter demo_pbmc/ })).toBeVisible()
  expect(errors).toEqual([])
})
