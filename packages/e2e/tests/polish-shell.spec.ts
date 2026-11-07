import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

async function boot(page: Page, load = false) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  if (!load) return
  await page.locator('input[type=file]').first().setInputFiles(DEMO)
  await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
}

const openPalette = async (page: Page, text: string) => {
  await page.keyboard.press('ControlOrMeta+k')
  const input = page.getByPlaceholder(/Type a command/)
  await input.fill(text)
  return page.getByRole('dialog', { name: 'Command palette' })
}

const treeCount = async (page: Page, name: string) => {
  const text = await page.getByTestId(`tree-${name}`).locator('.fs-g-rowcount').innerText()
  return Number(text.replace(/[^0-9]/g, ''))
}

test('palette: view commands, word-start matching, disabled undo, shortcut sheet', async ({
  page,
}) => {
  await boot(page)
  let pal = await openPalette(page, 'rect')
  await expect(pal.getByRole('option', { name: /Rectangle gate tool/ })).toBeVisible()
  await page.getByPlaceholder(/Type a command/).fill('')
  for (const name of [
    'Create table (Counts and % parent)',
    'Export table as CSV',
    'Create layout from current gating plot',
    'Layout: export all pages as PDF',
    'Run QC on selected sample',
    'Theme: Match system',
    'Keyboard shortcuts',
    'New gate from coordinates…',
  ])
    await expect(
      pal.getByRole('option', { name: new RegExp(`^${name.replace(/[()…]/g, '.')}`) }),
    ).toHaveCount(1)
  await expect(pal).not.toContainText('Say hello')
  await expect(pal).not.toContainText('Nothing to undo')
  await expect(pal.getByRole('option', { name: /^Undo/ })).toHaveAttribute('aria-disabled', 'true')

  // Letters scattered across words do not match.
  await page.getByPlaceholder(/Type a command/).fill('gtw')
  await expect(pal.getByRole('option')).toHaveCount(0)
  // Word starts in order do.
  await page.getByPlaceholder(/Type a command/).fill('go work')
  await expect(pal.getByRole('option', { name: /Go to Workspace/ })).toBeVisible()
  await page.keyboard.press('Escape')

  await page.keyboard.press('?')
  pal = page.getByTestId('shortcuts-sheet')
  await expect(pal).toBeVisible()
  await expect(pal).toContainText('Open command palette')
  await page.keyboard.press('Escape')
  await expect(pal).toBeHidden()
})

test('keyboard gate creation, arrow nudging, coordinates form, undo feedback', async ({ page }) => {
  await boot(page, true)
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  const plot = page.getByTestId('gate-hitarea')
  await expect(plot).toHaveAttribute('aria-label', /^Plot: FSC-A vs SSC-A/)

  await page.getByTestId('tool-rect').click()
  await plot.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter') // keep the default name
  await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
  await expect.poll(() => treeCount(page, 'Gate 1'), { timeout: 15_000 }).toBeGreaterThan(0)
  const before = await treeCount(page, 'Gate 1')

  // Arrow keys move the selected gate.
  await page.getByTestId('tree-Gate 1').click()
  await plot.focus()
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Shift+ArrowRight')
  await expect.poll(() => treeCount(page, 'Gate 1'), { timeout: 15_000 }).not.toBe(before)

  // Undo reports what it undid.
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.getByTestId('toast')).toContainText(/^Undid: /)
  await expect.poll(() => treeCount(page, 'Gate 1'), { timeout: 15_000 }).toBe(before)

  // New gate from coordinates (data units).
  await openPalette(page, 'New gate from coordinates')
  await page.keyboard.press('Enter')
  const dlg = page.getByRole('dialog', { name: 'New gate from coordinates' })
  await expect(dlg).toBeVisible()
  await dlg.getByTestId('newgate-x0').fill('0')
  await dlg.getByTestId('newgate-x1').fill('300000')
  await dlg.getByTestId('newgate-y0').fill('0')
  await dlg.getByTestId('newgate-y1').fill('300000')
  await dlg.getByTestId('newgate-create').click()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tree-Gate 2').first()).toBeVisible()
})

test('undoing an import asks first, in the app dialog', async ({ page }) => {
  await boot(page, true)
  const ask = page.getByTestId('confirm-dialog')
  // The rows show while the file is still being read; the import lands in history after that.
  await expect(async () => {
    if (!(await ask.isVisible())) await page.keyboard.press('ControlOrMeta+z')
    await expect(ask).toContainText(/Undo will remove 1 imported sample/, { timeout: 1000 })
  }).toPass({ timeout: 30_000 })
  // Shortcuts wait while the question is open; Escape answers "no".
  await page.keyboard.press('ControlOrMeta+z')
  await expect(ask).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(ask).toHaveCount(0)
  await expect(page.getByText('demo_pbmc').first()).toBeVisible()
  // Yes undoes it, with a Redo in the toast.
  await page.keyboard.press('ControlOrMeta+z')
  await ask.getByTestId('confirm-ok').click()
  await expect(page.getByTestId('toast')).toHaveText('Undid: Import samples')
  await page.getByTestId('toast-action').click()
  await expect(page.getByText('demo_pbmc').first()).toBeVisible()
})

test('layout Export menu works with the keyboard', async ({ page }) => {
  await boot(page, true)
  await page.getByRole('button', { name: 'Layout', exact: true }).click()
  await page.getByTestId('layout-create').click()
  await expect(page.getByTestId('layout-item-plot')).toBeVisible({ timeout: 30_000 })
  const btn = page.getByTestId('layout-export')
  await btn.focus()
  await page.keyboard.press('ArrowDown')
  const items = page.getByRole('menu').getByRole('menuitem')
  await expect(items.first()).toBeFocused()
  await page.keyboard.press('End')
  await expect(items.last()).toBeFocused()
  await page.keyboard.press('Home')
  await expect(items.first()).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(items.nth(1)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toBeHidden()
  await expect(btn).toBeFocused()
})

test('the first Tab after loading reaches the skip links, which move focus', async ({ page }) => {
  await boot(page)
  await page.keyboard.press('Tab')
  await expect(page.locator(':focus')).toHaveText('Skip to navigation')
  await page.keyboard.press('Tab')
  await expect(page.locator(':focus')).toHaveText('Skip to main content')
  await page.keyboard.press('Enter')
  await expect(page.locator('#fs-main')).toBeFocused()
})
