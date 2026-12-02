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
  // it says what is true: the autosave keeps the changes (Open recent), only a file is missing
  await expect(f.getByTestId('unsaved-note')).toHaveText(
    'These changes are not saved to a file. The autosave keeps them in Open recent.',
  )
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

test('tabs: many tabs scroll by whole tabs with a cue at the edge, the All tabs menu lists them, and the menu opens under its tab', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/')
  await expect(tabs(page)).toHaveCount(1)
  for (let i = 0; i < 14; i++) await page.getByTestId('tab-new').click()
  await expect(tabs(page)).toHaveCount(15)
  // beyond 12 tabs a note explains memory, with a reachable Dismiss, and goes by itself
  const note = page.getByTestId('tab-note')
  await expect(note).toContainText('15 tabs open')
  await expect(note.getByRole('button', { name: 'Dismiss' })).toBeInViewport()
  const wrap = page.getByTestId('tablist-wrap')
  const list = page.locator('.fs-tablist')
  // the front (last) tab is in view: tabs lie beyond the left edge, none beyond the right
  await expect(wrap).toHaveAttribute('data-left', 'true')
  await expect(wrap).not.toHaveAttribute('data-right', /./)
  // every tab in the bar is wholly shown or wholly hidden
  const partly = async () =>
    list.evaluate((el) => {
      const lr = el.getBoundingClientRect()
      return [...el.querySelectorAll('[data-testid=tab]')].filter((t) => {
        const q = t.getBoundingClientRect()
        const vis = Math.min(q.right, lr.right) - Math.max(q.left, lr.left)
        return vis > 1 && vis < q.width - 1
      }).length
    })
  expect(await partly()).toBe(0)
  await list.evaluate((el) => {
    el.scrollLeft = 0
  })
  await expect(wrap).toHaveAttribute('data-right', 'true')
  await expect(wrap).not.toHaveAttribute('data-left', /./)
  expect(await partly()).toBe(0)
  // the All tabs button says how many and lists them all; picking one brings it to the front
  const all = page.getByTestId('tab-all')
  await expect(all).toHaveText('15')
  await all.click()
  const menu = page.getByTestId('tab-all-menu')
  await expect(menu.getByRole('menuitemradio')).toHaveCount(15)
  await expect(menu.getByRole('menuitemradio', { checked: true })).toHaveText(/^15\. New tab/)
  await menu.getByRole('menuitemradio').nth(2).click()
  await expect(tabs(page).nth(2)).toHaveAttribute('aria-selected', 'true')
  // (the front tab's bottom pixel lies under the bar's line by design: not quite ratio 1)
  await expect(tabs(page).nth(2)).toBeInViewport({ ratio: 0.95 })
  // the context menu opens directly under the tab, left-aligned with it
  await tabs(page).nth(2).click({ button: 'right' })
  const ctx = page.getByRole('menu', { name: 'Tab' })
  const [m, t] = await Promise.all([ctx.boundingBox(), tabs(page).nth(2).boundingBox()])
  if (!m || !t) throw new Error('not rendered')
  expect(Math.abs(m.x - t.x)).toBeLessThan(1)
  expect(Math.abs(m.y - (t.y + t.height))).toBeLessThan(2)
  await page.keyboard.press('Escape')
  await expect(ctx).toBeHidden()
  // a tab at the right edge: the menu right-aligns with it and stays inside the window
  await page.keyboard.press('End')
  const last = tabs(page).nth(14)
  await expect(last).toHaveAttribute('aria-selected', 'true')
  await expect(last).toBeInViewport({ ratio: 0.95 })
  await last.click({ button: 'right' })
  const [m2, t2] = await Promise.all([ctx.boundingBox(), last.boundingBox()])
  if (!m2 || !t2) throw new Error('not rendered')
  expect(m2.x + m2.width).toBeLessThanOrEqual(1280 - 8 + 0.5)
  expect(m2.x + m2.width).toBeGreaterThan(t2.x)
  expect(Math.abs(m2.y - (t2.y + t2.height))).toBeLessThan(2)
  await page.keyboard.press('Escape')
  await expect(note).toBeHidden({ timeout: 10_000 })
})

test.describe('tabs at 150 %', () => {
  test.use({ deviceScaleFactor: 1.5 })
  test('the memory note is whole at 1280; the All tabs menu stays inside the window, scrolls, and shows the front tab', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.goto('/')
    await expect(tabs(page)).toHaveCount(1)
    for (let i = 0; i < 14; i++) await page.getByTestId('tab-new').click()
    await expect(tabs(page)).toHaveCount(15)
    const text = page.locator('.fs-tab-note-text')
    await expect(text).toContainText('15 tabs open')
    expect(await text.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: '../../demo/beta/fix17/panels17/tabs-note-1280.png' })
    await page.setViewportSize({ width: 853, height: 480 })
    await page.getByTestId('tab-all').click()
    const menu = page.getByTestId('tab-all-menu')
    const front = menu.getByRole('menuitemradio', { checked: true })
    await expect(front).toHaveText(/^15\. New tab/)
    const box = await menu.boundingBox()
    expect((box?.y ?? 0) + (box?.height ?? 999)).toBeLessThanOrEqual(480)
    expect(await menu.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    await expect(front).toBeInViewport()
    await expect(front).toBeFocused()
    await page.screenshot({ path: '../../demo/beta/fix17/panels17/tabs-all-menu-150.png' })
  })
})
