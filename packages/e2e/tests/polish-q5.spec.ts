import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))
const SHOTS = '../../demo/out/shots/q5'
const SIZES = [
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
]

async function loadDemo(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'demo_pbmc.fcs',
      mimeType: 'application/octet-stream',
      buffer: readFileSync(DEMO),
    })
  await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
}

for (const vp of SIZES) {
  test.describe(`round-5 polish at ${vp.width}x${vp.height}`, () => {
    test.use({ viewport: vp })

    test('every rail label fits the rail', async ({ page }) => {
      await loadDemo(page)
      const labels = await page
        .locator('.fs-rail-label')
        .evaluateAll((els) =>
          els.map((e) => ({ t: e.textContent, over: e.scrollWidth - e.clientWidth })),
        )
      expect(labels.length).toBeGreaterThan(5)
      for (const l of labels) expect(l.over, String(l.t)).toBeLessThanOrEqual(0)
      await page.screenshot({ path: `${SHOTS}/rail-${vp.width}.png` })
    })

    test('status bar shows the release version', async ({ page }) => {
      await loadDemo(page)
      const v = JSON.parse(
        readFileSync(
          fileURLToPath(
            new URL('../../../apps/desktop/src-tauri/tauri.conf.json', import.meta.url),
          ),
          'utf8',
        ),
      ).version as string
      await expect(page.getByTestId('engine-status')).toContainText(`engine v${v}`)
    })

    test('a table on a full page gets a third of it; Tidy agrees; template field fits', async ({
      page,
    }) => {
      await loadDemo(page)
      await page.getByRole('button', { name: 'Layout editor', exact: true }).click()
      await page.getByTestId('layout-create').click()
      await expect(page.getByTestId('layout-item-plot')).toBeVisible()
      await page.getByTestId('layout-add-grid').click()
      await page.getByTestId('layout-add-plot').click()
      await page.getByRole('button', { name: 'Table', exact: true }).click()
      const frac = async () =>
        page.evaluate(() => {
          const t = document.querySelector('[data-testid="layout-item-table"]')
          const pg = t?.closest('[data-testid]')?.parentElement
          const tr = t?.getBoundingClientRect()
          const paper = [...document.querySelectorAll('*')]
            .filter((e) => e.contains(t) && e !== t)
            .map((e) => e.getBoundingClientRect())
            .filter((r) => r.width > 200 && r.height > 200)
            .sort((a, b) => a.width * a.height - b.width * b.height)[0]
          void pg
          return tr && paper ? tr.height / paper.height : 0
        })
      const clear = async () =>
        page.locator('[data-testid^="layout-item-"]').evaluateAll((els) => {
          const r = els.map((e) => e.getBoundingClientRect())
          return r.every((a, i) =>
            r
              .slice(i + 1)
              .every(
                (b) =>
                  !(
                    a.x < b.x + b.width - 1 &&
                    a.x + a.width > b.x + 1 &&
                    a.y < b.y + b.height - 1 &&
                    a.y + a.height > b.y + 1
                  ),
              ),
          )
        })
      // Re-tiling happens after the new item is measured; allow for a loaded machine.
      await expect.poll(frac, { timeout: 15_000 }).toBeGreaterThan(0.3)
      await expect.poll(clear, { timeout: 15_000 }).toBe(true)
      await page.waitForTimeout(800)
      await page.screenshot({ path: `${SHOTS}/layout-table-${vp.width}.png` })
      await page.getByTestId('layout-arrange').click()
      await expect.poll(frac, { timeout: 15_000 }).toBeGreaterThan(0.3)
      await expect.poll(clear, { timeout: 15_000 }).toBe(true)
      const field = page.getByLabel('Template name')
      const over = await field.evaluate((e) => {
        const i = e as HTMLInputElement
        return i.scrollWidth - i.clientWidth
      })
      expect(over).toBeLessThanOrEqual(0)
      expect((await field.getAttribute('placeholder')) ?? '').toBe('Name…')
    })

    test('a toast over a dialog does not cover its footer', async ({ page }) => {
      await loadDemo(page)
      await page.evaluate(() => {
        const d = document.createElement('dialog')
        d.id = 'probe'
        d.innerHTML =
          '<div style="width:420px;height:300px;position:relative"><button id="pb" style="position:absolute;left:8px;bottom:8px">OK</button></div>'
        document.body.append(d)
        d.showModal()
        const t = document.createElement('div')
        t.className = 'fs-toast'
        t.id = 'pt'
        t.textContent = 'Saved something'
        document.body.append(t)
      })
      const t = (await page.locator('#pt').boundingBox()) as { y: number; height: number }
      const b = (await page.locator('#pb').boundingBox()) as { y: number; height: number }
      expect(t.y + t.height).toBeLessThan(b.y)
      expect(t.y).toBeLessThan(40)
      await page.screenshot({ path: `${SHOTS}/toast-dialog-${vp.width}.png` })
    })
  })
}

for (const scheme of ['light', 'dark'] as const) {
  test(`new round-5 surfaces in ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.goto('/')
    await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
    await expect(page.getByTestId('getting-started')).toBeVisible()
    await page.screenshot({ path: `${SHOTS}/getting-started-${scheme}.png` })
    await loadDemo(page)
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await expect(page.getByTestId('gate-hitarea').first()).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('preset-apply-open').click()
    await page.screenshot({ path: `${SHOTS}/apply-preset-${scheme}.png` })
  })
}
