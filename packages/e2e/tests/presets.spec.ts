import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))
/** The same cells on another panel: other detectors, scatter ×1.25, CD3 on a dye 1.8× brighter. */
const PANEL2 = fileURLToPath(new URL('../../../demo/demo_pbmc_panel2.fcs', import.meta.url))

async function load(page: Page, file: string, name: string) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.locator('input[type=file]').first().setInputFiles(file)
  await expect(page.getByText(name).first()).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByTestId('gate-hitarea').first()).toBeVisible({ timeout: 30_000 })
}

async function at(page: Page, fx: number, fy: number) {
  const box = await page.getByTestId('gate-hitarea').boundingBox()
  if (!box) throw new Error('plot not rendered')
  return { x: box.x + fx * box.width, y: box.y + (1 - fy) * box.height }
}

const treeCount = async (page: Page, name: string) => {
  const text = await page.getByTestId(`tree-${name}`).first().locator('.fs-g-rowcount').innerText()
  return Number(text.replace(/[^0-9]/g, ''))
}

test('save a gating strategy, export it, apply it to another panel at other voltages', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await load(page, DEMO, 'demo_pbmc')

  // Lymphocytes on FSC-A × SSC-A, then CD3+ inside them (typed in data units).
  await page.getByTestId('tool-rect').click()
  const a = await at(page, 0.27, 0.1)
  const b = await at(page, 0.52, 0.26)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await page.getByTestId('tree-Gate 1').first().dblclick()
  await page.getByRole('button', { name: '1 plot', exact: true }).click()
  for (const [key, name] of [
    ['x', 'CD3'],
    ['y', 'CD4'],
  ] as const) {
    await page.keyboard.press(key)
    await page.getByRole('dialog', { name: 'Choose parameter' }).getByRole('combobox').fill(name)
    await page.keyboard.press('Enter')
  }
  await expect(page.getByLabel(/^X axis: CD3/)).toBeVisible()
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByPlaceholder(/Type a command/).fill('New gate from coordinates')
  await page.keyboard.press('Enter')
  const coords = page.getByRole('dialog', { name: 'New gate from coordinates' })
  await coords.getByTestId('newgate-x0').fill('300')
  await coords.getByTestId('newgate-x1').fill('250000')
  await coords.getByTestId('newgate-y0').fill('1')
  await coords.getByTestId('newgate-y1').fill('250000')
  await coords.getByTestId('newgate-create').click()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tree-Gate 2').first()).toBeVisible()
  await expect.poll(() => treeCount(page, 'Gate 2'), { timeout: 15_000 }).toBeGreaterThan(10_000)
  const lym = await treeCount(page, 'Gate 1')
  const cd3 = await treeCount(page, 'Gate 2')

  // Save it: the dialog names each channel's marker from the file's stain names.
  await page.getByTestId('preset-save-open').click()
  const save = page.getByTestId('preset-save')
  await save.getByTestId('preset-name').fill('Lymph CD3')
  await expect(save.getByTestId('preset-marker-CD3')).toHaveValue('CD3')
  await expect(save.getByTestId('preset-marker-FSC-A')).toHaveValue('FSC-A')
  await save.getByTestId('preset-save-confirm').click()
  await expect(page.getByTestId('toast')).toContainText('Saved the gating strategy “Lymph CD3”')

  // Export it to a file.
  await page.getByTestId('preset-apply-open').click()
  const apply = page.getByTestId('preset-apply')
  await expect(apply.getByTestId('preset-pick-Lymph CD3')).toBeChecked()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    apply.getByRole('button', { name: 'Export' }).click(),
  ])
  expect(download.suggestedFilename()).toBe('Lymph CD3.flowstate-gating.json')
  const file = await download.path()
  const json = JSON.parse(await readFile(file, 'utf8'))
  expect(json.format).toBe('flowstate-gating-preset')
  await apply.getByRole('button', { name: 'Cancel' }).click()

  // Another browser (empty preset library): import the file and apply it to the second panel.
  const ctx = await browser.newContext()
  const p2 = await ctx.newPage()
  p2.on('pageerror', (e) => errors.push(String(e)))
  await load(p2, PANEL2, 'demo_pbmc_panel2')
  await p2.getByTestId('preset-apply-open').click()
  const dlg = p2.getByTestId('preset-apply')
  await expect(dlg).toContainText('No saved presets yet')
  await dlg.getByTestId('preset-import').setInputFiles(file)
  await expect(dlg.getByTestId('preset-pick-Lymph CD3')).toBeChecked()
  // Markers matched by stain name: CD3 is on BUV395-A here, CD4 on BV605-A.
  await expect(dlg.getByTestId('preset-map-CD3')).toHaveValue('BUV395-A')
  await expect(dlg.getByTestId('preset-map-CD4')).toHaveValue('BV605-A')
  await expect(dlg.getByTestId('preset-map-FSC-A')).toHaveValue('FSC-A')
  await expect(dlg.getByTestId('preset-adjust')).toBeChecked()
  await dlg.getByTestId('preset-apply-confirm').click()

  const report = p2.getByTestId('preset-report')
  await expect(report.getByTestId('preset-report-summary')).toContainText('Added 2 gates', {
    timeout: 30_000,
  })
  // The brightness differences are found and the gates follow them.
  const factor = async (marker: string) => {
    const row = report.locator('tr', { has: p2.getByRole('cell', { name: marker, exact: true }) })
    const m = (await row.innerText()).match(/×([\d.]+)/)
    return m ? Number(m[1]) : 1
  }
  expect(Math.abs((await factor('FSC-A')) - 1.25)).toBeLessThan(0.05)
  expect(Math.abs((await factor('SSC-A')) - 1.25)).toBeLessThan(0.05)
  expect(Math.abs((await factor('CD3')) - 1.8)).toBeLessThan(0.08)
  await report.getByRole('button', { name: 'Done' }).click()

  // Same cells, so the same counts (within 2%).
  await expect.poll(() => treeCount(p2, 'Gate 2'), { timeout: 15_000 }).toBeGreaterThan(0)
  const lym2 = await treeCount(p2, 'Gate 1')
  const cd32 = await treeCount(p2, 'Gate 2')
  expect(Math.abs(lym2 - lym) / lym).toBeLessThan(0.02)
  expect(Math.abs(cd32 - cd3) / cd3).toBeLessThan(0.02)

  // One undo removes the whole preset.
  await p2.keyboard.press('ControlOrMeta+z')
  await expect(p2.getByTestId('tree-Gate 1')).toHaveCount(0)
  await ctx.close()
  expect(errors).toEqual([])
})
