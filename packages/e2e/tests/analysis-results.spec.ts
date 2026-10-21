import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))
const MARKERS = ['CD3', 'CD4', 'CD8', 'CD19', 'CD14']
const SHOTS = fileURLToPath(new URL('../../../demo/out/shots/ana-res/', import.meta.url))

async function loadDemo(page: Page) {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.locator('input[type=file]').first().setInputFiles(DEMO)
  await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Advanced analysis', exact: true }).click()
  await expect(page.getByTestId('analysis-view')).toBeVisible()
}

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

test.describe('analysis results', () => {
  test('cluster gates are idempotent; abundance table and CSV', async ({ page }) => {
    test.setTimeout(240_000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await loadDemo(page)

    await page.getByRole('button', { name: /^FlowSOM/ }).click()
    await chooseParams(page)
    const som = page.getByRole('form', { name: /FlowSOM settings/ })
    await som.getByLabel('Events per sample').fill('5000')
    await som.getByLabel('Grid width').fill('5')
    await som.getByLabel('Grid height').fill('5')
    await som.getByLabel('Metaclusters').fill('6')
    await som.getByRole('button', { name: 'Run' }).click()

    const res = page.getByRole('region', { name: 'Results of FlowSOM 1' })
    await expect(res).toBeVisible({ timeout: 120_000 })
    // computed on a subsample, labels propagated to every event
    await expect(res.getByTestId('run-coverage')).toContainText(/computed on 5,000 of 50,000/)
    await expect(page.getByTestId('heatmap-col')).toHaveCount(5)

    // heatmap fills the section and keeps every column label inside the SVG
    const svg = await page.getByTestId('heatmap').boundingBox()
    const section = await page.getByRole('region', { name: 'Cluster heatmap' }).boundingBox()
    if (!svg || !section) throw new Error('heatmap not rendered')
    // 5 markers: cells grow to their maximum width instead of staying at the old fixed 30 px
    expect(svg.width).toBeGreaterThan(128 + 5 * 60)
    expect(svg.width).toBeLessThanOrEqual(section.width)
    for (const lab of await page.getByTestId('heatmap-col').all()) {
      const b = await lab.boundingBox()
      if (!b) throw new Error('label not rendered')
      expect(b.x + b.width).toBeLessThanOrEqual(svg.x + svg.width + 1)
      expect(b.y + b.height).toBeLessThanOrEqual(svg.y + svg.height + 1)
    }

    await res.getByRole('button', { name: 'Make gates from clusters' }).click()
    // one of the six metaclusters holds < 0.1% of events: flagged and skipped
    await expect(res.getByTestId('tiny-clusters')).toContainText('Metacluster 5')
    await expect(res.getByText(/^5 gates added\. 1 near-empty metacluster/)).toBeVisible()
    await res.getByRole('button', { name: 'Make gates from clusters' }).click()
    await expect(res.getByText(/5 gates already present/)).toBeVisible()

    // abundance table + CSV export
    await res.getByLabel('Table').check()
    const table = page.getByTestId('abundance-table')
    await expect(table).toBeVisible({ timeout: 30_000 })
    await expect(table.locator('tbody tr')).toHaveCount(1)
    const dl = page.waitForEvent('download')
    await res.getByRole('button', { name: /Export CSV/ }).click()
    const file = await (await dl).path()
    const csv = readFileSync(file, 'utf8').trim().split('\n')
    expect(csv[0]).toBe('sample,cluster,count,percent')
    expect(csv).toHaveLength(7)
    const total = csv.slice(1).reduce((a, l) => a + Number(l.split(',')[2]), 0)
    expect(total).toBe(50_000)
    await page.screenshot({ path: `${SHOTS}flowsom_results_1280.png`, fullPage: true })

    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await expect(page.getByTestId('tree-FlowSOM 1 · Metacluster 1')).toHaveCount(1, {
      timeout: 15_000,
    })
    await expect(page.getByTestId('tree-FlowSOM 1 · Metacluster 6')).toHaveCount(1)
    await expect(page.getByTestId('tree-FlowSOM 1 · Metacluster 5')).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('subsampled embedding: gate under embedded subsample, legend in data units; PCA variance', async ({
    page,
  }) => {
    test.setTimeout(240_000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await loadDemo(page)

    await page.getByRole('button', { name: /^UMAP/ }).click()
    await chooseParams(page)
    const form = page.getByRole('form', { name: /UMAP settings/ })
    await form.getByLabel('Events in total').fill('3000')
    await form.getByLabel('Epochs').fill('40')
    await form.getByRole('button', { name: 'Run' }).click()
    const res = page.getByRole('region', { name: 'Results of UMAP 1' })
    await expect(res).toBeVisible({ timeout: 120_000 })
    await expect(res.getByTestId('run-coverage')).toContainText(/computed on 3,000 of 50,000/)

    // colour by a marker: legend ticks are data values (asinh/logicle ticks), not 0..1
    await res.getByLabel('Colour by').selectOption('CD3')
    const legend = res.getByTestId('colour-legend')
    await expect(legend).toBeVisible({ timeout: 30_000 })
    const ticks = await legend.locator('.fs-an-colourscale-tick').allTextContents()
    expect(ticks.length).toBeGreaterThan(1)
    expect(ticks.some((t) => /\d{2,}|10\S/.test(t))).toBe(true)

    await res.getByRole('button', { name: /Rectangle/ }).click()
    await expect(res.getByTestId('embedded-hint')).toBeVisible()
    const plot = page.getByRole('application', { name: /Plot of UMAP 1_1 versus UMAP 1_2/ })
    const box = await plot.boundingBox()
    if (!box) throw new Error('plot not rendered')
    await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.15)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 6 })
    await page.mouse.move(box.x + box.width * 0.85, box.y + box.height * 0.85, { steps: 6 })
    await page.mouse.up()
    await expect(res.getByTestId('embedded-note')).toBeVisible()
    await page.screenshot({ path: `${SHOTS}umap_embedded_gate_1280.png`, fullPage: true })
    await res.getByRole('button', { name: 'Create gate' }).click()
    await expect(res.getByText(/Gate "Selection 1" added/)).toBeVisible()

    // ---- PCA: variance is a share of the total, so PC1+PC2 < 100%
    await page.getByRole('button', { name: /^PCA/ }).click()
    await chooseParams(page)
    await page
      .getByRole('form', { name: /PCA settings/ })
      .getByRole('button', { name: 'Run' })
      .click()
    const pca = page.getByRole('region', { name: 'Results of PCA 1' })
    await expect(pca).toBeVisible({ timeout: 120_000 })
    const txt = (await pca.getByTestId('pca-total').textContent()) ?? ''
    const pct = Number(/([\d.]+)%/.exec(txt)?.[1])
    expect(pct).toBeGreaterThan(0)
    expect(pct).toBeLessThan(100)

    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await expect(page.getByTestId('tree-UMAP 1 · embedded subsample')).toBeVisible({
      timeout: 15_000,
    })
    await expect(page.getByTestId('tree-Selection 1')).toBeVisible()
    expect(errors).toEqual([])
  })
})
