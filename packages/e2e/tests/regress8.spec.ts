import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))
const PANEL2 = fileURLToPath(new URL('../../../demo/demo_pbmc_panel2.fcs', import.meta.url))

async function boot(page: Page, files: string[] = [DEMO]) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(files)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ }).first()).toContainText(
    'ready',
    { timeout: 30_000 },
  )
}

const rail = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name, exact: true })

/** Draw one rectangle on the gating plot (fractions of the plot) and name it by the next free number. */
async function drawRect(page: Page, f: [number, number, number, number]) {
  const box = await page.getByTestId('gate-hitarea').first().boundingBox()
  if (!box) throw new Error('plot not rendered')
  const pt = (fx: number, fy: number) => ({
    x: box.x + fx * box.width,
    y: box.y + (1 - fy) * box.height,
  })
  await page.getByTestId('tool-rect').click()
  const a = pt(f[0], f[1])
  const b = pt(f[2], f[3])
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
}

const groupOf = (page: Page, n: RegExp) =>
  page.getByRole('row', { name: n }).locator('.fsx-ws-groupcell')

test('moving samples to a new group copies the gate tree; undo is one step', async ({ page }) => {
  test.setTimeout(120_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await boot(page, [DEMO, PANEL2])
  await rail(page, 'Gating').click()
  await expect(page.getByTestId('gate-hitarea').first()).toBeVisible({ timeout: 30_000 })
  await drawRect(page, [0.2, 0.1, 0.5, 0.4])
  await expect(page.getByTestId('tree-Gate 1').first()).toBeVisible()

  await rail(page, 'Workspace').click()
  await page.getByRole('row', { name: /^Select demo_pbmc_panel2/ }).click()
  await page.keyboard.press('m')
  const dlg = page.getByTestId('move-dialog')
  await dlg.getByLabel('Name of a new group').fill('Stim')
  await page.keyboard.press('Enter')
  // asked before the tree is copied; copying is the default answer
  await expect(dlg.getByTestId('move-gates-ask')).toContainText('Stim has no gates')
  await dlg.getByRole('button', { name: 'Copy 1 gate' }).click()
  await expect(page.getByTestId('toast')).toContainText('Copied 1 gate to Stim')
  await expect(groupOf(page, /^Select demo_pbmc_panel2/)).toHaveText('Stim')

  // the moved sample is gated: Gating shows the copied tree, not "Gates 0"
  await rail(page, 'Gating').click()
  await expect(page.getByTestId('tree-Gate 1').first()).toBeVisible({ timeout: 30_000 })
  // the source group keeps its own tree for the sample left there
  await rail(page, 'Workspace').click()
  await page.getByRole('row', { name: /^Select demo_pbmc\b(?!_panel2)/ }).click()
  await rail(page, 'Gating').click()
  await expect(page.getByTestId('tree-Gate 1').first()).toBeVisible()

  // one undo: sample back, new group and its tree gone
  await rail(page, 'Workspace').click()
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Control+z')
  await expect(page.getByRole('option', { name: /^Stim/ })).toHaveCount(0)
  await expect(groupOf(page, /^Select demo_pbmc_panel2/)).toHaveText('All samples')
  expect(errors).toEqual([])
})

test('moving to a group with different gates asks: keep or replace', async ({ page }) => {
  test.setTimeout(120_000)
  await boot(page, [DEMO, PANEL2])
  await rail(page, 'Gating').click()
  await expect(page.getByTestId('gate-hitarea').first()).toBeVisible({ timeout: 30_000 })
  await drawRect(page, [0.2, 0.1, 0.5, 0.4])
  await expect(page.getByTestId('tree-Gate 1').first()).toBeVisible()
  await rail(page, 'Workspace').click()
  // panel2 to a new group Stim (copy), then give Stim a second gate of its own
  await page.getByRole('row', { name: /^Select demo_pbmc_panel2/ }).click()
  await page.keyboard.press('m')
  await page.getByTestId('move-dialog').getByLabel('Name of a new group').fill('Stim')
  await page.keyboard.press('Enter')
  await page.getByTestId('move-dialog').getByRole('button', { name: 'Copy 1 gate' }).click()
  await expect(groupOf(page, /^Select demo_pbmc_panel2/)).toHaveText('Stim')
  await rail(page, 'Gating').click()
  await expect(page.getByTestId('tree-Gate 1').first()).toBeVisible({ timeout: 30_000 })
  await drawRect(page, [0.6, 0.5, 0.9, 0.9])
  await expect(page.getByTestId('tree-Gate 2').first()).toBeVisible()

  // demo_pbmc (tree: Gate 1) to Stim (tree: Gate 1, Gate 2): ask
  await rail(page, 'Workspace').click()
  await page.getByRole('row', { name: /^Select demo_pbmc\b(?!_panel2)/ }).click()
  await page.keyboard.press('m')
  const dlg = page.getByTestId('move-dialog')
  await dlg.getByRole('button', { name: /Stim/ }).click()
  await expect(dlg.getByTestId('move-gates-ask')).toContainText('already has its own gates')
  await dlg.getByRole('button', { name: /^Replace with/ }).click()
  await expect(groupOf(page, /^Select demo_pbmc\b(?!_panel2)/)).toHaveText('Stim')
  // the emptied source group says so and keeps its gates
  await expect(page.getByRole('option', { name: /^All samples/ })).toContainText('(no samples)')
  await rail(page, 'Gating').click()
  await expect(page.getByTestId('tree-Gate 1').first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('tree-Gate 2')).toHaveCount(0)
})

test('a layout table grows with its rows; too small a box says how many rows are left out', async ({
  page,
}) => {
  test.setTimeout(180_000)
  await boot(page)
  await rail(page, 'Gating').click()
  await expect(page.getByTestId('gate-hitarea').first()).toBeVisible({ timeout: 30_000 })
  // twelve populations (siblings on the same plot)
  for (let i = 0; i < 12; i++) {
    const x = 0.02 + (i % 6) * 0.15
    const y = i < 6 ? 0.05 : 0.5
    await drawRect(page, [x, y, x + 0.1, y + 0.3])
    await expect(page.getByTestId(`tree-Gate ${i + 1}`).first()).toBeVisible()
  }
  await rail(page, 'Layout').click()
  await page.getByTestId('layout-create').click()
  await page.getByRole('button', { name: 'Table', exact: true }).click()
  const inspector = page.getByLabel('Inspector')
  for (let i = 1; i <= 12; i++) await inspector.getByLabel(`Gate ${i}`, { exact: true }).check()
  const pageSvg = page.getByTestId('layout-page').locator('svg').first()
  // every row is on the page: the box grew
  await expect
    .poll(async () => (await pageSvg.innerHTML()).includes('Gate 12'), { timeout: 30_000 })
    .toBe(true)
  await expect(inspector.getByTestId('layout-table-hidden')).toHaveCount(0)

  // a size that cannot fit: the item says so on its last line and in the inspector
  const font = inspector.getByLabel('Font size', { exact: true })
  await font.fill('40')
  await font.press('Enter')
  await expect(inspector.getByTestId('layout-table-hidden')).toContainText('not shown')
  await expect
    .poll(async () => /\+\d+ rows? not shown/.test(await pageSvg.innerHTML()), { timeout: 15_000 })
    .toBe(true)

  // Fit height stretches the box as far as the page reaches; rows beyond stay counted
  await inspector.getByTestId('layout-table-fit').click()
  await expect(inspector.getByTestId('layout-table-hidden')).toContainText('not shown')
  // back to a small size: every row shows, and fitting trims the box to them; the exported SVG has them all
  await font.fill('8')
  await font.press('Enter')
  await expect(inspector.getByTestId('layout-table-hidden')).toHaveCount(0)
  await inspector.getByTestId('layout-table-fit').click()
  await expect(inspector.getByTestId('layout-table-hidden')).toHaveCount(0)
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    (async () => {
      await page.getByTestId('layout-export').click()
      await page.getByTestId('export-svg').click()
    })(),
  ])
  const svg = readFileSync(await dl.path(), 'utf8')
  expect(svg).toContain('>Gate 12<')
  expect(svg).not.toMatch(/rows? not shown/)
})

