import { existsSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { buildFcs } from './fcsBuild'

const demo = path.resolve(import.meta.dirname, '../../../demo/demo_pbmc.fcs')
const shots = (name: string) =>
  path.resolve(import.meta.dirname, '../../../demo/out/shots/ana-qc', name)

test('run QC, read the report, gate good events and see the gate in Gating', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(demo)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })

  await page.getByRole('button', { name: 'QC', exact: true }).click()
  await expect(page.getByRole('main', { name: 'QC & CyTOF' })).toBeVisible()
  await page.getByRole('button', { name: /Run QC on demo_pbmc/ }).click()
  await expect(page.getByTestId('qc-report')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('qc-report')).toContainText('50,000')
  await expect(page.getByText(/flagged/).first()).toBeVisible()

  await page.getByRole('button', { name: /Gate good events/ }).click()
  await expect(page.getByText(/Added gate “QC pass”/)).toBeVisible({ timeout: 30_000 })

  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByText('QC pass').first()).toBeVisible({ timeout: 30_000 })
  expect(errors).toEqual([])
})

async function openQc(page: import('@playwright/test').Page, errors: string[]) {
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(demo)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
  await page.getByRole('button', { name: 'QC', exact: true }).click()
  await expect(page.getByRole('main', { name: 'QC & CyTOF' })).toBeVisible()
}

test('CyTOF tools refuse a non-CyTOF file up front and never crash the app', async ({ page }) => {
  const errors: string[] = []
  await openQc(page, errors)
  const main = page.getByRole('main', { name: 'QC & CyTOF' })
  await page.getByRole('tab', { name: /CyTOF tools/ }).click()
  await expect(page.getByRole('tab', { name: 'Bead normalisation' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Normalise demo_pbmc/ })).toBeDisabled()
  await expect(main.getByText(/needs the EQ bead channels/)).toHaveCount(1)

  // Gaussian filter: refused with a clear message instead of "kept 100%"
  await page.getByRole('tab', { name: 'Gaussian filter' }).click()
  await expect(page.getByRole('button', { name: /Filter demo_pbmc/ })).toBeDisabled()
  await expect(main.getByText(/pulse parameters Event_length, Center/)).toHaveCount(1)
  await expect(page.getByTestId('gauss-report')).toHaveCount(0)

  // Debarcoding: fluorescence channels ask for confirmation before running
  await page.getByRole('tab', { name: 'Debarcoding' }).click()
  const boxes = page.getByRole('group', { name: 'Barcode channels' }).getByRole('checkbox')
  for (let i = 0; i < 6; i++) await boxes.nth(i).check()
  await page.getByRole('button', { name: /^Debarcode demo_pbmc/ }).click()
  const confirm = page.getByRole('alertdialog', { name: 'Check barcode channels' })
  await expect(confirm).toContainText(/not mass channels|None of the selected channels/)
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirm).toHaveCount(0)
  await expect(page.getByTestId('debarcode-report')).toHaveCount(0)
  await page.screenshot({ path: shots('cytof_debarcode_refused.png') })
  expect(errors).toEqual([])
})

test('QC settings are validated inline and the QC tab owns its messages', async ({ page }) => {
  const errors: string[] = []
  await openQc(page, errors)
  await page.getByRole('tab', { name: 'Quality control' }).click()
  const run = page.getByRole('button', { name: /Run QC on demo_pbmc/ })
  await expect(run).toBeEnabled()
  const doublet = page.getByLabel('Doublet z threshold')
  await doublet.fill('-1')
  await expect(
    page.getByText('The doublet threshold must be greater than 0.', { exact: true }),
  ).toBeVisible()
  await expect(run).toBeDisabled()
  await expect(page.getByRole('button', { name: /^QC (group|all)/ })).toBeDisabled()
  await expect(page.getByText(/doublet_k/)).toHaveCount(0)
  await page.screenshot({ path: shots('qc_invalid_param.png') })
  await doublet.fill('3.5')
  await expect(run).toBeEnabled()
  await run.click()
  await expect(page.getByTestId('qc-report')).toBeVisible({ timeout: 60_000 })
  // the report exports as CSV
  const dl = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export CSV' }).click()
  const file = await dl
  expect(file.suggestedFilename()).toBe('qc_report_demo_pbmc.csv')
  const text = await (await import('node:fs/promises')).readFile(
    (await file.path()) as string,
    'utf8',
  )
  expect(text.split('\n')[0]).toBe('section,sample,reason,events,percent,start_s,end_s,bin,channel')
  expect(text).toContain('summary,demo_pbmc')
  await page.screenshot({ path: shots('qc_report.png'), fullPage: true })
  expect(errors).toEqual([])
})

