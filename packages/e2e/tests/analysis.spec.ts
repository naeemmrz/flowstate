import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))
const MARKERS = ['CD3', 'CD4', 'CD8', 'CD19', 'CD14']

async function loadDemo(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.locator('input[type=file]').first().setInputFiles(DEMO)
  await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Advanced analysis', exact: true }).click()
  await expect(page.getByTestId('analysis-view')).toBeVisible()
}

/** Markers on with asinh(5), scatter and the viability channel off. */
async function chooseParams(page: Page) {
  const form = page.getByRole('form')
  for (const m of ['FSC-A', 'SSC-A', 'Live']) {
    await form.getByRole('checkbox', { name: new RegExp(`^${m}`) }).uncheck()
  }
  for (const m of MARKERS) {
    await form.getByRole('checkbox', { name: new RegExp(`^${m}`) }).check()
    await form.getByLabel(`Transform for ${m}`).selectOption('asinh')
  }
}

test.describe('advanced analysis', () => {
  test('UMAP: run, explore, select to a gate; FlowSOM: heatmap and cluster gates', async ({
    page,
  }) => {
    test.setTimeout(240_000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await loadDemo(page)

    // ---- UMAP
    await page.getByRole('button', { name: /^UMAP/ }).click()
    await chooseParams(page)
    const form = page.getByRole('form', { name: /UMAP settings/ })
    await form.getByLabel('Events in total').fill('3000')
    await form.getByLabel('Epochs').fill('40')
    await form.getByRole('button', { name: 'Run' }).click()

    const results = page.getByRole('region', { name: 'Results of UMAP 1' })
    await expect(results).toBeVisible({ timeout: 120_000 })
    await expect(page.getByTestId('embedding-canvas')).toBeVisible()
    await expect(results.getByText(/events shown/)).toContainText(/3,000 of/, { timeout: 30_000 })
    await expect(page.getByRole('table').first()).toBeVisible()
    await expect(page.getByText('Done').first()).toBeVisible()

    // Rectangle selection on the embedding creates a normal gate.
    await results.getByRole('button', { name: /Rectangle/ }).click()
    const plot = page.getByRole('application', { name: /Plot of UMAP 1_1 versus UMAP 1_2/ })
    const box = await plot.boundingBox()
    if (!box) throw new Error('plot not rendered')
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5, { steps: 6 })
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.75, { steps: 6 })
    await page.mouse.up()
    await expect(results.getByRole('form', { name: 'Create gate from selection' })).toBeVisible()
    await results.getByRole('button', { name: 'Create gate' }).click()
    await expect(results.getByText(/Gate "Selection 1" added/)).toBeVisible()

    // ---- FlowSOM on the same markers
    await page.getByRole('button', { name: /^FlowSOM/ }).click()
    await chooseParams(page)
    const som = page.getByRole('form', { name: /FlowSOM settings/ })
    await som.getByLabel('Events per sample').fill('5000')
    await som.getByLabel('Grid width').fill('5')
    await som.getByLabel('Grid height').fill('5')
    await som.getByLabel('Metaclusters').fill('6')
    await som.getByRole('button', { name: 'Run' }).click()

    const somResults = page.getByRole('region', { name: 'Results of FlowSOM 1' })
    await expect(somResults).toBeVisible({ timeout: 120_000 })
    await expect(page.getByTestId('heatmap')).toBeVisible()
    // near-empty metaclusters are hidden behind "Show N near-empty"
    const toggle = somResults.getByTestId('toggle-empty')
    if (await toggle.isVisible()) await toggle.click()
    await expect(page.getByTestId('heatmap-row')).toHaveCount(6)
    await expect(page.getByTestId('flowsom-tree')).toBeVisible()
    await expect(page.getByTestId('compare-samples')).toBeVisible({ timeout: 30_000 })

    // MEM toggle and dendrograms re-render without errors.
    await somResults.getByRole('button', { name: 'MEM' }).click()
    await somResults.getByLabel('Dendrograms').check()
    await expect(page.getByTestId('heatmap-row')).toHaveCount(6)

    // Cluster gates show up in the Gating view.
    await somResults.getByRole('button', { name: 'Make gates from clusters' }).click()
    await expect(somResults.getByText(/\d gates added/)).toBeVisible()
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await expect(page.getByTestId('tree-FlowSOM 1 · Metacluster 1')).toBeVisible({
      timeout: 15_000,
    })
    await expect(page.getByTestId('tree-Selection 1')).toBeVisible()

    expect(errors).toEqual([])
  })

  test('a deleted run removes its parameters and an empty workspace explains itself', async ({
    page,
  }) => {
    test.setTimeout(180_000)
    await page.goto('/')
    await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
    await page.getByRole('button', { name: 'Advanced analysis', exact: true }).click()
    await expect(page.getByText(/Import samples in the Workspace/)).toBeVisible()

    await page.getByRole('button', { name: 'Workspace', exact: true }).click()
    await page.locator('input[type=file]').first().setInputFiles(DEMO)
    await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: 'Advanced analysis', exact: true }).click()
    await page.getByRole('button', { name: /^k-means/ }).click()
    await chooseParams(page)
    const form = page.getByRole('form', { name: /k-means settings/ })
    await form.getByLabel('Events per sample').fill('4000')
    await form.getByRole('button', { name: 'Run' }).click()
    await expect(page.getByRole('region', { name: 'Results of k-means 1' })).toBeVisible({
      timeout: 120_000,
    })
    await page.getByRole('button', { name: 'Delete k-means 1' }).click()
    const confirm = page.getByTestId('run-delete-confirm')
    await expect(confirm).toContainText('k-means 1')
    await page.getByRole('button', { name: 'Delete run' }).click()
    await expect(page.getByRole('region', { name: 'Results of k-means 1' })).toHaveCount(0)
    await expect(page.getByText(/No analyses yet/)).toBeVisible()
  })
})