test('applying a preset whose gates already exist warns: replace, add as copies, cancel', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await boot(page)
  await rail(page, 'Gating').click()
  await expect(page.getByTestId('gate-hitarea').first()).toBeVisible({ timeout: 30_000 })
  await drawRect(page, [0.2, 0.1, 0.5, 0.4])
  await expect(page.getByTestId('tree-Gate 1').first()).toBeVisible()
  await page.getByTestId('preset-save-open').click()
  const save = page.getByTestId('preset-save')
  await save.getByTestId('preset-name').fill('One gate')
  await save.getByTestId('preset-save-confirm').click()
  await expect(page.getByTestId('toast')).toContainText('Saved the gating preset')

  const apply = async (choice: RegExp | null) => {
    await page.getByTestId('preset-apply-open').click()
    await page.getByTestId('preset-apply').getByTestId('preset-apply-confirm').click()
    const dupes = page.getByTestId('preset-dupes')
    await expect(dupes.getByTestId('preset-dupes-text')).toContainText(
      'These gates already exist in All samples: Gate 1',
    )
    if (choice) await dupes.getByRole('button', { name: choice }).click()
    else await dupes.getByRole('button', { name: 'Cancel' }).click()
  }
  // Cancel back to the dialog: nothing was added
  await apply(null)
  await page.getByTestId('preset-apply').getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByTestId('tree-Gate 1 (2)')).toHaveCount(0)

  // Replace: still one Gate 1
  await apply(/^Replace them/)
  await expect(page.getByTestId('preset-report-summary')).toContainText('Added 1 gate')
  await page.getByTestId('preset-report').getByRole('button', { name: 'Done' }).click()
  await expect(page.getByTestId('tree-Gate 1')).toHaveCount(1)
  await expect(page.getByTestId('tree-Gate 1 (2)')).toHaveCount(0)

  // Add as copies: a second one
  await apply(/^Add as copies/)
  await page.getByTestId('preset-report').getByRole('button', { name: 'Done' }).click()
  await expect(page.getByTestId('tree-Gate 1 (2)')).toHaveCount(1)
  // one undo removes just that application
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Control+z')
  await expect(page.getByTestId('tree-Gate 1 (2)')).toHaveCount(0)
  await expect(page.getByTestId('tree-Gate 1')).toHaveCount(1)
})

