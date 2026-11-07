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

/** Lymphocytes on FSC-A × SSC-A, then CD3+ inside them (typed in data units). */
async function buildTree(page: Page) {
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
  return { lym: await treeCount(page, 'Gate 1'), cd3: await treeCount(page, 'Gate 2') }
}

test('save a gating strategy, export it, apply it to another panel at other voltages', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await load(page, DEMO, 'demo_pbmc')

  const { lym, cd3 } = await buildTree(page)

  // Save it: the dialog names each channel's marker from the file's stain names.
  await page.getByTestId('preset-save-open').click()
  const save = page.getByTestId('preset-save')
  await save.getByTestId('preset-name').fill('Lymph CD3')
  await expect(save.getByTestId('preset-marker-CD3')).toHaveValue('CD3')
  await expect(save.getByTestId('preset-marker-FSC-A')).toHaveValue('FSC-A')
  await save.getByTestId('preset-save-confirm').click()
  await expect(page.getByTestId('toast')).toContainText('Saved the gating preset “Lymph CD3”')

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
  // Gates apply exactly as saved unless asked to follow this data.
  await expect(dlg.getByTestId('preset-adjust')).not.toBeChecked()
  await dlg.getByTestId('preset-adjust').check()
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

test('apply dialog: last used preset, root parent, samples lacking channels, rename, update, small screen', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1280, height: 720 })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  // Both panels in one group: the second has other detectors, so it lacks the first one's channels.
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.locator('input[type=file]').first().setInputFiles([DEMO, PANEL2])
  await expect(page.getByText('demo_pbmc_panel2').first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('demo_pbmc', { exact: true }).first()).toBeVisible()
  await page.getByText('demo_pbmc', { exact: true }).first().click()
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByTestId('gate-hitarea').first()).toBeVisible({ timeout: 30_000 })
  await buildTree(page)

  const saveAs = async (name: string) => {
    await page.getByTestId('preset-save-open').click()
    const save = page.getByTestId('preset-save')
    await save.getByTestId('preset-name').fill(name)
    await save.getByTestId('preset-save-confirm').click()
    await expect(page.getByTestId('toast')).toContainText('Saved the gating preset')
  }
  await saveAs('First')
  await saveAs('Second')

  // The preset saved last is preselected; Add under starts at All events although a gate is selected.
  await page.getByTestId('preset-apply-open').click()
  const apply = page.getByTestId('preset-apply')
  await expect(apply.getByTestId('preset-pick-Second')).toBeChecked()
  await expect(apply.getByTestId('preset-parent')).toHaveValue('')

  // Rename inline.
  await apply.getByTestId('preset-rename-Second').click()
  await apply.getByTestId('preset-rename-input').fill('Renamed')
  await page.keyboard.press('Enter')
  await expect(apply.getByTestId('preset-pick-Renamed')).toBeChecked()

  // Samples of the group that lack a mapped channel are listed, and a choice is required.
  await apply.getByTestId('preset-pick-First').check()
  const lacking = apply.getByTestId('preset-lacking')
  await expect(lacking).toContainText('demo_pbmc_panel2: missing')
  // "Apply anyway" is the default; moving the lacking samples is an explicit choice.
  await expect(apply.getByTestId('preset-lack-anyway')).toBeChecked()
  await expect(apply.getByTestId('preset-lacking')).toContainText('(not gated)')
  await apply.getByTestId('preset-lack-leave').check()
  // Everything stays in view at 1280×720, buttons included.
  const btn = await apply.getByTestId('preset-apply-confirm').boundingBox()
  expect(btn && btn.y + btn.height).toBeLessThanOrEqual(720)
  await apply.getByTestId('preset-apply-confirm').click()
  // the gates of the preset are already in this group: keep both sets (see regress8.spec)
  await page
    .getByTestId('preset-dupes')
    .getByRole('button', { name: /^Add as copies/ })
    .click()
  const report = page.getByTestId('preset-report')
  await expect(report.getByTestId('preset-report-summary')).toContainText('Added 2 gates', {
    timeout: 30_000,
  })
  await expect(report.getByRole('columnheader', { name: 'Result' }).first()).toBeVisible()
  await expect(report.getByTestId('preset-report-samples')).toContainText('lacks')
  await expect(report.getByTestId('preset-report-samples')).toContainText('moved to')
  await report.getByRole('button', { name: 'Done' }).click()
  // applying leaves no toast of its own (the report was the feedback)
  await expect(page.getByTestId('toast')).not.toContainText(/Added|Applied/)

  // The preset applied last comes first next time; update it from the current tree.
  await page.getByTestId('preset-apply-open').click()
  await expect(apply.getByTestId('preset-pick-First')).toBeChecked()
  await apply.getByTestId('preset-update').click()
  await page.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(apply.getByTestId('preset-info')).toContainText('Updated “First”')
  await apply.getByRole('button', { name: 'Cancel' }).click()

  // A very long name is cut short, and Export / Delete stay reachable.
  await saveAs('N'.repeat(180))
  await page.getByTestId('preset-apply-open').click()
  const row = apply.locator('li', { hasText: 'NNNNNNNN' })
  await expect(row.getByRole('button', { name: 'Delete' })).toBeInViewport()
  await expect(row.getByRole('button', { name: 'Export' })).toBeInViewport()
  const foot = await apply.getByTestId('preset-apply-confirm').boundingBox()
  expect(foot && foot.y + foot.height).toBeLessThanOrEqual(720)
  expect(errors).toEqual([])
})

test('apply anyway (default): samples lacking a channel get 0 events and a warning badge', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1280, height: 720 })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.locator('input[type=file]').first().setInputFiles([DEMO, PANEL2])
  await expect(page.getByText('demo_pbmc_panel2').first()).toBeVisible({ timeout: 30_000 })
  await page.getByText('demo_pbmc', { exact: true }).first().click()
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByTestId('gate-hitarea').first()).toBeVisible({ timeout: 30_000 })
  await buildTree(page)
  await page.getByTestId('preset-save-open').click()
  await page.getByTestId('preset-name').fill('Anyway')
  await page.getByTestId('preset-save-confirm').click()
  await expect(page.getByTestId('toast')).toContainText('Saved the gating preset')
  await page.getByTestId('preset-apply-open').click()
  const apply = page.getByTestId('preset-apply')
  const lacking = apply.getByTestId('preset-lacking')
  await expect(lacking).toContainText('Apply anyway')
  await expect(lacking).toContainText('(not gated)')
  await expect(lacking).toContainText('new one-sample group')
  await expect(apply.getByTestId('preset-lack-anyway')).toBeChecked()
  await page.screenshot({ path: '../../demo/out/shots/q5/apply-lacking.png' })
  await apply.getByTestId('preset-apply-confirm').click()
  // the gates of the preset are already in this group: keep both sets (see regress8.spec)
  await page
    .getByTestId('preset-dupes')
    .getByRole('button', { name: /^Add as copies/ })
    .click()
  const report = page.getByTestId('preset-report')
  await expect(report.getByTestId('preset-report-summary')).toContainText('Added 2 gates', {
    timeout: 30_000,
  })
  await expect(report.getByTestId('preset-report-samples')).toContainText('lacks')
  await report.getByRole('button', { name: 'Done' }).click()
  // The sample with the other panel keeps its group, and its tree shows the gates marked ⚠ with 0 events.
  await page.getByText('demo_pbmc_panel2').first().click()
  await expect(page.getByTestId('missing-badge').first()).toBeVisible({ timeout: 30_000 })
  await page.screenshot({ path: '../../demo/out/shots/q5/missing-badge.png' })
  expect(errors).toEqual([])
})
