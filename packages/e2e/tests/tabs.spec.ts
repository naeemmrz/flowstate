import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, type FrameLocator, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

// FlowState's own tab bar is off for the rest of the suite (playwright.config.ts): turn it on.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem('flowstate.tabs.off'))
  await page.setViewportSize({ width: 1440, height: 900 })
})

const tabs = (page: Page) => page.getByTestId('tab')
const frameOf = (page: Page, i: number): FrameLocator =>
  page.frameLocator(`[data-testid="tab-frame"] >> nth=${i}`)
const activeFrame = (page: Page): FrameLocator => page.frameLocator('.fs-tabpanel.is-active iframe')

async function load(f: FrameLocator, name: string) {
  await expect(f.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await f
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name, mimeType: 'application/octet-stream', buffer: readFileSync(DEMO) })
  await expect(f.getByText(name.replace('.fcs', '')).first()).toBeVisible({ timeout: 30_000 })
}

test('tabs: two projects side by side, each with its own data, back after a reload', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.goto('/')
  await expect(tabs(page)).toHaveCount(1)
  await load(frameOf(page, 0), 'first.fcs')

  // + opens an empty tab in front
  await page.getByTestId('tab-new').click()
  await expect(tabs(page)).toHaveCount(2)
  await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true')
  const second = frameOf(page, 1)
  await expect(second.getByTestId('getting-started')).toBeVisible({ timeout: 30_000 })
  await expect(tabs(page).nth(1)).toContainText('New tab')
  await load(second, 'second.fcs')
  // a project never saved to a file is named after its first sample
  await expect(tabs(page).nth(1)).toContainText('second')
  await expect(tabs(page).nth(0)).toContainText('first')
  await expect(second.getByText('first', { exact: true })).toHaveCount(0)

  // clicking a tab brings its project to the front, untouched
  await tabs(page).nth(0).click()
  await expect(tabs(page).nth(0)).toHaveAttribute('aria-selected', 'true')
  await expect(activeFrame(page).getByText('first').first()).toBeVisible()
  await expect(activeFrame(page).getByText('second', { exact: true })).toHaveCount(0)

  // a tab shortcut pressed inside the app switches tabs (Alt+PageDown: next)
  await activeFrame(page)
    .locator('body')
    .click({ position: { x: 600, y: 400 } })
  await page.keyboard.press('Alt+PageDown')
  await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true')

  // gating works inside a tab: draw a rectangle
  await page.keyboard.press('2')
  const plot = activeFrame(page).getByTestId('gate-hitarea').first()
  await expect(plot).toBeVisible({ timeout: 15_000 })
  await activeFrame(page).getByTestId('tool-rect').click()
  const box = await plot.boundingBox()
  if (!box) throw new Error('no plot')
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await expect(activeFrame(page).getByTestId('tree-Gate 1')).toBeVisible()

  // a reload brings both tabs back with their own projects
  await page.waitForTimeout(1500)
  await page.reload()
  await expect(tabs(page)).toHaveCount(2)
  await expect(frameOf(page, 0).getByText('first').first()).toBeVisible({ timeout: 30_000 })
  await expect(frameOf(page, 1).getByText('second').first()).toBeVisible({ timeout: 30_000 })
  // the gate drawn in the second tab is still there (Gating: key 2 in that tab)
  await tabs(page).nth(1).click()
  await activeFrame(page)
    .locator('body')
    .click({ position: { x: 600, y: 400 } })
  await page.keyboard.press('2')
  await expect(activeFrame(page).getByTestId('tree-Gate 1')).toBeVisible({ timeout: 15_000 })
})

