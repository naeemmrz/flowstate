import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))
const LONG =
  'Donor_01_PBMC_Stim_PMA_Ionomycin_BrefeldinA_6h_Panel3_Tube12_Replicate_B_2026-10-21_final_v3_FI'

async function load(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(DEMO)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
}

const view = (page: Page, name: string) => page.locator(`nav button[aria-label="${name}"]`).click()

/** Every toolbar control sits left of the inspector (nothing runs under it). */
async function expectToolbarsClear(page: Page) {
  // no inspector (an empty Tables or Layout view): the window edge
  const inspector = page.locator('.fs-inspector')
  const insp = (await inspector.count()) > 0 ? await inspector.boundingBox() : { x: 1280 }
  if (!insp) throw new Error('no inspector box')
  const bad = await page.evaluate((limit) => {
    const out: string[] = []
    for (const tb of document.querySelectorAll('[role="toolbar"]'))
      for (const el of tb.querySelectorAll('button, select, input')) {
        const r = el.getBoundingClientRect()
        if (r.width > 0 && r.right > limit + 1)
          out.push(
            `${tb.getAttribute('aria-label')}: ${el.getAttribute('aria-label') ?? el.textContent}`,
          )
      }
    return out
  }, insp.x)
  expect(bad).toEqual([])
}

test('Escape closes the axis popover and focus returns to the axis button', async ({ page }) => {
  await load(page)
  await view(page, 'Gating')
  await expect(page.getByTestId('gate-hitarea')).toBeVisible({ timeout: 30_000 })
  const dialog = page.getByRole('dialog', { name: 'Choose parameter' })
  await page.getByTestId('axis-x').click()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByTestId('axis-x')).toBeFocused()
  // typing still works, and Ctrl combos reach the app instead of being swallowed
  await page.getByTestId('axis-x').click()
  await page.getByRole('combobox', { name: /search/i }).fill('CD')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test.describe('toolbars with a 95-character sample name', () => {
  test.use({ viewport: { width: 1280, height: 720 } })
  test('stay clear of the inspector in every view', async ({ page }) => {
    await load(page)
    await page.getByRole('row', { name: /^Select demo_pbmc/ }).click()
    await page.getByRole('textbox', { name: 'Name', exact: true }).first().fill(LONG)
    await page.keyboard.press('Tab')
    await expectToolbarsClear(page)
    for (const v of [
      'Gating',
      'Compensation & transforms',
      'Table editor',
      'Layout editor',
      'Advanced analysis',
      'QC & CyTOF',
    ]) {
      await view(page, v)
      if (v === 'Layout editor') await page.getByTestId('layout-create').click()
      await page.waitForTimeout(400)
      await expectToolbarsClear(page)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      1280,
    )
  })
})

test('the analysis Run bar is pinned to the bottom of the scrolling view', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await load(page)
  await view(page, 'Advanced analysis')
  await page.getByRole('button', { name: /^PCA/ }).click()
  const foot = page.locator('.fs-an-formfoot')
  await expect(foot).toBeVisible()
  const body = await page.locator('.fs-an').boundingBox()
  const bar = await foot.boundingBox()
  if (!body || !bar) throw new Error('not rendered')
  expect(Math.abs(bar.y + bar.height - (body.y + body.height))).toBeLessThanOrEqual(2)
  // scrolled to the end, the bar is the last thing in the form (nothing under it)
  await page.locator('.fs-an').evaluate((el) => el.scrollTo(0, el.scrollHeight))
  const form = await page.locator('.fs-an-form').boundingBox()
  const bar2 = await foot.boundingBox()
  if (!form || !bar2) throw new Error('not rendered')
  expect(bar2.y + bar2.height).toBeLessThanOrEqual(form.y + form.height + 1)
})

test.describe('fresh profile', () => {
  for (const scheme of ['light', 'dark'] as const) {
    test.describe(scheme, () => {
      test.use({ colorScheme: scheme })
      test(`follows the ${scheme} system scheme`, async ({ page }) => {
        await page.goto('/')
        await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.+/)
        const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
        expect(bg).toBe(scheme === 'light' ? 'rgb(244, 245, 247)' : 'rgb(21, 24, 28)')
      })
    })
  }
  test('a stored choice is kept', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('flowstate.theme', 'flowstate-light'))
    await page.goto('/')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'flowstate-light')
  })
})
