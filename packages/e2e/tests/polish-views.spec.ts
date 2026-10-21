import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'

const demo = path.resolve(import.meta.dirname, '../../../demo/demo_pbmc.fcs')
const comp = path.resolve(import.meta.dirname, '../../../fixtures/fcs/small/fortessa_fcs30.fcs')

async function boot(page: Page, files: string[] = []) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  if (files.length === 0) return
  await page.getByTestId('fcs-input').setInputFiles(files)
  await expect(page.getByRole('row', { name: /^Select / }).first()).toBeVisible({
    timeout: 30_000,
  })
}

async function palette(page: Page, text: string) {
  await page.keyboard.press('Control+k')
  await page.getByPlaceholder(/Type a command/).fill(text)
  await page
    .getByRole('option', { name: new RegExp(text) })
    .first()
    .click()
}

test('empty views offer a way to the Workspace', async ({ page }) => {
  await boot(page)
  const nav = page.getByRole('navigation', { name: 'Primary' })
  for (const view of ['Table editor', 'QC & CyTOF', 'Compensation & transforms']) {
    await nav.getByRole('button', { name: view, exact: true }).click()
    await page.getByRole('button', { name: 'Go to Workspace' }).click()
    await expect(nav.getByRole('button', { name: 'Workspace', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    )
  }
})

test('tables: one create path, focus on the new table, palette export', async ({ page }) => {
  await boot(page, [demo])
  await page.keyboard.press('4')
  await expect(page.getByRole('button', { name: /counts and % parent/i })).toHaveCount(1)
  await page.getByRole('button', { name: 'Create counts and % parent table' }).click()
  await expect(page.getByTestId('table-scroll')).toBeFocused()
  await expect(page.getByRole('option', { name: /Counts and % parent/ })).toContainText(
    /\d+ columns?/,
  )
  await expect(page.getByRole('table', { name: /Counts and % parent/ })).toContainText('50,000', {
    timeout: 30_000,
  })
  const download = page.waitForEvent('download')
  await palette(page, 'Export table as CSV')
  expect((await download).suggestedFilename()).toBe('Counts and % parent.csv')
})

test('QC: palette runs QC; settings explain the threshold', async ({ page }) => {
  await boot(page, [demo])
  await page.getByRole('button', { name: 'QC & CyTOF' }).click()
  await expect(page.getByRole('tab', { name: 'Quality control' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(page.getByText(/robust standard deviations/).first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Reset to defaults' })).toBeVisible()
  await palette(page, 'Run QC on selected sample')
  await expect(page.getByTestId('qc-report')).toBeVisible({ timeout: 60_000 })
})

test('compensation: labelled corner, export text, tabs by keyboard', async ({ page }) => {
  await boot(page, [comp])
  await page.getByRole('button', { name: 'Compensation & transforms' }).click()
  await expect(page.getByRole('navigation', { name: 'Matrices' })).toBeVisible()
  await expect(page.locator('th.fsx-matrix-corner')).toHaveAttribute(
    'aria-label',
    'Fluorochrome \\ detector',
  )
  await expect(page.getByRole('button', { name: 'Export matrix as CSV' })).toContainText('Export')
  await page.getByRole('tab', { name: 'Compensation' }).focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('tab', { name: 'Transforms' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(page.getByRole('tab', { name: 'Transforms' })).toBeFocused()
})
