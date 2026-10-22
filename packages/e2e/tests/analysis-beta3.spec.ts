import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))
const MARKERS = ['CD3', 'CD4', 'CD8', 'CD19', 'CD14']
const SHOTS = fileURLToPath(new URL('../../../demo/out/shots/ana3/', import.meta.url))

async function load(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.locator('input[type=file]').first().setInputFiles(DEMO)
  await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 60_000 })
  await page.getByRole('button', { name: 'Advanced analysis', exact: true }).click()
  await expect(page.getByTestId('analysis-view')).toBeVisible()
}

async function chooseMarkers(page: Page) {
  const form = page.getByRole('form')
  for (const m of ['FSC-A', 'SSC-A', 'Live']) {
    await form.getByRole('checkbox', { name: new RegExp(`^${m}`) }).uncheck()
  }
  for (const m of MARKERS) await form.getByRole('checkbox', { name: new RegExp(`^${m}`) }).check()
}

async function undo(page: Page) {
  await page.keyboard.press('ControlOrMeta+k')
  await page.keyboard.type('Undo')
  await page.keyboard.press('Enter')
}

/** Cluster gates are named by phenotype ("C3 CD4+ …") or "Cluster 3" when no marker stands out. */
const clusterGates = (page: Page) => page.getByTestId(/^tree-C(luster )?\d+( |$)/)

