import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))
const DONORS = [1, 2, 3, 4].map((i) =>
  fileURLToPath(new URL(`../../../demo/beta/data/panel_donor${i}.fcs`, import.meta.url)),
)
const MARKERS = ['CD3', 'CD4', 'CD8', 'CD19', 'CD14']

async function loadDemo(page: Page) {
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

test.describe('analysis runs', () => {
  test('invalid parameters show inline messages and disable Run', async ({ page }) => {
    await loadDemo(page)
    await page.getByRole('button', { name: /^k-means/ }).click()
    await chooseParams(page)
    const km = page.getByRole('form', { name: /k-means settings/ })
    const run = km.getByRole('button', { name: 'Run' })
    await expect(run).toBeEnabled()
    await km.getByLabel('Clusters (k)').fill('0')
    await expect(km.getByRole('alert').filter({ hasText: 'Must be at least 2.' })).toBeVisible()
    await expect(km.getByLabel('Clusters (k)')).toHaveAttribute('aria-invalid', 'true')
    await expect(run).toBeDisabled()
    await km.getByLabel('Events per sample').fill('1000')
    await km.getByLabel('Clusters (k)').fill('500')
    await expect(km.getByRole('alert').filter({ hasText: /At most 100 / })).toBeVisible()
    await expect(run).toBeDisabled()
    await km.getByLabel('Clusters (k)').fill('8')
    await expect(run).toBeEnabled()

    await page.getByRole('button', { name: /^t-SNE/ }).click()
    const ts = page.getByRole('form', { name: /t-SNE settings/ })
    await ts.getByLabel('Perplexity').fill('-5')
    await expect(ts.getByRole('alert').filter({ hasText: 'Must be at least 2.' })).toBeVisible()
    await expect(ts.getByRole('button', { name: 'Run' })).toBeDisabled()

    await page.getByRole('button', { name: /^FlowSOM/ }).click()
    const som = page.getByRole('form', { name: /FlowSOM settings/ })
    await som.getByLabel('Grid width').fill('3')
    await som.getByLabel('Grid height').fill('3')
    await som.getByLabel('Metaclusters').fill('20')
    await expect(som.getByRole('alert').filter({ hasText: /At most 9 / })).toBeVisible()
    await expect(som.getByRole('button', { name: 'Run' })).toBeDisabled()

    await page.getByRole('button', { name: /^PhenoGraph/ }).click()
    const pg = page.getByRole('form', { name: /PhenoGraph settings/ })
    await pg.getByLabel('Resolution').fill('-1')
    await expect(pg.getByRole('alert').filter({ hasText: /at least 0.05/ })).toBeVisible()
    await expect(pg.getByRole('button', { name: 'Run' })).toBeDisabled()
  })

  test('a long run shows progress, keeps Gating usable, and can be cancelled', async ({ page }) => {
    test.setTimeout(240_000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await loadDemo(page)
    await page.getByRole('button', { name: /^t-SNE/ }).click()
    await chooseParams(page)
    const form = page.getByRole('form', { name: /t-SNE settings/ })
    await form.getByLabel('Events in total').fill('20000')
    await form.getByLabel('Iterations').fill('5000')
    await form.getByRole('button', { name: 'Run' }).click()
    const bar = form.getByRole('progressbar', { name: /Progress of t-SNE 1/ })
    await expect(bar).toBeVisible({ timeout: 30_000 })
    await expect(form.getByTestId('run-progress-text')).toContainText(/elapsed/)
    await expect
      .poll(async () => Number(await bar.getAttribute('aria-valuenow')), { timeout: 60_000 })
      .toBeGreaterThan(0)

    // Gating keeps working while the fit runs in its own worker
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await expect(page.getByText('Preparing axes…')).toHaveCount(0, { timeout: 15_000 })
    await page.getByTestId('tool-rect').click()
    const box = await page.getByTestId('gate-hitarea').boundingBox({ timeout: 15_000 })
    if (!box) throw new Error('plot not rendered')
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.6, { steps: 5 })
    await page.mouse.up()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('tree-Gate 1')).toBeVisible({ timeout: 15_000 })
    await page.screenshot({ path: '../../demo/out/shots/ana/gating_while_running.png' })

    // still running: cancel from the Runs list
    await page.getByRole('button', { name: 'Advanced analysis', exact: true }).click()
    const history = page.getByRole('region', { name: 'Run history' })
    await expect(history.getByRole('progressbar', { name: /Progress of t-SNE 1/ })).toBeVisible()
    await page.screenshot({ path: '../../demo/out/shots/ana/running_progress.png' })
    await history.getByRole('button', { name: 'Cancel t-SNE 1' }).click()
    await expect(history.getByText('t-SNE 1')).toHaveCount(0, { timeout: 10_000 })
    await expect(page.getByText(/No analyses yet/)).toBeVisible()

    // the engine is fine afterwards: a quick run completes
    await page.getByRole('button', { name: /^PCA/ }).click()
    await chooseParams(page)
    const pca = page.getByRole('form', { name: /PCA settings/ })
    await pca.getByRole('button', { name: 'Run' }).click()
    const res = page.getByRole('region', { name: 'Results of PCA 1' })
    await expect(res).toBeVisible({ timeout: 60_000 })
    // two of five components explain only part of the total variance
    const ev = res.getByRole('region', { name: 'Explained variance' })
    const num = (t: string | null) => Number(/(\d+(?:\.\d+)?)%/.exec(t ?? '')?.[1])
    const total = num(await ev.getByTestId('pca-total').textContent())
    const bars = (await ev.locator('.fs-an-barvalue').allTextContents()).map(num)
    expect(bars).toHaveLength(2)
    expect(total).toBeLessThan(100)
    expect(Math.abs((bars[0] ?? 0) + (bars[1] ?? 0) - total)).toBeLessThan(0.2)
    expect(errors).toEqual([])
  })

  test('a run brought back by undo is restored from the saved result', async ({ page }) => {
    test.setTimeout(180_000)
    await loadDemo(page)
    await page.getByRole('button', { name: /^PhenoGraph/ }).click()
    await chooseParams(page)
    const form = page.getByRole('form', { name: /PhenoGraph settings/ })
    await form.getByLabel('Events per sample').fill('3000')
    await form.getByRole('button', { name: 'Run' }).click()
    await expect(page.getByRole('region', { name: 'Results of PhenoGraph 1' })).toBeVisible({
      timeout: 120_000,
    })
    const history = page.getByRole('region', { name: 'Run history' })
    await expect(history.getByRole('row', { name: /PhenoGraph 1/ })).toContainText(/3,000 of/)
    await page.waitForTimeout(1000) // the result is written to the cache in the background
    await history.getByRole('button', { name: 'Delete PhenoGraph 1' }).click()
    await page.getByRole('button', { name: 'Delete run' }).click()
    await expect(history.getByText('PhenoGraph 1')).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+k')
    await page.keyboard.type('Undo')
    await page.keyboard.press('Enter')
    // restored from the cache, still showing the time the run took
    await expect(
      history
        .getByRole('row', { name: /PhenoGraph 1/ })
        .getByTitle('Restored from the saved result; not recomputed'),
    ).toContainText(/\d (ms|s)$/, { timeout: 30_000 })
    await expect(page.getByTestId('heatmap')).toBeVisible()
  })

  test('reload restores finished runs from the saved results', async ({ page }) => {
    test.setTimeout(240_000)
    await loadDemo(page)
    await page.getByRole('button', { name: /^k-means/ }).click()
    await chooseParams(page)
    const form = page.getByRole('form', { name: /k-means settings/ })
    await form.getByLabel('Events per sample').fill('4000')
    await form.getByRole('button', { name: 'Run' }).click()
    await expect(page.getByRole('region', { name: 'Results of k-means 1' })).toBeVisible({
      timeout: 120_000,
    })
    const history = page.getByRole('region', { name: 'Run history' })
    // labels were spread to every event; the fit used 4,000
    await expect(history.getByRole('row', { name: /k-means 1/ })).toContainText(/4,000 of/)

    // let the autosave land, then reopen
    await page.waitForTimeout(3000)
    await page.reload()
    await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: 'Advanced analysis', exact: true }).click()
    await expect(page.getByRole('region', { name: 'Results of k-means 1' })).toBeVisible({
      timeout: 60_000,
    })
    await expect(
      history
        .getByRole('row', { name: /k-means 1/ })
        .getByTitle('Restored from the saved result; not recomputed'),
    ).toContainText(/\d (ms|s)$/)
    await expect(page.getByTestId('heatmap')).toBeVisible()
    await page.screenshot({ path: '../../demo/out/shots/ana/reload_restored.png' })
  })

  test('multi-sample forms default to the whole group and show every name at 1280 px', async ({
    page,
  }) => {
    test.skip(!DONORS.every((f) => existsSync(f)), 'demo/beta/data panel donors not generated')
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/')
    await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
    await page.locator('input[type=file]').first().setInputFiles(DONORS)
    for (const i of [1, 2, 3, 4])
      await expect(page.getByText(`panel_donor${i}`).first()).toBeVisible({ timeout: 120_000 })
    await page.getByRole('button', { name: 'Advanced analysis', exact: true }).click()
    await page.getByRole('button', { name: /^FlowSOM/ }).click()
    const form = page.getByRole('form', { name: /FlowSOM settings/ })
    for (const i of [1, 2, 3, 4]) {
      const name = form.getByText(new RegExp(`^panel_donor${i}`))
      await expect(name).toBeVisible()
      // the whole name is laid out (no clipping)
      expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    }
    await expect(form.getByRole('checkbox', { name: /^panel_donor/ })).toHaveCount(4)
    for (const cb of await form.getByRole('checkbox', { name: /^panel_donor/ }).all())
      await expect(cb).toBeChecked()
    await page.screenshot({ path: '../../demo/out/shots/ana/form_4donors_1280.png' })
  })
})
