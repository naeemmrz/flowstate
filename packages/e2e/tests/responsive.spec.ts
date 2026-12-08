import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))
const SHOTS = fileURLToPath(new URL('../../../demo/out/shots/', import.meta.url))

async function load(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(DEMO)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
}

async function toGating(page: Page) {
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByTestId('gate-hitarea')).toBeVisible({ timeout: 30_000 })
}

/** Draw a rectangle with the R key over the middle of the plot; resolves when the gate exists. */
async function drawRect(page: Page) {
  const area = page.getByTestId('gate-hitarea')
  const box = await area.boundingBox()
  if (!box) throw new Error('plot not rendered')
  await area.hover()
  await page.keyboard.press('r')
  const a = { x: box.x + box.width * 0.3, y: box.y + box.height * 0.4 }
  const b = { x: box.x + box.width * 0.6, y: box.y + box.height * 0.7 }
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 5 })
  await page.mouse.move(b.x, b.y, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
}

const sizes = [
  { name: '800x600', width: 800, height: 600, dpr: 1 },
  { name: '1024x768', width: 1024, height: 768, dpr: 1 },
  // 1360x768 at 200 % zoom
  { name: 'zoom200', width: 680, height: 384, dpr: 2 },
]

for (const s of sizes) {
  test.describe(`narrow window ${s.name}`, () => {
    test.use({ viewport: { width: s.width, height: s.height }, deviceScaleFactor: s.dpr })

    test('side panels collapse, the plot stays usable and a gate can be drawn', async ({
      page,
    }) => {
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(String(e)))
      await load(page)
      await toGating(page)
      const stage = await page.locator('.fs-g-main').boundingBox()
      expect(stage?.width ?? 0).toBeGreaterThanOrEqual(s.width * 0.6)
      const plot = await page.getByTestId('gate-hitarea').boundingBox()
      expect(Math.min(plot?.width ?? 0, plot?.height ?? 0)).toBeGreaterThanOrEqual(
        s.height < 500 ? 150 : 240,
      )
      // the toolbar stays a row: no button stacked below another
      const tb = await page.getByRole('toolbar', { name: 'Gating tools' }).boundingBox()
      expect(tb?.height ?? 999).toBeLessThan(90)
      await page.screenshot({ path: `${SHOTS}a4r_${s.name}_gating.png` })

      await drawRect(page)
      // the populations panel opens as an overlay and lists the gate
      await page.getByRole('button', { name: 'Samples and populations' }).click()
      await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
      await expect(page.getByTestId('tree-Gate 1')).toBeInViewport()
      await page.screenshot({ path: `${SHOTS}a4r_${s.name}_left.png` })
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('tree-Gate 1')).toBeHidden()

      // the inspector opens as an overlay too
      await page.getByRole('button', { name: 'Inspector', exact: true }).click()
      await expect(page.getByLabel('Inspector')).toBeVisible()
      await expect(page.getByLabel('Inspector')).toBeInViewport({ ratio: 0.9 })
      await page.screenshot({ path: `${SHOTS}a4r_${s.name}_inspector.png` })
      await page.keyboard.press('Escape')
      await expect(page.getByLabel('Inspector')).toBeHidden()

      // workspace: every column reachable by scrolling sideways, actions in view
      await page.getByRole('button', { name: 'Workspace', exact: true }).click()
      const wrap = page.locator('.fsx-ws-table-wrap')
      await expect(wrap).toBeVisible()
      const fits = await wrap.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
      if (!fits) {
        await wrap.evaluate((el) => {
          el.scrollLeft = el.scrollWidth
        })
        expect(await wrap.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
      }
      await expect(page.getByRole('columnheader', { name: /Events/i })).toBeVisible()
      await page.screenshot({ path: `${SHOTS}a4r_${s.name}_workspace.png` })
      const vw = s.width
      for (const b of await page
        .getByRole('toolbar', { name: 'Workspace actions' })
        .getByRole('button')
        .all()) {
        const r = await b.boundingBox()
        if (r) expect(r.x + r.width).toBeLessThanOrEqual(vw + 1)
      }
      expect(errors).toEqual([])
    })
  })
}

