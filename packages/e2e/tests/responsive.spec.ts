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
