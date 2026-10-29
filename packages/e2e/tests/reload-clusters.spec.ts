import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))
const MARKERS = ['CD3', 'CD4', 'CD8', 'CD19', 'CD14']

/** Empty the saved analysis results, so a reload has to compute the runs again. */
const dropSavedRuns = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const q = indexedDB.open('flowstate-results')
        q.onerror = () => reject(q.error)
        q.onsuccess = () => {
          const tx = q.result.transaction(['runs', 'cols'], 'readwrite')
          tx.objectStore('runs').clear()
          tx.objectStore('cols').clear()
          tx.oncomplete = () => {
            q.result.close()
            resolve()
          }
          tx.onerror = () => reject(tx.error)
        }
      }),
  )

test('cluster populations say they are pending after a reload, then show the real numbers', async ({
  page,
}) => {
  test.setTimeout(240_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.locator('input[type=file]').first().setInputFiles(DEMO)
  await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Analysis', exact: true }).click()
  await page.getByRole('button', { name: /^FlowSOM/ }).click()
  const form = page.getByRole('form', { name: /FlowSOM settings/ })
  for (const m of ['FSC-A', 'SSC-A', 'Live'])
    await form.getByRole('checkbox', { name: new RegExp(`^${m}`) }).uncheck()
  for (const m of MARKERS) {
    await form.getByRole('checkbox', { name: new RegExp(`^${m}`) }).check()
    await form.getByLabel(`Transform for ${m}`).selectOption('asinh')
  }
  await form.getByLabel('Events per sample').fill('48000')
  await form.getByLabel('Grid width').fill('10')
  await form.getByLabel('Grid height').fill('10')
  await form.getByLabel('Metaclusters').fill('4')
  await form.getByRole('button', { name: 'Run' }).click()
  const results = page.getByRole('region', { name: 'Results of FlowSOM 1' })
  await expect(results).toBeVisible({ timeout: 120_000 })
  await results.getByRole('button', { name: 'Make gates from clusters' }).click()
  await expect(results.getByText(/\d gates added/)).toBeVisible()

  // the real numbers, before the reload
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  const row = page.getByTestId(/^tree-(MC|Metacluster |C|Cluster )?\d+( |$)/).first()
  await expect(row).toBeVisible({ timeout: 15_000 })
  const name = (await row.getAttribute('data-testid'))?.replace(/^tree-/, '') ?? ''
  const count = (await row.locator('.fs-g-rowcount').innerText()).trim()
  expect(Number(count.replace(/,/g, ''))).toBeGreaterThan(0)

  await page.getByRole('button', { name: 'Tables', exact: true }).click()
  await page.getByRole('button', { name: 'New blank table' }).click()
  const find = page.getByLabel('Find column')
  await find.fill(`${name} count`)
  await find.press('Enter')
  const table = page.getByRole('table', { name: 'Untitled table' })
  await expect(table.getByRole('row').nth(1).getByRole('cell').last()).toHaveText(count, {
    timeout: 30_000,
  })

  // reload with no saved results: the run is computed again. Each view is looked at in its own
  // reload, so the short wait is not used up by the other.
  // the runs are held back after the reload until the pending state has been checked
  const hold = (on: boolean) =>
    page.evaluate(
      (v) =>
        v
          ? sessionStorage.setItem('flowstate.test.holdRuns', '1')
          : sessionStorage.removeItem('flowstate.test.holdRuns'),
      on,
    )
  const reload = async () => {
    await page.waitForTimeout(3000) // autosave
    await dropSavedRuns(page)
    await hold(true)
    await page.reload()
  }
  const tableCell = () => table.getByRole('row').nth(1).getByRole('cell').last()

  await reload()
  await page.getByRole('button', { name: 'Tables', exact: true }).click()
  const pending = table.getByRole('row').nth(1).locator('td[data-waiting]')
  await expect(pending).toHaveCount(1, { timeout: 30_000 })
  await expect(pending).toHaveAttribute('title', /Waiting for FlowSOM 1/)
  await expect(pending).toHaveText('—')
  await expect(page.getByText(/Waiting for FlowSOM 1…/)).toBeVisible()
  await hold(false)
  // done: the same number as before
  await expect(tableCell()).toHaveText(count, { timeout: 120_000 })
  await expect(pending).toHaveCount(0)

  await reload()
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  const wait = page.getByTestId('tree-waiting').first()
  await expect(wait).toBeVisible({ timeout: 30_000 })
  await expect(wait).toHaveText('computing…')
  await expect(wait).toHaveAttribute('data-tip', 'Waiting for FlowSOM 1')
  await expect(page.getByTestId(`tree-${name}`)).not.toContainText(/\b0%/)
  await hold(false)
  await expect(page.getByTestId(`tree-${name}`).locator('.fs-g-rowcount')).toHaveText(count, {
    timeout: 120_000,
  })
  await expect(page.getByTestId('tree-waiting')).toHaveCount(0)
  expect(errors).toEqual([])
})