test('tabs: closing asks about unsaved changes; Cancel keeps the tab, the last tab is replaced', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.goto('/')
  await load(frameOf(page, 0), 'keep.fcs')
  await page.getByTestId('tab-new').click()
  await expect(tabs(page)).toHaveCount(2)
  await expect(frameOf(page, 1).getByTestId('getting-started')).toBeVisible({ timeout: 30_000 })

  // an empty tab closes at once
  await tabs(page).nth(1).getByTestId('tab-close').click()
  await expect(tabs(page)).toHaveCount(1)

  // the tab with data asks first (it was never saved to a file)
  await expect(tabs(page).nth(0)).toHaveClass(/is-dirty/)
  await tabs(page).nth(0).getByTestId('tab-close').click()
  const f = frameOf(page, 0)
  await expect(f.getByText(/Save changes to/)).toBeVisible()
  // the default (focused) answer is Save, never "Don't save"; the bar waits meanwhile
  await expect(f.getByRole('button', { name: 'Save', exact: true })).toBeFocused()
  await expect(page.getByTestId('tabbar')).toHaveAttribute('inert', '')
  await f.getByRole('button', { name: 'Cancel' }).click()
  await expect(tabs(page)).toHaveCount(1)
  await expect(f.getByText('keep').first()).toBeVisible()

  // Don't save: the tab goes and an empty one takes its place
  await tabs(page).nth(0).getByTestId('tab-close').click()
  await f.getByRole('button', { name: "Don't save" }).click()
  await expect(tabs(page)).toHaveCount(1)
  await expect(tabs(page).nth(0)).toContainText('New tab', { timeout: 30_000 })
})

test('tabs: a tab moves to a window of its own, and the project goes with it', async ({ page }) => {
  test.setTimeout(120_000)
  await page.goto('/')
  await load(frameOf(page, 0), 'travel.fcs')
  await page.getByTestId('tab-new').click()
  await expect(tabs(page)).toHaveCount(2)
  await expect(frameOf(page, 1).getByTestId('getting-started')).toBeVisible({ timeout: 30_000 })
  await tabs(page).nth(0).click({ button: 'right' })
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByTestId('tab-move-window').click(),
  ])
  // this window keeps the other tab; the first tab is gone from it
  await expect(tabs(page)).toHaveCount(1)
  await expect(tabs(page).nth(0)).toContainText('New tab')
  // the new window has the project, unsaved changes and all
  await popup.waitForLoadState()
  await expect(popup.getByTestId('tab')).toHaveCount(1, { timeout: 30_000 })
  await expect(
    popup.frameLocator('[data-testid="tab-frame"]').getByText('travel').first(),
  ).toBeVisible({
    timeout: 30_000,
  })
  await expect(popup.getByTestId('tab').first()).toContainText('travel')
})

test('tabs: the only tab cannot be moved out (it already is a window); closing it replaces it', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.goto('/')
  await load(frameOf(page, 0), 'solo.fcs')
  await tabs(page).nth(0).click({ button: 'right' })
  await expect(page.getByTestId('tab-menu-close')).toBeVisible()
  await expect(page.getByTestId('tab-move-window')).toHaveCount(0)
  // a page the browser did not open cannot close itself: the last tab is replaced by an empty one
  await page.getByTestId('tab-menu-close').click()
  await frameOf(page, 0).getByRole('button', { name: "Don't save" }).click()
  await expect(tabs(page)).toHaveCount(1)
  await expect(tabs(page).nth(0)).toContainText('New tab', { timeout: 30_000 })
})

test('tabs: the last tab of a window FlowState opened closes that window', async ({ page }) => {
  test.setTimeout(120_000)
  await page.goto('/')
  await load(frameOf(page, 0), 'one.fcs')
  await page.getByTestId('tab-new').click()
  await expect(tabs(page)).toHaveCount(2)
  await expect(frameOf(page, 1).getByTestId('getting-started')).toBeVisible({ timeout: 30_000 })
  await tabs(page).nth(0).click({ button: 'right' })
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByTestId('tab-move-window').click(),
  ])
  await popup.waitForLoadState()
  await expect(popup.getByTestId('tab')).toHaveCount(1, { timeout: 30_000 })
  await expect(popup.getByTestId('tab').first()).toContainText('one', { timeout: 30_000 })
  // closing its only tab closes the window
  const closed = popup.waitForEvent('close')
  await popup.getByTestId('tab').first().getByTestId('tab-close').click()
  await popup
    .frameLocator('[data-testid="tab-frame"]')
    .getByRole('button', { name: "Don't save" })
    .click()
  await closed
  // the first window is untouched: still one tab
  await expect(tabs(page)).toHaveCount(1)
})
