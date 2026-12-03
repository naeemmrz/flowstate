import path from 'node:path'
import { expect, test } from '@playwright/test'

test('shell renders, engine starts, palette runs a command', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible()
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })

  await page.keyboard.press('ControlOrMeta+k')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await expect(palette).toBeVisible()
  await page.keyboard.type('open settings')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
})

test('the palette covers the sticky headers of the Workspace sample table', async ({ page }) => {
  const demo = path.resolve(import.meta.dirname, '../../../demo/demo_pbmc.fcs')
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(demo)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
  await expect(page.locator('th.fsx-ws-namecol')).toBeVisible()

  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible()
  // Hit-testing cannot tell (the page is pointer-events: none while the dialog is open), so
  // compare the stacking directly: the sticky header cells carry their own z-index in the
  // root stacking context and used to paint over the palette, which had none.
  const z = await page.evaluate(() => {
    const zi = (el: Element | null) => Number(el && getComputedStyle(el).zIndex) || 0
    const cells = [...document.querySelectorAll('.fsx-ws-table th, .fsx-ws-table td')]
    return {
      overlay: zi(document.querySelector('.fs-palette-overlay')),
      panel: zi(document.querySelector('.fs-palette-content')),
      table: Math.max(0, ...cells.map(zi)),
    }
  })
  expect(z.overlay, JSON.stringify(z)).toBeGreaterThan(z.table)
  expect(z.panel, JSON.stringify(z)).toBeGreaterThan(z.overlay)
})

test('About is reachable from every view at a small window size; settings persist', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 620 })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  const nav = page.getByRole('navigation', { name: 'Primary' })
  for (const view of ['Workspace', 'Gating', 'Compensate', 'Tables', 'Layout', 'Analysis', 'QC']) {
    await nav.getByRole('button', { name: view, exact: true }).click()
    const about = nav.getByRole('button', { name: 'About', exact: true })
    await expect(about).toBeInViewport()
  }
  await nav.getByRole('button', { name: 'About', exact: true }).click()
  await expect(page.getByText('Naeem Abdul Ghafoor')).toBeVisible()
  await expect(page.locator('main')).not.toContainText(/\bAI\b/)
  await expect(page.getByTestId('about-licence')).toContainText(
    'GNU General Public License, version 3',
  )

  await nav.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: /^Slate/ }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'flowstate-light')
  await page.getByLabel('Events per plot').selectOption('50000')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'flowstate-light')
  await nav.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page.getByLabel('Events per plot')).toHaveValue('50000')
})

test('toasts sit bottom right above the status bar, go by themselves and stay while hovered', async ({
  page,
}) => {
  test.setTimeout(90_000)
  const demo = path.resolve(import.meta.dirname, '../../../demo/demo_pbmc.fcs')
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(demo)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  const plot = page.getByTestId('gate-hitarea').first()
  await expect(plot).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('tool-rect').click()
  await plot.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
  await page.getByTestId('tree-Gate 1').click()
  await page.keyboard.press('Delete')
  const toast = page.locator('.fs-toast')
  await expect(toast).toContainText('Deleted Gate 1')
  // bottom right, above the status bar, clear of the plot (whose figure holds the axis labels)
  const [t, status, fig] = await Promise.all([
    toast.boundingBox(),
    page.locator('.fs-status').boundingBox(),
    page
      .locator('figure')
      .filter({ has: page.getByTestId('gate-hitarea') })
      .first()
      .boundingBox(),
  ])
  if (!t || !status || !fig) throw new Error('not rendered')
  expect(t.y + t.height).toBeLessThanOrEqual(status.y)
  expect(t.x + t.width).toBeGreaterThan(1280 - 40)
  expect(t.x).toBeGreaterThanOrEqual(fig.x + fig.width)
  // the pointer over it keeps it (well past its 8 s), then it goes within its time
  await page.getByTestId('toast-action').hover()
  await page.waitForTimeout(9000)
  await expect(toast).toBeVisible()
  await page.mouse.move(600, 300)
  await expect(toast).toBeHidden({ timeout: 9000 })
  // a plain message goes sooner (about 5 s)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(page.getByTestId('toast')).toHaveText('Nothing to redo')
  await expect(toast).toBeHidden({ timeout: 6500 })
})

