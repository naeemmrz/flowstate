import { existsSync } from 'node:fs'
import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'

const ICS = path.resolve(
  import.meta.dirname,
  '../../../demo/datasets/facs_ics/101_DEN084Y5_15_E01_008_clean.fcs',
)
const PANEL = path.resolve(import.meta.dirname, '../../../demo/beta/data/panel_donor1.fcs')

const plot = (page: Page) =>
  page.locator('figure').filter({ has: page.getByTestId('gate-hitarea') })

async function at(page: Page, fx: number, fy: number) {
  const box = await page.getByTestId('gate-hitarea').boundingBox()
  if (!box) throw new Error('plot not rendered')
  return { x: box.x + fx * box.width, y: box.y + (1 - fy) * box.height }
}

const selectSample = async (page: Page, name: RegExp) => {
  await page.getByRole('button', { name: 'Workspace', exact: true }).click()
  await page.getByRole('row', { name: name }).click()
}

test('map a gate channel onto another panel: counts appear, table cell fills, undo removes it', async ({
  page,
}) => {
  test.skip(!existsSync(PANEL), 'demo/beta/data/panel_donor1.fcs is not generated')
  test.setTimeout(240_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles([ICS, PANEL])
  await expect(page.getByRole('row', { name: /^Select panel_donor1/ })).toContainText('ready', {
    timeout: 120_000,
  })
  await expect(page.getByRole('row', { name: /^Select 101_DEN/ })).toContainText('ready', {
    timeout: 120_000,
  })

  // CD3 histogram range gate on the ICS sample
  await selectSample(page, /^Select 101_DEN/)
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByTestId('gate-hitarea')).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('x')
  await page
    .getByRole('dialog', { name: 'Choose parameter' })
    .getByRole('combobox')
    .fill('CD3 APC-H7 FLR-A')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Histogram' }).click()
  await expect(plot(page).getByLabel(/^X axis: CD3 APC-H7 FLR-A/)).toBeVisible()
  await page.getByTestId('tool-range').click()
  const a = await at(page, 0.02, 0.5)
  const b = await at(page, 0.98, 0.5)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
  await expect
    .poll(async () =>
      Number(
        (await page.getByTestId('tree-Gate 1').locator('.fs-g-rowcount').innerText()).replace(
          /\D/g,
          '',
        ),
      ),
    )
    .toBeGreaterThan(0)

  // the panel sample lacks the channel; the plot offers "Use BUV395-A (CD3)"
  await selectSample(page, /^Select panel_donor1/)
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await page.getByTestId('tree-Gate 1').click()
  await expect(page.getByTestId('missing-badge').first()).toBeVisible({ timeout: 30_000 })
  // the dialog opened from the plot's message takes mouse clicks
  await page.locator('.fs-g-overlay-msg').getByTestId('channel-map-open').first().click()
  const dlg = page.getByTestId('channel-map-dialog')
  await expect(dlg).toBeVisible()
  await dlg.getByRole('button', { name: 'Cancel' }).click()
  await expect(dlg).toHaveCount(0)
  const use = page.getByTestId('channel-map-use').first()
  await expect(use).toHaveText(/Use BUV395-A \(CD3\)/)
  await use.click()
  await expect(page.getByTestId('missing-badge')).toHaveCount(0, { timeout: 30_000 })
  await expect
    .poll(
      async () =>
        Number(
          (await page.getByTestId('tree-Gate 1').locator('.fs-g-rowcount').innerText()).replace(
            /\D/g,
            '',
          ),
        ),
      {
        timeout: 30_000,
      },
    )
    .toBeGreaterThan(0)

  // a plot change made on the mapped sample keeps the group's own channel for the other samples
  await page.getByTestId('tree-Gate 1').dblclick()
  await page.getByRole('button', { name: 'Contour' }).click()
  await page.getByRole('button', { name: 'Histogram' }).click()
  await selectSample(page, /^Select 101_DEN/)
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await page.getByTestId('tree-Gate 1').click()
  await expect(plot(page).getByLabel(/^X axis: CD3 APC-H7 FLR-A/)).toBeVisible()
  await expect(page.getByTestId('missing-badge')).toHaveCount(0)

  // the workspace inspector lists the mapping
  await selectSample(page, /^Select panel_donor1/)
  await expect(page.getByTestId('ws-param-map')).toContainText('CD3 APC-H7 FLR-A → BUV395-A')

  // the table cell of the panel sample is filled
  await page.getByRole('button', { name: 'Tables', exact: true }).click()
  await page
    .getByRole('button', { name: /counts and % parent/i })
    .first()
    .click()
  const table = page.getByRole('table', { name: 'Counts and % parent' })
  const row = table.getByRole('row').filter({ hasText: 'panel_donor1' })
  await expect(page.getByText(/Computing \d+\/\d+/)).toHaveCount(0, { timeout: 60_000 })
  await expect(row).toContainText(/\d{2,}/, { timeout: 60_000 })
  await expect(
    row
      .locator('td')
      .filter({ hasText: /^[\d,]+$/ })
      .first(),
  ).toBeVisible()

  // undo: the table creation and the plot changes first, then the mapping
  await page.getByRole('button', { name: 'Workspace', exact: true }).click()
  const map = page.getByTestId('ws-param-map')
  for (let k = 0; k < 8 && (await map.count()) > 0; k++) {
    await page.keyboard.press('ControlOrMeta+z')
    await page.waitForTimeout(150)
  }
  await expect(map).toHaveCount(0)
  // the gate is still there: only the mapping went
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
  expect(errors).toEqual([])
})