const donors = [1, 2, 3, 4].map((i) =>
  path.resolve(import.meta.dirname, `../../../demo/beta/data/panel_donor${i}.fcs`),
)

test('signal drift: no false positives on stable panels', async ({ page }) => {
  test.skip(!donors.every((f) => existsSync(f)), 'demo/beta/data panel donors not generated')
  test.setTimeout(300_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(donors)
  for (const i of [1, 2, 3, 4])
    await expect(page.getByText(`panel_donor${i}`).first()).toBeVisible({ timeout: 120_000 })
  await page.getByRole('button', { name: 'QC', exact: true }).click()
  await page.getByRole('button', { name: /^QC (group|all) \(4\)/ }).click()
  for (const i of [1, 2, 3, 4]) {
    await page
      .getByRole('button', { name: new RegExp(`panel_donor${i}`) })
      .first()
      .click()
    const card = page.getByTestId('qc-report').locator('.fsq-card', { hasText: 'Signal drift' })
    await expect(card.locator('.fsq-card-v')).toHaveText('0', { timeout: 120_000 })
    await expect(page.getByTestId('qc-drift-channels')).toHaveCount(0)
  }
  await page.screenshot({ path: shots('qc_drift_donors.png'), fullPage: true })
  expect(errors).toEqual([])
})

test('debarcoding kept anyway stays marked as low confidence', async ({ page }) => {
  const errors: string[] = []
  await openQc(page, errors)
  await page.getByRole('tab', { name: /CyTOF tools/ }).click()
  await page.getByRole('tab', { name: 'Debarcoding' }).click()
  const boxes = page.getByRole('group', { name: 'Barcode channels' }).getByRole('checkbox')
  for (let i = 0; i < 6; i++) await boxes.nth(i).check()
  await page.getByRole('button', { name: /^Debarcode demo_pbmc/ }).click()
  await page
    .getByRole('alertdialog', { name: 'Check barcode channels' })
    .getByRole('button', { name: 'Debarcode anyway' })
    .click()
  const banner = page.getByTestId('debarcode-low-confidence')
  await expect(banner).toBeVisible({ timeout: 60_000 })
  await expect(banner).toContainText('Low confidence')
  await page.getByRole('button', { name: /Create gates per barcode/ }).click()
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByText(/Barcode \d+ \(low confidence\)/).first()).toBeVisible({
    timeout: 30_000,
  })
  await page.getByRole('button', { name: 'QC', exact: true }).click()
  await expect(page.getByTestId('debarcode-low-confidence')).toBeVisible()
  await page.screenshot({ path: shots('cytof_debarcode_low_confidence.png') })
  expect(errors).toEqual([])
})

const B3 = (f: string) => path.resolve(import.meta.dirname, `../../../demo/beta/b3-algo/${f}`)