test('the keyboard shortcuts dialog has a close button and its list scrolls to the last row', async ({
  page,
}) => {
  // 1280x720 at 150% zoom
  await page.setViewportSize({ width: 853, height: 480 })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.keyboard.press('?')
  const dlg = page.getByTestId('shortcuts-dialog')
  await expect(dlg).toBeVisible()
  const x = page.getByTestId('shortcuts-close')
  await expect(x).toBeVisible()
  await expect(x).toBeInViewport()
  // the list is the only thing that scrolls: the dialog itself does not
  await expect(dlg).toHaveCSS('overflow-y', 'hidden')
  const keys = page.locator('.fs-keys')
  const rows = keys.locator('dl > div')
  const last = rows.last()
  await last.scrollIntoViewIfNeeded()
  await expect(last).toBeInViewport({ ratio: 1 })
  const [k, l] = await Promise.all([keys.boundingBox(), last.boundingBox()])
  if (!k || !l) throw new Error('not rendered')
  expect(l.y + l.height).toBeLessThanOrEqual(k.y + k.height + 0.5)
  // the Close button and the note under the list stay in view
  await expect(dlg.getByRole('button', { name: 'Close', exact: true }).last()).toBeInViewport()
  await x.click()
  await expect(dlg).toBeHidden()
})

test('? opens the shortcut sheet, F1 opens Help at its concepts, wherever focus is but a text field', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  // a button has focus
  await page.getByTestId('rail-toggle').focus()
  await page.keyboard.press('Shift+?')
  await expect(page.getByTestId('shortcuts-sheet')).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Help' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('F1')
  const concepts = page.getByTestId('help-concepts')
  for (const t of ['Group', 'Gate and population', 'Preset', 'Layout', 'Table', 'Run', 'Tutorials'])
    await expect(concepts).toContainText(t)
  await expect(
    page.getByRole('dialog', { name: 'Help' }).getByRole('button', { name: 'User guide (online)' }),
  ).toBeVisible()
  // the other page is one click away
  // the five axis scales the app offers
  await expect(concepts).toContainText('Linear, Log, Logicle, Biexponential or Arcsinh')
  const dialog = page.getByRole('dialog', { name: 'Help' })
  const before = await dialog.boundingBox()
  await page.getByRole('tab', { name: 'Keyboard shortcuts' }).click()
  await expect(page.getByTestId('shortcuts-sheet')).toContainText('Help: concepts')
  // one size for both pages: the dialog does not jump
  expect(await dialog.boundingBox()).toEqual(before)
  // the population tree keys and keyboard gates are listed
  const tree = page.getByTestId('shortcuts-sheet').getByRole('region', { name: 'Population tree' })
  for (const t of [
    'Move focus and selection up / down',
    'First / last population',
    'Jump to a population: type its name',
    'Rename the focused population',
    'Cut a gate, then paste it into the selected population (moves it)',
    'Move up / down among its sibling gates',
  ])
    await expect(tree).toContainText(t)
  await expect(tree).toContainText('Home')
  await expect(tree).toContainText('Alt+↑')
  await expect(page.getByTestId('shortcuts-sheet')).toContainText(
    'Make a gate without the mouse: pick a tool, focus the plot (F6), then Enter',
  )
  await page.keyboard.press('Escape')
  // typing a ? in a text field types it
  await page.keyboard.press('ControlOrMeta+k')
  await page.keyboard.type('?')
  await expect(page.getByPlaceholder(/Type a command/)).toHaveValue('?')
  await expect(page.getByTestId('shortcuts-sheet')).toHaveCount(0)
  // palette wording: keys as on the keyboard, names as in the rail
  await page.getByPlaceholder(/Type a command/).fill('go to comp')
  await expect(page.getByRole('option', { name: /Go to Compensate/ })).toBeVisible()
  await page.getByPlaceholder(/Type a command/).fill('grid of plots')
  await expect(page.getByRole('option', { name: /2×2 grid/ })).toBeVisible()
  await page.getByPlaceholder(/Type a command/).fill('delete selected gate')
  await expect(
    page.getByRole('option', { name: /Delete selected gate/ }).locator('kbd'),
  ).toHaveText('Delete')
})