test('a mapped sample is drawn in Layout, listed with the dialog from the plot, and joins an analysis', async ({
  page,
}) => {
  test.skip(!existsSync(PANEL), 'demo/beta/data/panel_donor1.fcs is not generated')
  test.setTimeout(300_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles([ICS, PANEL])
  for (const n of [/^Select panel_donor1/, /^Select 101_DEN/])
    await expect(page.getByRole('row', { name: n })).toContainText('ready', { timeout: 120_000 })

  await selectSample(page, /^Select 101_DEN/)
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByTestId('gate-hitarea')).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('x')
  await page
    .getByRole('dialog', { name: 'Choose parameter' })
    .getByRole('combobox')
    .fill('CD3 APC-H7 FLR-A')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Histogram' }).click()
  await page.getByTestId('tool-range').click()
  const a = await at(page, 0.02, 0.5)
  const b = await at(page, 0.98, 0.5)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tree-Gate 1')).toBeVisible()

  // the plot's own dialog names the missing parameter and Apply works with the mouse
  await selectSample(page, /^Select panel_donor1/)
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await page.getByTestId('tree-Gate 1').click()
  await expect(page.getByTestId('plot-lacks-param').first()).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('plot-lacks-param').first().getByTestId('channel-map-open').click()
  const dlg = page.getByTestId('channel-map-dialog')
  await expect(dlg).toBeVisible()
  const sel = dlg.getByTestId('channel-map-select-CD3 APC-H7 FLR-A')
  expect((await sel.boundingBox())?.width ?? 0).toBeGreaterThan(200)
  await sel.selectOption('BUV395-A')
  // ICS (262,144) and the panel (4,194,304 or not) may differ: any warning is shown in the dialog
  await dlg.getByTestId('channel-map-apply').click()
  await expect(dlg).toHaveCount(0)
  await expect(page.getByTestId('missing-badge')).toHaveCount(0, { timeout: 30_000 })

  // Layout: a strategy page of the mapped sample draws the gate (no note, no export problem)
  await page.getByRole('button', { name: 'Layout', exact: true }).click()
  await page.getByTestId('layout-strategy-side').click()
  const every = page.getByRole('checkbox', { name: /One page per sample/ })
  if (await every.isVisible()) await every.check()
  await page.getByTestId('strategy-create').click()
  const thumbs = page.getByTestId('layout-page-thumb')
  await expect(thumbs.first()).toBeVisible()
  const mapped = page.getByTestId('layout-page-sample').filter({ hasText: 'panel_donor1' })
  if ((await mapped.count()) > 0) await mapped.first().click()
  const svg = page.getByTestId('layout-page').locator('svg').first()
  await expect
    .poll(async () => (await svg.innerHTML()).includes('Gate 1'), { timeout: 30_000 })
    .toBe(true)
  expect(await svg.innerHTML()).not.toContain('data-fs-missing')

  // Analysis: the mapped marker is a shared parameter, listed under the group's name
  await page.getByRole('button', { name: 'Analysis', exact: true }).click()
  await page.getByRole('button', { name: /^PCA/ }).click()
  const form = page.getByRole('form').first()
  await expect(form.getByRole('checkbox', { name: /^CD3 APC-H7 FLR-A/ })).toBeVisible()
  // two parameters: the marker (mapped on the panel sample) and a scatter channel
  await form.getByRole('checkbox', { name: /^FSC-A/ }).check()
  await page.getByRole('button', { name: 'Run', exact: true }).first().click()
  await expect(page.getByRole('region', { name: /Results of PCA/ })).toBeVisible({
    timeout: 120_000,
  })
  expect(errors).toEqual([])
})

test('no "Ranges differ" note on CyTOF biaxials: $PnR of mass channels is a per-file maximum', async ({
  page,
}) => {
  test.setTimeout(180_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  const dir = path.resolve(import.meta.dirname, '../../../demo/datasets/cytof_bcrxl')
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page
    .getByTestId('fcs-input')
    .setInputFiles([
      path.join(dir, 'PBMC8_30min_patient1_BCR-XL.fcs'),
      path.join(dir, 'PBMC8_30min_patient2_BCR-XL.fcs'),
    ])
  for (const p of [1, 2])
    await expect(
      page.getByRole('row', { name: new RegExp(`^Select PBMC8_30min_patient${p}`) }),
    ).toContainText('ready', { timeout: 120_000 })
  // a gate on CD33 x CD14 drawn on patient 1 (CD14 spans 140 there, 876 in patient 2)
  await selectSample(page, /^Select PBMC8_30min_patient1/)
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByTestId('gate-hitarea')).toBeVisible({ timeout: 30_000 })
  for (const [key, name] of [
    ['x', 'CD33(Nd148)Dd'],
    ['y', 'CD14(Gd160)Dd'],
  ] as const) {
    await page.keyboard.press(key)
    await page.getByRole('dialog', { name: 'Choose parameter' }).getByRole('combobox').fill(name)
    await page.keyboard.press('Enter')
  }
  await expect(plot(page).getByLabel(/^Y axis: CD14\(Gd160\)Dd/)).toBeVisible()
  await page.getByTestId('tool-rect').click()
  const a = await at(page, 0.2, 0.2)
  const b = await at(page, 0.6, 0.6)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
  await expect(page.getByTestId('plot-map-note')).toHaveCount(0)
  // patient 2, same axes: no banner
  await selectSample(page, /^Select PBMC8_30min_patient2/)
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(plot(page).getByLabel(/^Y axis: CD14\(Gd160\)Dd/)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('gate-hitarea')).toBeVisible()
  await page.waitForTimeout(500)
  await expect(page.getByTestId('plot-map-note')).toHaveCount(0)
  expect(errors).toEqual([])
})