test('QC export: this sample by default, or every sample in the group', async ({ page }) => {
  const files = [B3('drift_step_cd3.fcs'), B3('drift_ramp_cd4.fcs')]
  test.skip(!files.every((f) => existsSync(f)), 'beta drift files not generated')
  test.setTimeout(300_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(files)
  for (const n of ['drift_step_cd3', 'drift_ramp_cd4'])
    await expect(page.getByText(n).first()).toBeVisible({ timeout: 120_000 })
  await page.getByRole('button', { name: 'QC', exact: true }).click()
  await page.getByRole('button', { name: /^QC (group|all) \(2\)/ }).click()
  await page
    .getByRole('button', { name: /drift_step_cd3/ })
    .first()
    .click()
  await expect(page.getByTestId('qc-report')).toBeVisible({ timeout: 120_000 })
  const read = async () => {
    const dl = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Export CSV' }).click()
    const file = await dl
    const text = await (await import('node:fs/promises')).readFile(
      (await file.path()) as string,
      'utf8',
    )
    return { name: file.suggestedFilename(), text }
  }
  await expect(page.getByLabel('Samples to export')).toHaveValue('sample')
  const one = await read()
  expect(one.name).toBe('qc_report_drift_step_cd3.csv')
  expect(one.text).toContain('summary,drift_step_cd3')
  expect(one.text).not.toContain('drift_ramp_cd4')
  await page.getByLabel('Samples to export').selectOption('group')
  const all = await read()
  expect(all.text).toContain('summary,drift_step_cd3')
  expect(all.text).toContain('summary,drift_ramp_cd4')
  expect(errors).toEqual([])
})

test('debarcoding pre-selects the palladium channels of a CyTOF file', async ({ page }) => {
  const file = B3('barcoded_cytof.fcs')
  test.skip(!existsSync(file), 'beta barcoded file not generated')
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(file)
  await expect(page.getByText('barcoded_cytof').first()).toBeVisible({ timeout: 60_000 })
  await page.getByRole('button', { name: 'QC', exact: true }).click()
  await page.getByRole('tab', { name: /CyTOF tools/ }).click()
  await page.getByRole('tab', { name: 'Debarcoding' }).click()
  const boxes = page.getByRole('group', { name: 'Barcode channels' }).getByRole('checkbox', {
    checked: true,
  })
  await expect(boxes).toHaveCount(6)
  await expect(page.getByRole('button', { name: /^Debarcode barcoded_cytof/ })).toBeEnabled()
  await expect(page.getByText('Select the barcode channels.')).toHaveCount(0)
  await page.screenshot({ path: shots('cytof_debarcode_preselected.png') })
  expect(errors).toEqual([])
})

test('a sample flagged for review offers a channel × Time plot that opens in Gating at the root', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  // 20,000 events; the first 2,000 arrive in a burst (a clog clearing), the rest at a steady rate
  const n = 20_000
  const time: number[] = []
  const fsc: number[] = []
  const ssc: number[] = []
  const fitc: number[] = []
  for (let i = 0; i < n; i++) {
    time.push(i < 2000 ? i * 0.05 : 100 + (i - 2000) * 1)
    fsc.push(50_000 + ((i * 7919) % 1000) * 40)
    ssc.push(30_000 + ((i * 104_729) % 1000) * 30)
    fitc.push(((i * 15_485_863) % 1000) * 100)
  }
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'burst.fcs',
      mimeType: 'application/octet-stream',
      buffer: buildFcs(
        [
          { name: 'FSC-A', values: fsc },
          { name: 'SSC-A', values: ssc },
          { name: 'FITC-A', values: fitc },
          { name: 'Time', values: time, range: 1_000_000 },
        ],
        'burst.fcs',
        { $TIMESTEP: '0.01' },
      ),
    })
  await expect(page.getByRole('row', { name: /^Select burst/ })).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'QC', exact: true }).click()
  await page.getByRole('button', { name: /Run QC on burst/ }).click()
  await expect(page.getByTestId('qc-report')).toBeVisible({ timeout: 60_000 })
  const review = page.getByTestId('qc-review')
  await expect(review).toBeVisible()
  await expect(review).toContainText(/never removes events/)
  await page.getByTestId('qc-open-time').click()
  await expect(page.getByRole('main', { name: 'Gating' })).toBeVisible()
  await expect(page.getByTestId('axis-x')).toContainText(/Time/, { timeout: 30_000 })
  await expect(page.getByTestId('axis-y')).toContainText(/FITC/)
  expect(errors).toEqual([])
})
