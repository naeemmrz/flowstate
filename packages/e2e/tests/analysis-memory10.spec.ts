import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

async function open(page: Page, kind: RegExp) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.locator('input[type=file]').first().setInputFiles(DEMO)
  await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Analysis', exact: true }).click()
  await page.getByRole('button', { name: kind }).click()
}

test.describe('analysis memory', () => {
  test('a run over the engine heap is refused with a size that fits, then runs', async ({
    page,
  }) => {
    test.setTimeout(180_000)
    await page.goto('/')
    // a tiny heap makes the 50,000-event default too big, as 2M events are for the real one
    await page.evaluate(() => localStorage.setItem('flowstate.runHeapLimit', '60e6'))
    await open(page, /^UMAP/)
    const form = page.getByRole('form', { name: /UMAP settings/ })
    const warn = page.getByTestId('run-memory-warning')
    await expect(warn).toContainText(/needs about .* of memory; the browser engine can use about/)
    await expect(form.getByRole('button', { name: 'Run' })).toBeDisabled()
    await page.getByTestId('run-memory-use').click()
    await expect(form.getByLabel('Events in total')).toHaveValue('30000')
    await expect(warn).toHaveCount(0)
    await expect(form.getByRole('button', { name: 'Run' })).toBeEnabled()
    await form.getByLabel('Epochs').fill('20')
    await form.getByRole('button', { name: 'Run' }).click()
    await expect(page.getByRole('region', { name: 'Results of UMAP 1' })).toBeVisible({
      timeout: 120_000,
    })
  })

  test('the memory meter counts the running analysis and says what it counts', async ({ page }) => {
    test.setTimeout(180_000)
    await open(page, /^UMAP/)
    const meter = page.getByTestId('resource-meter')
    await expect(meter).toHaveAttribute('data-tip', /Counted: the app itself, the loaded data/)
    await expect(meter).not.toHaveAttribute('data-tip', /analysis running now/)
    const form = page.getByRole('form', { name: /UMAP settings/ })
    await form.getByLabel('Events in total').fill('50000')
    await form.getByRole('button', { name: 'Run' }).click()
    await expect(meter).toHaveAttribute('data-tip', /the analysis running now \(\d+ MB\)/, {
      timeout: 10_000,
    })
    await page
      .getByRole('button', { name: /^Cancel UMAP/ })
      .first()
      .click()
    await expect(meter).not.toHaveAttribute('data-tip', /analysis running now/, { timeout: 10_000 })
  })
})
