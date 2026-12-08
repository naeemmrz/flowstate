import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { buildFcs, noise } from './fcsBuild'

const N = 3000
const DEMO = path.resolve(import.meta.dirname, '../../../demo/demo_pbmc.fcs')
const FIXTURES = path.resolve(import.meta.dirname, '../../../fixtures')

async function start(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
}

async function importFcs(page: Page, name: string, buffer: Buffer) {
  await page
    .getByTestId('fcs-input')
    .setInputFiles({ name, mimeType: 'application/octet-stream', buffer })
  await expect(
    page.getByRole('row', { name: new RegExp(`^Select ${name.replace('.fcs', '')}`) }),
  ).toBeVisible({
    timeout: 30_000,
  })
}

const gating = (page: Page) => page.getByRole('button', { name: 'Gating', exact: true }).click()

test.describe('leftovers 0.6.2 (round 5)', () => {
  test('a parameter with only NaN/inf values does not break the plot', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    await start(page)
    await importFcs(
      page,
      'nanparam.fcs',
      buildFcs([
        { name: 'FSC-A', values: noise(N, 90000, 20000, 1) },
        { name: 'SSC-A', values: noise(N, 50000, 15000, 2) },
        { name: 'CD3', values: noise(N, 5000, 1500, 3) },
        {
          name: 'Bad',
          values: Array.from({ length: N }, (_, i) =>
            i % 2 ? Number.NaN : Number.POSITIVE_INFINITY,
          ),
        },
      ]),
    )
    await gating(page)
    await expect(page.getByTestId('gate-hitarea')).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('axis-x').click()
    await page.getByRole('option', { name: /^Bad/ }).click()
    await expect(page.getByTestId('no-finite')).toContainText('No finite values')
    await expect(page.getByTestId('no-finite-x')).toHaveText('No finite values')
    await page.screenshot({ path: '../../demo/out/shots/l5/nan-density.png' })
    for (const k of ['Histogram', 'Contour', 'Dot', 'Density']) {
      await page.getByRole('button', { name: k, exact: true }).click()
      await page.getByRole('button', { name: /Fit/ }).click()
      await expect(page.getByTestId('no-finite')).toBeVisible()
    }
    await page.getByRole('button', { name: 'Histogram', exact: true }).click()
    await expect(page.getByTestId('no-finite')).toBeVisible()
    await page.getByRole('button', { name: 'Density', exact: true }).click()
    await expect(page.getByTestId('axis-x')).toBeVisible()
    // switching back works and nothing was thrown
    await page.getByTestId('axis-x').click()
    await page.getByRole('option', { name: /^CD3/ }).click()
    await expect(page.getByTestId('no-finite')).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('a one-parameter file opens on a histogram, with no 2-D tools', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await start(page)
    await importFcs(page, 'solo.fcs', buildFcs([{ name: 'CD3', values: noise(N, 5000, 1500, 7) }]))
    await gating(page)
    await expect(page.getByTestId('gate-hitarea').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.getByRole('button', { name: 'Histogram', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(page.getByRole('button', { name: 'Density', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Polygon gate' })).toHaveCount(0)
    await expect(page.getByTestId('axis-y').first()).toBeDisabled()
    await page.screenshot({ path: '../../demo/out/shots/l5/one-param.png' })
    expect(errors).toEqual([])
  })

  test('a two-parameter file with Time opens on the other parameter as a histogram', async ({
    page,
  }) => {
    await start(page)
    await importFcs(
      page,
      'timed.fcs',
      buildFcs([
        { name: 'Time', values: Array.from({ length: N }, (_, i) => i) },
        { name: 'CD4', values: noise(N, 4000, 1200, 9) },
      ]),
    )
    await gating(page)
    await expect(page.getByTestId('gate-hitarea').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('axis-x').first()).toContainText('CD4')
    await expect(page.getByRole('button', { name: 'Histogram', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  test('undo is available as soon as the imported rows appear', async ({ page }) => {
    await start(page)
    await page.getByTestId('fcs-input').setInputFiles(DEMO)
    await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
      timeout: 30_000,
    })
    // no waiting: the very first Ctrl+Z must find the import (not "Nothing to undo")
    await page.keyboard.press('ControlOrMeta+z')
    await expect(page.getByTestId('confirm-dialog')).toContainText(
      /Undo will remove 1 imported sample/,
      { timeout: 2000 },
    )
    await expect(page.getByTestId('toast')).toHaveCount(0)
  })

  test('a failed analysis keeps its settings and offers Retry with the full error', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await start(page)
    // every value NaN: the engine has no events to analyse and says so
    await importFcs(
      page,
      'allnan.fcs',
      buildFcs(
        ['CD3', 'CD4', 'CD8'].map((name) => ({
          name,
          values: Array.from({ length: 500 }, () => Number.NaN),
        })),
      ),
    )
    await page.getByRole('button', { name: 'Analysis', exact: true }).click()
    await page.getByRole('button', { name: /^PCA/ }).click()
    const form = page.getByRole('form', { name: /PCA settings/ })
    await form.getByLabel('Name').fill('My PCA')
    await form.getByLabel('Events per sample').fill('321')
    await form.getByRole('button', { name: 'Run' }).click()
    const err = form.getByTestId('run-error')
    await expect(err).toBeVisible({ timeout: 60_000 })
    await page.screenshot({ path: '../../demo/out/shots/l5/run-error.png' })
    await expect(err.getByTestId('run-error-text')).toContainText('Need at least 10 events')
    // the settings are still there, the failed run is listed once, Retry runs it again
    await expect(form.getByLabel('Name')).toHaveValue('My PCA')
    await expect(form.getByLabel('Events per sample')).toHaveValue('321')
    const history = page.getByRole('region', { name: 'Run history' })
    await expect(history.getByText('Failed').first()).toBeVisible()
    await form.getByTestId('run-retry').click()
    await expect(err).toBeVisible({ timeout: 60_000 })
    await expect(form.getByLabel('Name')).toHaveValue('My PCA')
    await expect(history.locator('tbody tr')).toHaveCount(1)
    await expect(form.getByTestId('run-error-copy')).toBeVisible()
  })

  test('importer warnings read as one line each, with the raw message under Details', async ({
    page,
  }) => {
    await start(page)
    await importFcs(page, 'demo_pbmc.fcs', readFileSync(DEMO))
    await page
      .getByTestId('wsp-input')
      .setInputFiles(path.join(FIXTURES, 'wsp/gml/gml_all_gates.xml'))
    const review = page.getByRole('region', { name: 'FlowJo import review' })
    await expect(review).toBeVisible({ timeout: 30_000 })
    const items = review.getByTestId('warning-item')
    // a long list is folded away; open it
    await review.locator('.fsx-wsp-issues > summary').click()
    await expect(items.first()).toBeVisible()
    const n = await items.count()
    for (let k = 0; k < n; k++) {
      const line = (await items.nth(k).locator('> span').first().textContent()) ?? ''
      expect(line.length).toBeLessThanOrEqual(150)
    }
    const details = items.first().locator('details')
    await expect(details).not.toHaveAttribute('open', '')
    await details.locator('summary').click()
    await expect(items.first().getByTestId('warning-raw')).toBeVisible()
    await page.screenshot({ path: '../../demo/out/shots/l5/wsp-warnings.png' })
  })

  test('gating shows a loading placeholder while a reloaded sample is read', async ({ page }) => {
    test.setTimeout(180_000)
    await start(page)
    const n = 1_500_000
    await importFcs(
      page,
      'slow.fcs',
      buildFcs(
        ['FSC-A', 'SSC-A', 'CD3', 'CD4', 'CD8', 'CD19'].map((name, k) => ({
          name,
          values: noise(n, 50000 + k * 1000, 9000, k + 1),
        })),
      ),
    )
    // autosave, then a reload: the sample comes back from the project store and loads again
    await page.waitForTimeout(2500)
    await page.reload()
    // Go to Gating as soon as the shell renders: on a fast machine the sample can finish loading
    // within a second or two, so the placeholder is only checked when the load is still running.
    await gating(page)
    const wait = page.getByTestId('gating-loading')
    const plot = page.getByTestId('gate-hitarea').first()
    await expect(wait.or(plot)).toBeVisible({ timeout: 30_000 })
    if (await wait.isVisible()) {
      // one look at the DOM: the load can finish between two separate checks
      const seen = await page.evaluate(() => {
        const q = (id: string) => document.querySelector(`[data-testid="${id}"]`)
        if (!q('gating-loading')) return null
        return {
          text: q('gating-loading-text')?.textContent ?? '',
          x: (q('axis-x-loading') as HTMLButtonElement | null)?.disabled,
          y: (q('axis-y-loading') as HTMLButtonElement | null)?.disabled,
        }
      })
      if (seen) expect(seen).toEqual({ text: expect.stringContaining('slow'), x: true, y: true })
      await page.screenshot({ path: '../../demo/out/shots/l5/loading.png' })
    }
    await expect(plot).toBeVisible({ timeout: 120_000 })
    await expect(wait).toHaveCount(0)
  })

  test('table templates replace or append, remember the choice; export names are safe', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await start(page)
    await importFcs(page, 'demo_pbmc.fcs', readFileSync(DEMO))
    await page.getByRole('button', { name: 'Tables', exact: true }).click()
    await page.getByRole('button', { name: /Create counts/ }).click()
    const list = page.getByRole('list', { name: 'Table columns' })
    await expect(list).toBeVisible()
    const count = () => list.getByRole('listitem').count()
    const base = await count()
    expect(base).toBeGreaterThan(0)
    await page.getByLabel('Template name').fill('Basics')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    // append: the columns follow the existing ones and clashing headers are numbered
    await page.getByRole('button', { name: 'Append template Basics' }).click()
    await expect.poll(count).toBe(base * 2)
    const labels = await list
      .getByRole('textbox', { name: /^Label of column/ })
      .evaluateAll((els) =>
        els.map((e) => (e as HTMLInputElement).value || (e as HTMLInputElement).placeholder),
      )
    expect(new Set(labels).size).toBe(labels.length)
    // the choice is remembered: Append stays the highlighted one after a reload
    await expect(page.getByRole('button', { name: 'Append template Basics' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await page.waitForTimeout(1500)
    await page.reload()
    await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
    await page.getByRole('button', { name: 'Tables', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Append template Basics' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await page.getByRole('button', { name: 'Replace with template Basics' }).click()
    await expect.poll(count).toBe(base)
    // export file names: unsafe characters become "_", unicode letters stay
    await page.getByLabel('Table name').fill('50% of "CD3+/CD4+": αβ?')
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: /^CSV$/ }).click()
    const name = (await download).suggestedFilename()
    expect(name).toBe('50pct of _CD3+_CD4+_ αβ.csv')
  })

  test('FlowJo quadrants import as one quadrant gate with a movable cross', async ({ page }) => {
    test.setTimeout(120_000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await start(page)
    await importFcs(
      page,
      'test_data_diamond_01.fcs',
      readFileSync(path.join(FIXTURES, 'fcs/small/test_data_diamond_01.fcs')),
    )
    await page
      .getByTestId('wsp-input')
      .setInputFiles(path.join(FIXTURES, 'wsp/simple_diamond_example_quad_gate.wsp'))
    const review = page.getByRole('region', { name: 'FlowJo import review' })
    await expect(review).toBeVisible({ timeout: 30_000 })
    await review.getByRole('button', { name: /^Import into 1 sample/ }).click()
    await expect(page.getByTestId('wsp-summary')).toContainText('0 differ', { timeout: 60_000 })
    await gating(page)
    await expect(page.getByTestId('gate-hitarea').first()).toBeVisible({ timeout: 30_000 })
    // one cross handle for the four quadrants (four loose rectangles have none)
    await expect(page.locator('svg.fs-g-svg circle.fs-g-handle')).toHaveCount(1)
    for (const q of ['Q1', 'Q2', 'Q3', 'Q4'])
      await expect(page.getByTestId(new RegExp(`^tree-${q}`))).toHaveCount(1)
    expect(errors).toEqual([])
  })

  test('cluster gates are named from the cluster profile', async ({ page }) => {
    test.setTimeout(240_000)
    await start(page)
    await importFcs(page, 'demo_pbmc.fcs', readFileSync(DEMO))
    await page.getByRole('button', { name: 'Analysis', exact: true }).click()
    await page.getByRole('button', { name: /^k-means/ }).click()
    const form = page.getByRole('form', { name: /k-means settings/ })
    for (const m of ['FSC-A', 'SSC-A', 'Live'])
      await form.getByRole('checkbox', { name: new RegExp(`^${m}`) }).uncheck()
    for (const m of ['CD3', 'CD4', 'CD8', 'CD19', 'CD14'])
      await form.getByRole('checkbox', { name: new RegExp(`^${m}`) }).check()
    await form.getByLabel('Events per sample').fill('4000')
    await form.getByLabel('Clusters (k)').fill('6')
    await form.getByRole('button', { name: 'Run' }).click()
    const res = page.getByRole('region', { name: 'Results of k-means 1' })
    await expect(res).toBeVisible({ timeout: 120_000 })
    await res.getByRole('button', { name: 'Make gates from clusters' }).click()
    await expect(res.getByText(/gates? added/)).toBeVisible()
    await gating(page)
    const rows = page.getByTestId(/^tree-C(luster )?\d+( |$)/)
    await expect(rows.first()).toBeVisible({ timeout: 15_000 })
    const ids = await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-testid') ?? ''))
    expect(ids.length).toBeGreaterThan(1)
    expect(new Set(ids).size).toBe(ids.length)
    // marker phenotypes, e.g. "C2 CD3+ CD4+ CD8-"
    expect(ids.some((n) => /^tree-C\d+ (CD\d+[+-] ?)+$/.test(n))).toBe(true)
    await page.screenshot({ path: '../../demo/out/shots/l5/cluster-names.png' })
  })
})