test.describe('Layout and Analysis at 1280x720', () => {
  test.use({ viewport: { width: 1280, height: 720 } })

  test('the Layout toolbar keeps to two rows with Export on the first, and the page fits the canvas', async ({
    page,
  }) => {
    await load(page)
    await page.getByRole('button', { name: 'Layout', exact: true }).click()
    await page.getByTestId('layout-create').click()
    await expect(page.getByTestId('layout-item-plot')).toBeVisible()
    const tb = page.getByRole('toolbar', { name: 'Layout toolbar' })
    const box = await tb.boundingBox()
    // two rows of 24 px buttons plus padding; a third row would pass 80
    expect(box?.height ?? 999).toBeLessThan(70)
    const exp = await page.getByTestId('layout-export').boundingBox()
    const sample = await page.getByTestId('layout-sample').boundingBox()
    expect(exp && sample && Math.abs(exp.y - sample.y) < 8).toBe(true)
    await expect(page.getByTestId('layout-export')).toBeInViewport()
    // default zoom is fit to width: the page spans the canvas less its padding
    const canvas = await page.getByTestId('layout-scroll').evaluate((el) => el.clientWidth)
    const pg = await page.getByTestId('layout-page').boundingBox()
    expect(pg?.width ?? 0).toBeGreaterThan(canvas * 0.85)
    expect(pg?.width ?? 999).toBeLessThanOrEqual(canvas)
    await page.screenshot({ path: `${SHOTS}a4r_1280_layout.png` })
  })

  test('the Analysis validation message sits in the Run bar, in view', async ({ page }) => {
    await load(page)
    await page.getByRole('button', { name: 'Analysis', exact: true }).click()
    await page.getByRole('button', { name: /^PCA/ }).click()
    const form = page.getByRole('form', { name: /PCA settings/ })
    await form.getByRole('button', { name: 'None', exact: true }).click()
    const hint = form.getByTestId('run-hint')
    await expect(hint).toHaveText('Tick at least one marker.')
    await expect(hint).toBeInViewport({ ratio: 1 })
    const run = await form.getByRole('button', { name: 'Run' }).boundingBox()
    const h = await hint.boundingBox()
    // beside Run, not on a line under it
    expect(run && h && h.y < run.y + run.height).toBe(true)
    await expect(form.getByRole('button', { name: 'Run' })).toBeDisabled()
    await page.screenshot({ path: `${SHOTS}a4r_1280_analysis_hint.png` })
  })
})

test.describe('Analysis at 1024x576 and 125 % zoom', () => {
  test.use({ viewport: { width: 1024, height: 576 }, deviceScaleFactor: 1.25 })
  test('the form opens with its settings above the Run bar and the message in view', async ({
    page,
  }) => {
    await load(page)
    await page.getByRole('button', { name: 'Analysis', exact: true }).click()
    await page.getByRole('button', { name: /^PCA/ }).click()
    const form = page.getByRole('form', { name: /PCA settings/ })
    // the form scrolled up: its Settings legend is on screen without the user scrolling
    await expect(form.getByText('Settings', { exact: true })).toBeInViewport()
    await form.getByRole('button', { name: 'None', exact: true }).click()
    await expect(form.getByTestId('run-hint')).toBeInViewport({ ratio: 1 })
  })
})

test.describe('wide window', () => {
  test.use({ viewport: { width: 1360, height: 768 } })
  test('panels stay docked', async ({ page }) => {
    await load(page)
    await toGating(page)
    await expect(page.getByRole('complementary', { name: 'Samples and populations' })).toBeVisible()
    await expect(page.getByLabel('Inspector')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Samples and populations' })).toHaveCount(0)
  })
})
