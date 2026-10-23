import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'
import { buildFcs, noise } from './fcsBuild'

test.use({ viewport: { width: 1280, height: 720 } })

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

async function boot(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
}

async function addDemo(page: Page, name = 'demo_pbmc.fcs') {
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name, mimeType: 'application/octet-stream', buffer: readFileSync(DEMO) })
  await expect(page.getByText(name.replace(/\.fcs$/, '')).first()).toBeVisible({ timeout: 30_000 })
}

async function openGating(page: Page) {
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByTestId('gate-hitarea')).toBeVisible({ timeout: 30_000 })
}

async function at(page: Page, fx: number, fy: number) {
  const box = await page.getByTestId('gate-hitarea').boundingBox()
  if (!box) throw new Error('plot not rendered')
  return { x: box.x + fx * box.width, y: box.y + (1 - fy) * box.height }
}

async function drawRect(page: Page, f: [number, number, number, number]) {
  await page.getByTestId('tool-rect').click()
  const a = await at(page, f[0], f[1])
  const b = await at(page, f[2], f[3])
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 })
  await page.mouse.move(b.x, b.y, { steps: 4 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await page.getByTestId('tool-select').click()
}

/** Click on the edge of a drawn gate (0: Gate 1's left side, 1: Gate 2's right side). */
async function clickGate(page: Page, i: 0 | 1, mods: 'Shift'[] = []) {
  const p = await at(page, i === 0 ? 0.27 : 0.8, i === 0 ? 0.18 : 0.65)
  await page.mouse.move(p.x, p.y)
  for (const m of mods) await page.keyboard.down(m)
  await page.mouse.down()
  await page.mouse.up()
  for (const m of mods) await page.keyboard.up(m)
}

test.describe('open items after 0.7.1', () => {
  test('Shift+click extends the gate selection; Ctrl+C / Ctrl+V move a set as one undo step', async ({
    page,
  }) => {
    await boot(page)
    await addDemo(page)
    await openGating(page)
    await drawRect(page, [0.27, 0.1, 0.52, 0.26])
    await drawRect(page, [0.55, 0.5, 0.8, 0.8])
    await expect(page.locator('[data-gate-label]')).toHaveCount(2)
    await clickGate(page, 0)
    await expect(page.getByTestId('gate-multi')).toHaveCount(0)
    await clickGate(page, 1, ['Shift'])
    await expect(page.getByTestId('gate-multi')).toContainText('2 gates selected')
    await expect(page.getByTestId('tree-Gate 1')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('tree-Gate 2')).toHaveAttribute('aria-selected', 'true')
    // Shift+click again takes one out
    await clickGate(page, 1, ['Shift'])
    await expect(page.getByTestId('gate-multi')).toHaveCount(0)
    await expect(page.getByTestId('tree-Gate 1')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('tree-Gate 2')).toHaveAttribute('aria-selected', 'false')
    await clickGate(page, 1, ['Shift'])
    await expect(page.getByTestId('gate-multi')).toContainText('2 gates selected')

    // copy both, paste them as a set next to the originals (same parent)
    await page.getByTestId('gate-hitarea').focus()
    await page.keyboard.press('ControlOrMeta+c')
    await expect(page.getByTestId('toast')).toContainText('Copied 2 gates')
    await page.keyboard.press('ControlOrMeta+v')
    await expect(page.getByTestId('toast')).toContainText('Pasted 2 gates')
    await expect(page.getByTestId('tree-Gate 1 (2)')).toBeVisible()
    await expect(page.getByTestId('tree-Gate 2 (2)')).toBeVisible()
    await expect(page.getByTestId('gate-multi')).toContainText('2 gates selected')
    const level = (n: string) => page.getByTestId(`tree-${n}`).getAttribute('aria-level')
    expect(await level('Gate 1 (2)')).toBe(await level('Gate 1'))
    expect(await level('Gate 2 (2)')).toBe(await level('Gate 2'))

    // one undo removes both copies
    await page.keyboard.press('ControlOrMeta+z')
    await expect(page.getByTestId('tree-Gate 1 (2)')).toHaveCount(0)
    await expect(page.getByTestId('tree-Gate 2 (2)')).toHaveCount(0)
    await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
    await expect(page.getByTestId('tree-Gate 2')).toBeVisible()
  })

  test('contour options belong to the plot: saved, undoable, shown only for contour plots', async ({
    page,
  }) => {
    await boot(page)
    await addDemo(page)
    await openGating(page)
    const panel = page.getByTestId('contour-options')
    await expect(panel).toHaveCount(0)
    await page.getByRole('button', { name: 'Contour', exact: true }).click()
    const canvas = page.locator('canvas.fs-g-canvas').first()
    await expect(canvas).toHaveAttribute('data-contour-levels', '9', { timeout: 20_000 })
    await panel.getByLabel('Levels').fill('5')
    await expect(canvas).toHaveAttribute('data-contour-levels', '5')
    await page.screenshot({ path: '../../demo/out/shots/o6/gating-contour.png' })

    // undo goes back to the default
    await page.getByTestId('gate-hitarea').focus()
    await page.keyboard.press('ControlOrMeta+z')
    await expect(canvas).toHaveAttribute('data-contour-levels', '9')
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(canvas).toHaveAttribute('data-contour-levels', '5')

    // saved with the project
    await page.waitForTimeout(1500)
    await page.reload()
    await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
    await openGating(page)
    await expect(canvas).toHaveAttribute('data-contour-levels', '5', { timeout: 30_000 })
    await expect(panel.getByLabel('Levels')).toHaveValue('5')

    // not a contour plot: no section
    await page.getByRole('button', { name: 'Density', exact: true }).click()
    await expect(panel).toHaveCount(0)
  })

  test('dialogs resize from the right and bottom edges as well as the corner', async ({ page }) => {
    await boot(page)
    await addDemo(page)
    await page.getByRole('button', { name: 'Layout editor', exact: true }).click()
    await page.getByTestId('layout-strategy-side').click()
    const dialog = page.getByTestId('strategy-dialog')
    await expect(dialog).toBeVisible()
    const size = () => dialog.evaluate((d) => ({ w: d.clientWidth, h: d.clientHeight }))
    const first = await size()

    const east = dialog.getByTestId('modal-edge-e')
    await expect(east).toHaveCSS('cursor', 'ew-resize')
    const e = await east.boundingBox()
    if (!e) throw new Error('no east handle')
    await page.mouse.move(e.x + e.width / 2, e.y + e.height / 2)
    await page.mouse.down()
    await page.mouse.move(e.x + e.width / 2 + 40, e.y + e.height / 2, { steps: 5 })
    await page.mouse.up()
    const wider = await size()
    expect(wider.w).toBeGreaterThan(first.w + 60)
    expect(wider.h).toBe(first.h)

    const south = dialog.getByTestId('modal-edge-s')
    await expect(south).toHaveCSS('cursor', 'ns-resize')
    const s = await south.boundingBox()
    if (!s) throw new Error('no south handle')
    await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2)
    await page.mouse.down()
    await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2 + 30, { steps: 5 })
    await page.mouse.up()
    const taller = await size()
    expect(taller.h).toBeGreaterThan(first.h + 40)
    expect(taller.w).toBe(wider.w)

    // same stored size, bounded by the viewport
    const stored = await page.evaluate(() =>
      localStorage.getItem('flowstate.dialog.strategy-dialog'),
    )
    expect(JSON.parse(stored ?? 'null')).toMatchObject({ w: taller.w + 2, h: taller.h + 2 })
    const e2 = await east.boundingBox()
    if (!e2) throw new Error('no east handle')
    await page.mouse.move(e2.x + e2.width / 2, e2.y + e2.height / 2)
    await page.mouse.down()
    await page.mouse.move(1270, e2.y + e2.height / 2, { steps: 5 })
    await page.mouse.up()
    expect((await size()).w).toBeLessThanOrEqual(1280 - 32)
    await page.screenshot({ path: '../../demo/out/shots/o6/modal-edges.png' })
  })

  test('chart group order: move a group, brackets and reload follow', async ({ page }) => {
    test.setTimeout(180_000)
    const files: [string, string, number][] = [
      ['a_1', 'Ctrl', 1000],
      ['a_2', 'Ctrl', 1100],
      ['b_1', 'Drug', 2000],
      ['b_2', 'Drug', 2200],
    ]
    await boot(page)
    await page.getByTestId('fcs-input').setInputFiles(
      files.map(([name, condition, n], k) => ({
        name: `${name}.fcs`,
        mimeType: 'application/octet-stream',
        buffer: buildFcs(
          [
            { name: 'FSC-A', values: noise(n, 100000, 20000, k + 1) },
            { name: 'CD3', values: noise(n, 5000, 1000, k + 11) },
          ],
          `${name}.fcs`,
          { Condition: condition },
        ),
      })),
    )
    await expect(page.getByRole('row', { name: /^Select b_2/ })).toContainText('ready', {
      timeout: 60_000,
    })
    await page.getByRole('button', { name: 'Table editor', exact: true }).click()
    await page.getByRole('button', { name: 'New blank table' }).click()
    await page.getByRole('button', { name: 'Add column', exact: true }).click()
    await expect(page.getByRole('table', { name: 'Untitled table' }).getByRole('row')).toHaveCount(
      5,
      { timeout: 30_000 },
    )
    await page.getByRole('tab', { name: 'Charts' }).click()
    await page.getByRole('button', { name: 'New chart' }).first().click()
    await page.getByLabel('Group by').selectOption({ label: 'Keyword Condition' })
    const groups = page.getByTestId('chart-figure').locator('[data-group]')
    await expect(groups).toHaveCount(2, { timeout: 30_000 })
    const order = () => groups.evaluateAll((els) => els.map((e) => e.getAttribute('data-group')))
    expect(await order()).toEqual(['Ctrl', 'Drug'])
    await page.getByLabel('Statistics', { exact: true }).check()
    await expect(page.getByTestId('chart-bracket')).toHaveCount(1)

    await page.getByText('Group order', { exact: true }).click()
    await page.getByRole('button', { name: 'Move Ctrl down' }).click()
    await expect.poll(order).toEqual(['Drug', 'Ctrl'])
    await expect(page.getByTestId('chart-bracket')).toHaveCount(1)
    await expect(page.getByTestId('chart-stats')).toContainText('Drug vs Ctrl')
    await page.screenshot({ path: '../../demo/out/shots/o6/chart-group-order.png' })

    await page.waitForTimeout(1500)
    await page.reload()
    await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
    await page.getByRole('button', { name: 'Table editor', exact: true }).click()
    await page.getByRole('tab', { name: 'Charts' }).click()
    await expect(groups).toHaveCount(2, { timeout: 30_000 })
    expect(await order()).toEqual(['Drug', 'Ctrl'])

    // back to alphabetical
    await page.getByText('Group order', { exact: true }).click()
    await page.getByRole('button', { name: 'Alphabetical' }).click()
    await expect.poll(order).toEqual(['Ctrl', 'Drug'])
  })
})
