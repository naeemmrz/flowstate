import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))
const MARKERS = ['CD3', 'CD4', 'CD8', 'CD19', 'CD14']

async function load(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.locator('input[type=file]').first().setInputFiles(DEMO)
  await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 60_000 })
  await page.getByRole('button', { name: 'Analysis', exact: true }).click()
  await expect(page.getByTestId('analysis-view')).toBeVisible()
}

async function runKmeans(page: Page, name: string) {
  await page.getByRole('button', { name: /^k-means Partitions/ }).click()
  const form = page.getByRole('form')
  for (const m of ['FSC-A', 'SSC-A', 'Live']) {
    await form.getByRole('checkbox', { name: new RegExp(`^${m}`) }).uncheck()
  }
  for (const m of MARKERS) await form.getByRole('checkbox', { name: new RegExp(`^${m}`) }).check()
  const f = page.getByRole('form', { name: /k-means settings/ })
  await f.getByLabel('Events per sample').fill('4000')
  await f.getByLabel('Clusters (k)').fill('4')
  await f.getByRole('button', { name: 'Run' }).click()
  const res = page.getByRole('region', { name: `Results of ${name}` })
  await expect(res).toBeVisible({ timeout: 120_000 })
  return res
}

test.describe('cluster names and selection', () => {
  test('gate names reach the plots; selection chip clears; runs are told apart in the tree', async ({
    page,
  }) => {
    test.setTimeout(300_000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await load(page)
    const res = await runKmeans(page, 'k-means 1')
    await res.getByRole('button', { name: 'Make gates from clusters' }).click()
    await expect(res.getByText(/gates? added/)).toBeVisible()

    // rename the first cluster gate in the Gating view
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    const row = page.getByTestId(/^tree-C(luster )?1( |$)/).first()
    await expect(row).toBeVisible({ timeout: 15_000 })
    await row.click()
    await page.keyboard.press('F2')
    await page.getByRole('textbox', { name: 'Population name' }).fill('Alpha cells')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('tree-Alpha cells')).toBeVisible()

    await page.getByRole('button', { name: 'Analysis', exact: true }).click()
    await expect(res.getByTestId('bar-name').filter({ hasText: 'Alpha cells' })).toBeVisible()
    await expect(res.getByTestId('swatch-name').filter({ hasText: 'Alpha cells' })).toBeVisible()
    const heat = page.getByRole('region', { name: 'Cluster heatmap' })
    await expect(heat.getByTestId('heatmap-name').filter({ hasText: 'Alpha cells' })).toBeVisible()

    // selecting a cluster dims the others and says so; clear removes it
    await expect(page.getByTestId('cluster-chip')).toHaveCount(0)
    await heat.getByRole('button', { name: /^Select cluster 1 / }).click()
    await expect(page.getByTestId('cluster-chip')).toContainText('Showing cluster 1')
    await expect(page.getByTestId('cluster-chip')).toContainText('Alpha cells')
    await page.getByTestId('cluster-chip-clear').click()
    await expect(page.getByTestId('cluster-chip')).toHaveCount(0)

    // a merge drops the selection
    await heat.getByRole('button', { name: /^Select cluster 2/ }).click()
    await expect(page.getByTestId('cluster-chip')).toBeVisible()
    const merge = page.getByRole('region', { name: 'Merge clusters' })
    await merge.getByLabel('Cluster 2').check()
    await merge.getByLabel('Cluster 3').check()
    await merge.getByRole('button', { name: /^Merge clusters/ }).click()
    await expect(page.getByTestId('toast')).toContainText('merged into', { timeout: 120_000 })
    await expect(page.getByTestId('cluster-chip')).toHaveCount(0)
    // merged ids are not "near-empty"
    await expect(heat).not.toContainText('near-empty')

    // a second run's gates are labelled with their run in the tree
    const res2 = await runKmeans(page, 'k-means 2')
    await res2.getByRole('button', { name: 'Make gates from clusters' }).click()
    await expect(res2.getByText(/gates? added/)).toBeVisible()
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await expect(page.getByTestId('run-badge').first()).toBeVisible({ timeout: 15_000 })
    expect(errors).toEqual([])
  })
})

for (const [w, h, scale] of [
  [1024, 576, 1.25],
  [853, 480, 1.5],
] as const) {
  test.describe(`analysis form at ${w}x${h}@${scale}`, () => {
    test.use({ viewport: { width: w, height: h }, deviceScaleFactor: scale })
    test('marker names stay readable beside the transform picker; the merging table has its six rows', async ({
      page,
    }) => {
      test.setTimeout(180_000)
      await page.goto('/')
      await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, {
        timeout: 30_000,
      })
      await page.locator('input[type=file]').first().setInputFiles(DEMO)
      await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 60_000 })
      await page.getByRole('button', { name: 'Analysis', exact: true }).click()
      await page.getByRole('button', { name: /^k-means Partitions/ }).click()
      const form = page.getByRole('form', { name: /k-means settings/ })
      for (const m of MARKERS)
        await form.getByRole('checkbox', { name: new RegExp(`^${m}`) }).check()
      // every marker name shows whole (no "C…"), and the cofactor shows its 150
      for (const m of MARKERS) {
        const name = form.locator('.fs-an-paramname', { hasText: new RegExp(`^${m}$`) })
        expect(await name.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
        const co = form.getByLabel(`asinh cofactor for ${m}`)
        if (await co.count())
          expect((await co.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(60)
      }
      await page.screenshot({ path: `../../demo/beta/fix17/panels17/an-form-${w}.png` })
      for (const m of ['FSC-A', 'SSC-A', 'Live'])
        await form.getByRole('checkbox', { name: new RegExp(`^${m}`) }).uncheck()
      await form.getByLabel('Events per sample').fill('4000')
      await form.getByLabel('Clusters (k)').fill('4')
      await form.getByRole('button', { name: 'Run' }).click()
      const res = page.getByRole('region', { name: 'Results of k-means 1' })
      await expect(res).toBeVisible({ timeout: 120_000 })
      await res.getByRole('button', { name: 'Merging table…' }).click()
      const ta = res.getByLabel('Merging table', { exact: true })
      await ta.scrollIntoViewIfNeeded()
      const lh = await ta.evaluate((el) => Number.parseFloat(getComputedStyle(el).lineHeight))
      const box = await ta.boundingBox()
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(lh * 6)
      expect(await ta.evaluate((el) => getComputedStyle(el).resize)).toBe('vertical')
      await page.screenshot({ path: `../../demo/beta/fix17/panels17/an-merge-${w}.png` })
    })
  })
}