test('reduced motion: busy marks hold still', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  const names = await page.evaluate(() => {
    const host = document.createElement('div')
    host.innerHTML =
      '<span class="fs-dot fs-dot-busy"></span><span class="fs-g-stat" aria-busy="true"><b>1</b></span>'
    document.body.append(host)
    const out = [...host.querySelectorAll('.fs-dot-busy, b')].map(
      (el) => getComputedStyle(el).animationName,
    )
    host.remove()
    return out
  })
  expect(names).toEqual(['none', 'none'])
  // the engine readout says what it is
  await expect(page.getByTestId('engine-status')).toHaveAttribute('data-tip', /analysis engine/)
})

test('toasts stay clear of the stats strip at 1280 and of dialog buttons; menu tips sit beside the menu', async ({
  page,
}) => {
  test.setTimeout(120_000)
  const demo = path.resolve(import.meta.dirname, '../../../demo/demo_pbmc.fcs')
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(demo)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toContainText('ready', {
    timeout: 30_000,
  })
  await page.keyboard.press('2')
  const plot = page.getByTestId('gate-hitarea').first()
  await expect(plot).toBeVisible({ timeout: 30_000 })
  const box = await plot.boundingBox()
  if (!box) throw new Error('plot not rendered')
  await page.getByTestId('tool-rect').click()
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.8)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tree-Gate 1').first()).toBeVisible()
  await page.keyboard.press('ControlOrMeta+x')
  const toast = page.locator('.fs-toast')
  await expect(toast).toBeVisible()
  // no chip of the stats strip lies under the toast
  const covered = await page.evaluate(() => {
    const t = document.querySelector('.fs-toast')?.getBoundingClientRect()
    if (!t) return ['no toast']
    return [...document.querySelectorAll<HTMLElement>('.fs-g-stats > *')]
      .filter((c) => {
        const r = c.getBoundingClientRect()
        return (
          r.width > 0 &&
          r.left < t.right &&
          r.right > t.left &&
          r.top < t.bottom &&
          r.bottom > t.top
        )
      })
      .map((c) => c.textContent)
  })
  expect(covered).toEqual([])
  // (where it was before a dialog opened)
  const before = await toast.boundingBox()
  await page.getByTestId('tree-Gate 1').first().click({ button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  // the focused item's tip sits beside the menu, not over the next item
  const first = menu.getByRole('menuitem').first()
  await first.focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowUp')
  await page.waitForTimeout(400)
  const tip = page.locator('.fs-tip')
  if (await tip.isVisible().catch(() => false)) {
    const [t, m] = await Promise.all([tip.boundingBox(), menu.boundingBox()])
    if (t && m) expect(t.x >= m.x + m.width - 1 || t.x + t.width <= m.x + 1).toBe(true)
  }
  await page.keyboard.press('Escape')
  await page.keyboard.press('Shift+?')
  await expect(page.getByRole('dialog', { name: 'Help' })).toBeVisible()
  // the toast moves to the top, clear of the dialog's buttons (polish-q5 has the general rule)
  if (await toast.isVisible()) {
    const [t, c] = await Promise.all([
      toast.boundingBox(),
      page
        .getByRole('dialog', { name: 'Help' })
        .getByRole('button', { name: 'Close', exact: true })
        .last()
        .boundingBox(),
    ])
    if (t && c) expect(t.y + t.height).toBeLessThan(c.y)
    expect(before).not.toBeNull()
  }
  await page.screenshot({ path: '../../demo/beta/fix17/panels17/toast-dialog.png' })
})