test('a rename made just before the browser closes is still there on reopening', async ({
  baseURL,
}) => {
  test.setTimeout(120_000)
  const dir = mkdtempSync(path.join(tmpdir(), 'fs-r8-'))
  try {
    // the second rename comes inside the autosave interval of the first one's write
    for (const [first, last, was] of [
      ['donor A', 'donor A2', 'demo_pbmc'],
      ['donor B', 'donor B2', 'donor A2'],
    ] as const) {
      const ctx = await chromium.launchPersistentContext(dir, { baseURL: baseURL ?? undefined })
      // a tab that dies without unload events (crash, kill): only what was stored at the edit survives
      await ctx.addInitScript(() => {
        // the app on its own, without FlowState's tab bar (as in the rest of the suite)
        localStorage.setItem('flowstate.tabs.off', '1')
        // a session is picked up without the Welcome back question
        localStorage.setItem(
          'flowstate.settings',
          JSON.stringify({ state: { startup: 'continue' }, version: 4 }),
        )
        const on = window.addEventListener.bind(window) as (t: string, ...a: unknown[]) => void
        window.addEventListener = ((t: string, ...a: unknown[]) =>
          t === 'pagehide' || t === 'beforeunload' ? undefined : on(t, ...a)) as never
        const don = document.addEventListener.bind(document) as (t: string, ...a: unknown[]) => void
        document.addEventListener = ((t: string, ...a: unknown[]) =>
          t === 'visibilitychange' ? undefined : don(t, ...a)) as never
      })
      const page = ctx.pages()[0] ?? (await ctx.newPage())
      await page.goto('/')
      await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, {
        timeout: 30_000,
      })
      if (was === 'demo_pbmc') {
        await page.getByTestId('fcs-input').setInputFiles(DEMO)
        await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toContainText('ready', {
          timeout: 30_000,
        })
        await page.waitForTimeout(1500)
      } else {
        await expect(page.getByRole('row', { name: new RegExp(`^Select ${was}`) })).toBeVisible({
          timeout: 30_000,
        })
        await page.waitForTimeout(1500)
      }
      await page.getByRole('row', { name: new RegExp(`^Select ${was}`) }).click()
      const field = page.getByLabel('Inspector').getByLabel('Name', { exact: true })
      await field.fill(first)
      await field.press('Enter')
      await field.fill(last)
      await field.press('Enter')
      // closed at once: no time for the autosave interval
      await ctx.close()
    }
    const ctx = await chromium.launchPersistentContext(dir, { baseURL: baseURL ?? undefined })
    await ctx.addInitScript(() => localStorage.setItem('flowstate.tabs.off', '1'))
    const page = ctx.pages()[0] ?? (await ctx.newPage())
    await page.goto('/')
    await expect(page.getByRole('row', { name: /^Select donor B2/ })).toBeVisible({
      timeout: 30_000,
    })
    await ctx.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
