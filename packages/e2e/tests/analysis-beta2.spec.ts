import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))
const DONOR1 = fileURLToPath(new URL('../../../demo/beta/data/panel_donor1.fcs', import.meta.url))
const MARKERS = ['CD3', 'CD4', 'CD8', 'CD19', 'CD14']
const SHOTS = fileURLToPath(new URL('../../../demo/out/shots/ana2/', import.meta.url))

async function load(page: Page, file = DEMO, name = 'demo_pbmc') {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.locator('input[type=file]').first().setInputFiles(file)
  await expect(page.getByText(name).first()).toBeVisible({ timeout: 60_000 })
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

async function palette(page: Page, command: string) {
  await page.keyboard.press('ControlOrMeta+k')
  await page.keyboard.type(command)
  await page.keyboard.press('Enter')
}

/** Cluster gates are named by phenotype ("C3 CD4+ …") or "Cluster 3" when no marker stands out. */
const clusterGates = (page: Page) => page.getByTestId(/^tree-C(luster )?\d+( |$)/)

/** Numbers of the tick labels (unicode minus aware). */
const tickValues = async (page: Page, selector: string) =>
  (await page.locator(selector).allTextContents())
    .map((t) => Number(t.replace('−', '-').replace(/[^\d.eE+-]/g, '')))
    .filter(Number.isFinite)

test.describe('analysis beta round 2', () => {
  test('deleting a run asks, removes its gates in one undo step, and never re-attaches them', async ({
    page,
  }) => {
    test.setTimeout(240_000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await load(page)

    const runKmeans = async (k: string) => {
      await page.getByRole('button', { name: /^k-means/ }).click()
      await chooseMarkers(page)
      const form = page.getByRole('form', { name: /k-means settings/ })
      await form.getByLabel('Events per sample').fill('4000')
      await form.getByLabel('Clusters (k)').fill(k)
      await form.getByRole('button', { name: 'Run' }).click()
      await expect(page.getByRole('region', { name: 'Results of k-means 1' })).toBeVisible({
        timeout: 120_000,
      })
    }
    await runKmeans('4')
    const res = page.getByRole('region', { name: 'Results of k-means 1' })
    await res.getByRole('button', { name: 'Make gates from clusters' }).click()
    await expect(res.getByText(/gates? added/)).toBeVisible()
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await expect(clusterGates(page).first()).toBeVisible({ timeout: 15_000 })
    const nGates = await clusterGates(page).count()
    expect(nGates).toBeGreaterThan(0)

    // delete: the dialog lists the derived parameter and the gates
    await page.getByRole('button', { name: 'Advanced analysis', exact: true }).click()
    await page.getByRole('button', { name: 'Delete k-means 1' }).click()
    const dialog = page.getByTestId('run-delete-confirm')
    await expect(dialog).toContainText('Derived parameters removed')
    await expect(dialog).toContainText(/C(luster )?1[ \n]/)
    await expect(dialog).toContainText(`${nGates} gate`)
    await page.screenshot({ path: `${SHOTS}delete_confirm.png` })
    // cancel keeps everything
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(page.getByRole('region', { name: 'Results of k-means 1' })).toBeVisible()
    await page.getByRole('button', { name: 'Delete k-means 1' }).click()
    await page.getByRole('button', { name: 'Delete run' }).click()
    await expect(page.getByText(/No analyses yet/)).toBeVisible()
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await expect(clusterGates(page)).toHaveCount(0)

    // one undo brings back both the run and its gates
    await palette(page, 'Undo')
    await expect(clusterGates(page)).toHaveCount(nGates, { timeout: 15_000 })
    await page.getByRole('button', { name: 'Advanced analysis', exact: true }).click()
    await expect(
      page.getByRole('region', { name: 'Run history' }).getByText('k-means 1'),
    ).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: 'Delete k-means 1' }).click()
    await page.getByRole('button', { name: 'Delete run' }).click()

    // a new run with the same name starts without gates
    await runKmeans('3')
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await expect(
      page.getByTestId('tree-All events').or(page.getByText('All events').first()),
    ).toBeVisible()
    await expect(clusterGates(page)).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('form validation: seed, epochs and the total event cap', async ({ page }) => {
    await load(page)
    await page.getByRole('button', { name: /^UMAP/ }).click()
    await chooseMarkers(page)
    const form = page.getByRole('form', { name: /UMAP settings/ })
    const run = form.getByRole('button', { name: 'Run' })
    const seed = form.getByLabel('Seed')
    await expect(seed).toHaveAttribute('placeholder', '42')
    await expect(run).toBeEnabled()
    for (const [v, msg] of [
      ['-1', /from 0 to 4,294,967,295/],
      ['1e20', /from 0 to 4,294,967,295/],
      ['1.5', /whole number/],
      ['abc', /whole number/],
    ] as const) {
      await seed.fill(v)
      await expect(form.getByRole('alert').filter({ hasText: msg })).toBeVisible()
      await expect(seed).toHaveAttribute('aria-invalid', 'true')
      await expect(run).toBeDisabled()
    }
    await seed.fill('')
    await expect(run).toBeEnabled()

    await form.getByLabel('Epochs').fill('12.5')
    await expect(form.getByRole('alert').filter({ hasText: 'Use a whole number.' })).toBeVisible()
    await expect(run).toBeDisabled()
    await form.getByLabel('Epochs').fill('')

    const cap = form.getByLabel('Events in total')
    await expect(cap).toHaveValue('50000')
    await cap.fill('-100')
    await expect(
      form.getByRole('alert').filter({ hasText: 'Enter a positive whole number.' }),
    ).toBeVisible()
    await expect(run).toBeDisabled()
    await expect(form).not.toContainText('-200 events')
    await cap.fill('5000')
    await expect(run).toBeEnabled()
    // feature transforms default to asinh, documented in the form
    await expect(form.getByLabel('Transform for CD3')).toHaveValue(/asinh|workspace/)
    await expect(form.getByTestId('feature-transform-note')).toContainText('cofactor 150')

    // t-SNE: estimate grows with perplexity and is capped at a day
    await page.getByRole('button', { name: /^t-SNE/ }).click()
    const ts = page.getByRole('form', { name: /t-SNE settings/ })
    const est = async () => (await ts.locator('.fs-an-formfoot [aria-live]').textContent()) ?? ''
    const before = await est()
    await ts.getByLabel('Perplexity').fill('1000')
    await expect.poll(est).not.toBe(before)
    await ts.getByLabel('All', { exact: true }).check()
    await ts.getByLabel('Iterations').fill('5000')
    await expect(ts.getByRole('alert').filter({ hasText: /is estimated at/ })).toBeVisible()
  })

  test('embedding axes include negatives and a gate drawn on the embedding shows in Gating', async ({
    page,
  }) => {
    test.setTimeout(240_000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await load(page)
    await page.getByRole('button', { name: /^UMAP/ }).click()
    await chooseMarkers(page)
    const form = page.getByRole('form', { name: /UMAP settings/ })
    await form.getByLabel('Events in total').fill('3000')
    await form.getByLabel('Epochs').fill('60')
    await form.getByRole('button', { name: 'Run' }).click()
    const res = page.getByRole('region', { name: 'Results of UMAP 1' })
    await expect(res).toBeVisible({ timeout: 120_000 })
    await expect(page.getByTestId('embedding-canvas')).toBeVisible()
    const exX = await tickValues(page, '.fs-an-ticklabel')

    await res.getByRole('button', { name: /Rectangle/ }).click()
    const plot = page.getByRole('application', { name: /Plot of UMAP 1_1 versus UMAP 1_2/ })
    const box = await plot.boundingBox()
    if (!box) throw new Error('plot not rendered')
    // from the left edge: covers the most negative UMAP 1_1 values
    await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.05)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5, { steps: 6 })
    await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.95, { steps: 6 })
    await page.mouse.up()
    await res.getByRole('button', { name: 'Create gate' }).click()
    await expect(res.getByText(/Gate "Selection 1" added/)).toBeVisible()
    await res.getByRole('button', { name: 'Show in Gating' }).click()
    await expect(page.getByTestId('tree-Selection 1')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.fs-g-ticklabel').first()).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('offview-chip')).toHaveCount(0)
    const gx = await tickValues(page, '.fs-g-ticklabel')
    // Gating's axes reach the embedding's negative values (they used to start at 0)
    if (Math.min(...exX) < 0) expect(Math.min(...gx)).toBeLessThan(0)
    await page.screenshot({ path: `${SHOTS}gating_umap_gate.png` })

    // Layout: a plot of the embedded population opens on the embedding's full range too
    await page.getByRole('button', { name: 'Layout editor', exact: true }).click()
    await page.getByTestId('layout-create').click()
    await expect(page.getByTestId('layout-item-plot').first()).toBeVisible()
    const before = await page.getByTestId('layout-item-plot').count()
    await page
      .getByRole('list', { name: 'Populations' })
      .getByText(/embedded subsample/)
      .first()
      .dragTo(page.getByTestId('layout-page'), { targetPosition: { x: 360, y: 140 } })
    await expect(page.getByTestId('layout-item-plot')).toHaveCount(before + 1)
    // the page is one SVG: the embedding plot's axis title and its tick labels
    const svg = page.getByTestId('layout-page').locator('svg').first()
    await expect(svg).toContainText('UMAP 1_1', { timeout: 15_000 })
    const lx = (await svg.locator('text').allTextContents())
      .map((t) => Number(t.replace('−', '-')))
      .filter(Number.isFinite)
    if (Math.min(...exX) < 0) expect(Math.min(...lx)).toBeLessThan(0)
    await page.screenshot({ path: `${SHOTS}layout_umap.png` })
    expect(errors).toEqual([])
  })

  test('MEM ranks CD8 among the top markers of the CD8 T cluster', async ({ page }) => {
    test.skip(!existsSync(DONOR1), 'demo/beta/data panel donors not generated')
    test.setTimeout(300_000)
    await load(page, DONOR1, 'panel_donor1')
    await page.getByRole('button', { name: /^FlowSOM/ }).click()
    const som = page.getByRole('form', { name: /FlowSOM settings/ })
    await som.getByLabel('Metaclusters').fill('8')
    await som.getByRole('button', { name: 'Run' }).click()
    const res = page.getByRole('region', { name: 'Results of FlowSOM 1' })
    await expect(res).toBeVisible({ timeout: 240_000 })
    await res.getByRole('button', { name: 'MEM' }).click()
    const titles = await page.getByTestId('heatmap').locator('rect > title').allTextContents()
    const rx = /^(?:Meta)?[Cc]luster (\d+), (.+?): median ([-\d.]+), MEM ([-\d.]+)$/
    const cells = titles.flatMap((t) => {
      const m = rx.exec(t)
      return m
        ? [{ c: Number(m[1]), marker: m[2] ?? '', median: Number(m[3]), mem: Number(m[4]) }]
        : []
    })
    const cd8 = cells.filter((x) => / · CD8$/.test(x.marker))
    expect(cd8.length).toBeGreaterThan(0)
    // CD8 T: CD8 high and CD4 low
    const cd4 = new Map(cells.filter((x) => / · CD4$/.test(x.marker)).map((x) => [x.c, x.median]))
    const target = cd8
      .filter((x) => (cd4.get(x.c) ?? 0) < x.median)
      .sort((a, b) => b.median - a.median)[0]
    if (!target) throw new Error('no CD8 cluster')
    const up = cells
      .filter((x) => x.c === target.c && x.mem > 0)
      .sort((a, b) => b.mem - a.mem)
      .slice(0, 3)
      .map((x) => x.marker)
    expect(up.some((m) => / · CD8$/.test(m))).toBe(true)
    await page.screenshot({ path: `${SHOTS}mem_heatmap.png`, fullPage: true })
  })

  test('progress names its stage and a run restarted by a reload says so', async ({ page }) => {
    test.setTimeout(300_000)
    await load(page)
    // UMAP: neighbour search is a reported stage
    await page.getByRole('button', { name: /^UMAP/ }).click()
    await chooseMarkers(page)
    const um = page.getByRole('form', { name: /UMAP settings/ })
    await um.getByLabel('Events in total').fill('40000')
    await um.getByRole('button', { name: 'Run' }).click()
    await expect(um.getByTestId('run-progress-text')).toContainText(/Finding neighbours|Epochs/, {
      timeout: 30_000,
    })
    await expect(um.getByTestId('run-progress-text')).toContainText('Epochs', { timeout: 120_000 })
    await um.getByRole('button', { name: 'Cancel UMAP 1' }).click()

    await page.getByRole('button', { name: /^t-SNE/ }).click()
    await chooseMarkers(page)
    const form = page.getByRole('form', { name: /t-SNE settings/ })
    await form.getByLabel('Events in total').fill('20000')
    await form.getByLabel('Iterations').fill('5000')
    await form.getByRole('button', { name: 'Run' }).click()
    const text = form.getByTestId('run-progress-text')
    await expect(text).toContainText(/Affinities|Iterations/, { timeout: 30_000 })
    await expect(text).toContainText('Iterations', { timeout: 120_000 })
    await page.waitForTimeout(3000) // autosave
    await page.reload()
    await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: 'Advanced analysis', exact: true }).click()
    const history = page.getByRole('region', { name: 'Run history' })
    await expect(history.getByTestId('run-restarted')).toHaveText('Restarted after reload', {
      timeout: 60_000,
    })
    await page.screenshot({ path: `${SHOTS}restarted.png` })
    await history.getByRole('button', { name: 'Cancel t-SNE 1' }).click()
  })
})