test.describe('analysis beta round 3', () => {
  test('re-run keeps cluster gates and one undo restores the previous run', async ({ page }) => {
    test.setTimeout(240_000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await load(page)
    await page.getByRole('button', { name: /^k-means/ }).click()
    await chooseMarkers(page)
    const form = page.getByRole('form', { name: /k-means settings/ })
    await form.getByLabel('Events per sample').fill('4000')
    await form.getByLabel('Clusters (k)').fill('4')
    await form.getByRole('button', { name: 'Run' }).click()
    const res = page.getByRole('region', { name: 'Results of k-means 1' })
    await expect(res).toBeVisible({ timeout: 120_000 })
    await res.getByRole('button', { name: 'Make gates from clusters' }).click()
    await expect(res.getByText(/gates? added/)).toBeVisible()
    const history = page.getByRole('region', { name: 'Run history' })
    const time = async () => (await history.locator('tbody tr td').nth(5).textContent()) ?? ''
    const firstTime = await time()
    expect(firstTime).toMatch(/\d( ms| s)/)

    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await expect(clusterGates(page).first()).toBeVisible({ timeout: 15_000 })
    const nGates = await clusterGates(page).count()
    expect(nGates).toBeGreaterThan(1)

    // re-run: the dialog says gates are kept; same settings and seed give the same clusters
    await page.getByRole('button', { name: 'Advanced analysis', exact: true }).click()
    await page.getByRole('button', { name: 'Re-run k-means 1' }).click()
    const dialog = page.getByTestId('run-delete-confirm')
    await expect(dialog).toContainText('its gates are kept')
    await expect(dialog).toContainText(/C(luster )?1[ \n]/)
    await page.getByRole('button', { name: 'Re-run', exact: true }).click()
    await expect(history.getByText('Done')).toBeVisible({ timeout: 120_000 })
    await expect(history.locator('tbody tr')).toHaveCount(1)
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await expect(clusterGates(page)).toHaveCount(nGates, { timeout: 15_000 })

    // a single undo brings back the previous run with all its gates
    await undo(page)
    await expect(page.getByTestId('toast')).toHaveText('Undid: Re-run k-means 1')
    await expect(clusterGates(page)).toHaveCount(nGates)
    await page.getByRole('button', { name: 'Advanced analysis', exact: true }).click()
    await expect(history.locator('tbody tr')).toHaveCount(1)
    await expect(history.getByText('Done')).toBeVisible({ timeout: 60_000 })
    // the restored run keeps its original time, not "saved"
    await expect.poll(time).toBe(firstTime)
    await page.screenshot({ path: `${SHOTS}rerun_undone.png` })

    // the next undo is the step before the re-run
    await undo(page)
    await expect(page.getByTestId('toast')).toHaveText('Undid: Make gates from clusters')
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await expect(clusterGates(page)).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('a selection started in the axis margin still selects; rectangle makes a Rectangle gate', async ({
    page,
  }) => {
    test.setTimeout(240_000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await page.setViewportSize({ width: 1280, height: 720 })
    await load(page)
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.getByRole('button', { name: /^UMAP/ }).click()
    await chooseMarkers(page)
    const form = page.getByRole('form', { name: /UMAP settings/ })
    await form.getByLabel('Events in total').fill('2000')
    await form.getByLabel('Epochs').fill('40')
    await form.getByRole('button', { name: 'Run' }).click()
    const res = page.getByRole('region', { name: 'Results of UMAP 1' })
    await expect(res).toBeVisible({ timeout: 120_000 })
    await expect(res.getByText(/events shown/)).toBeVisible({ timeout: 30_000 })

    await res.getByRole('button', { name: /Rectangle/ }).click()
    const plot = page.getByRole('application', { name: /Plot of UMAP 1_1 versus UMAP 1_2/ })
    await plot.scrollIntoViewIfNeeded()
    const box = await plot.boundingBox()
    if (!box) throw new Error('plot not rendered')
    // start left of the y axis, in the tick-label margin
    await page.mouse.move(box.x + 12, box.y + box.height * 0.1)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.5, { steps: 6 })
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.7, { steps: 6 })
    await page.mouse.up()
    const selForm = res.getByRole('form', { name: 'Create gate from selection' })
    await expect(selForm).toBeVisible()
    // the form is scrolled into view
    await expect(selForm.getByRole('button', { name: 'Create gate' })).toBeInViewport()
    // nothing got text-selected by the drag
    expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).toBe('')
    await page.screenshot({ path: `${SHOTS}margin_selection.png` })
    await selForm.getByRole('button', { name: 'Create gate' }).click()
    await expect(res.getByText(/Gate "Selection 1" added/)).toBeVisible()
    await res.getByRole('button', { name: 'Show in Gating' }).click()
    await expect(page.getByTestId('tree-Selection 1')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText('Rectangle', { exact: true }).first()).toBeVisible({
      timeout: 15_000,
    })
    expect(errors).toEqual([])
  })

  test('merging two clusters is one undo step and keeps the cluster ids', async ({ page }) => {
    test.setTimeout(240_000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await load(page)
    await page.getByRole('button', { name: /^k-means/ }).click()
    await chooseMarkers(page)
    const form = page.getByRole('form', { name: /k-means settings/ })
    await form.getByLabel('Events per sample').fill('4000')
    await form.getByLabel('Clusters (k)').fill('5')
    await form.getByRole('button', { name: 'Run' }).click()
    const res = page.getByRole('region', { name: 'Results of k-means 1' })
    await expect(res).toBeVisible({ timeout: 120_000 })
    await expect(page.getByTestId('heatmap-row')).toHaveCount(5)
    // MEM: cytoMEM-style labels per cluster and numbers in the cells
    await res.getByRole('button', { name: 'MEM' }).click()
    await expect(page.getByTestId('mem-label')).toHaveCount(5)
    await expect(page.getByTestId('mem-label').first()).toContainText(/▲ .* ▼ /)
    await res.getByLabel('Values').check()
    await expect(page.getByTestId('heatmap-value')).toHaveCount(25)
    const nums = await page.getByTestId('heatmap-value').allTextContents()
    expect(nums.every((t) => /^[+-]?\d+$/.test(t))).toBe(true)
    expect(Math.max(...nums.map((t) => Math.abs(Number(t))))).toBe(10)
    await page.getByTestId('mem-labels').scrollIntoViewIfNeeded()
    await page.screenshot({ path: `${SHOTS}mem_labels.png` })
    const merge = res.getByRole('region', { name: 'Merge clusters' })
    await merge.getByRole('checkbox', { name: 'Cluster 1', exact: true }).check()
    await merge.getByRole('checkbox', { name: 'Cluster 2', exact: true }).check()
    await merge.getByRole('button', { name: 'Merge clusters 1, 2' }).click()
    await expect(page.getByTestId('toast')).toContainText('merged into cluster 1', {
      timeout: 120_000,
    })
    const after = page.getByRole('region', { name: 'Results of k-means 1' })
    // cluster 2 is now empty and hidden; ids are not renumbered
    await expect(page.getByTestId('heatmap-row')).toHaveCount(4)
    await expect(page.locator('[data-testid="heatmap-row"][data-cluster="2"]')).toHaveCount(0)
    await expect(after.getByText(/Merged so far: 1\+2/)).toBeVisible()
    await page.screenshot({ path: `${SHOTS}merged.png`, fullPage: true })

    await undo(page)
    await expect(page.getByTestId('toast')).toHaveText('Undid: Merge clusters 1, 2 of k-means 1')
    await expect(page.getByTestId('heatmap-row')).toHaveCount(5, { timeout: 60_000 })
    expect(errors).toEqual([])
  })
})
