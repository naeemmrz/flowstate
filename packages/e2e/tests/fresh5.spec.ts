import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

async function boot(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
}

async function loadDemo(page: Page) {
  await boot(page)
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'demo_pbmc.fcs',
      mimeType: 'application/octet-stream',
      buffer: readFileSync(DEMO),
    })
  await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
}

const toast = (page: Page) => page.getByTestId('toast')

test.describe('first hour: onboarding', () => {
  test('rail has labels, the getting started card guides a new user and can be reopened', async ({
    page,
  }) => {
    await boot(page)
    const rail = page.getByRole('navigation', { name: 'Primary' })
    await expect(rail).toContainText('Workspace')
    await expect(rail).toContainText('Compensate')
    await expect(rail).toContainText('Help')
    const card = page.getByTestId('getting-started')
    await expect(card).toBeVisible()
    for (const t of ['Add data', 'Gating', 'Layout', 'Export', 'Keyboard shortcuts', 'User guide'])
      await expect(card).toContainText(t)
    // before there is data, steps 2 to 4 wait (no dead end): the card stays where it is
    await expect(card.getByTestId('gs-need-data')).toBeVisible()
    for (const id of ['gs-gating', 'gs-layout', 'gs-tables'])
      await expect(card.getByTestId(id)).toHaveAttribute('aria-disabled', 'true')
    // a click on a waiting step does nothing (aria-disabled, so forced past Playwright's check)
    await card.getByTestId('gs-gating').click({ force: true })
    await expect(page.getByRole('heading', { level: 1, name: 'Workspace' })).toBeVisible()
    await expect(card).toBeVisible()
    // with data it stays, as one line with the next step, ticking step 1; a step leads to its view
    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles({
        name: 'demo_pbmc.fcs',
        mimeType: 'application/octet-stream',
        buffer: readFileSync(DEMO),
      })
    await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
    // the import report takes the card's place until it goes
    await page.getByTestId('import-report').getByRole('button', { name: 'Dismiss' }).click()
    await expect(card).toHaveAttribute('data-compact', 'true')
    await expect(card).toContainText('1 of 4 done')
    await expect(card).toContainText('Next: Gating')
    await card.getByTestId('gs-expand').click()
    await expect(card.locator('li[data-done]')).toHaveCount(1)
    await card.getByTestId('gs-gating').click()
    await expect(page.getByRole('heading', { level: 1, name: 'Gating' })).toBeVisible()
    await page.getByRole('button', { name: 'Workspace', exact: true }).click()
    await expect(card).toBeVisible()
    // dismiss: stays away after a reload
    await card.getByRole('button', { name: 'Dismiss getting started' }).click()
    await expect(card).toBeHidden()
    await page.reload()
    await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, {
      timeout: 30_000,
    })
    await expect(page.getByTestId('getting-started')).toBeHidden()
    // Help (concepts first) reopens it
    await page.getByTestId('rail-help').click()
    await expect(page.getByTestId('help-concepts')).toContainText('Gate and population')
    await expect(page.getByRole('button', { name: 'User guide' })).toBeVisible()
    await page.getByTestId('help-getting-started').click()
    await expect(page.getByTestId('getting-started')).toBeVisible()
  })

  test('the rail collapses to icons and remembers it', async ({ page }) => {
    await boot(page)
    const rail = page.getByRole('navigation', { name: 'Primary' })
    await page.getByTestId('rail-toggle').click()
    await expect(rail).not.toContainText('Workspace')
    await page.reload()
    await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, {
      timeout: 30_000,
    })
    await expect(rail).not.toContainText('Workspace')
    await page.getByTestId('rail-toggle').click()
    await expect(rail).toContainText('Workspace')
  })

  test('with samples the card is one line until dismissed', async ({ page }) => {
    await loadDemo(page)
    await page.getByTestId('import-report').getByRole('button', { name: 'Dismiss' }).click()
    const card = page.getByTestId('getting-started')
    await expect(card).toBeVisible()
    await expect(card).toHaveAttribute('data-compact', 'true')
    await card.getByRole('button', { name: 'Dismiss getting started' }).click()
    await expect(card).toBeHidden()
  })

  test('palette has Help entries', async ({ page }) => {
    await boot(page)
    await page.keyboard.press('Control+k')
    await page.keyboard.type('getting started')
    await expect(page.getByRole('option', { name: /getting started card/i })).toBeVisible()
  })
})

test.describe('first hour: saving', () => {
  test('without a file picker, Ctrl+S downloads a copy and says so; autosave shows in the status bar', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      // biome-ignore lint/suspicious/noExplicitAny: removing a browser API for the test
      delete (window as any).showSaveFilePicker
    })
    await loadDemo(page)
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.keyboard.press('Control+s'),
    ])
    expect(dl.suggestedFilename()).toMatch(/\.flowstate$/)
    expect(readFileSync(await dl.path()).length).toBeGreaterThan(100)
    await expect(toast(page)).toContainText('Saved a copy to Downloads')
    await expect(page.getByTestId('autosave-status')).toContainText(/Autosaved/, {
      timeout: 15_000,
    })
  })

  test('a picker the browser refuses falls back to a download', async ({ page }) => {
    await page.addInitScript(() => {
      // biome-ignore lint/suspicious/noExplicitAny: stubbing a browser API for the test
      ;(window as any).showSaveFilePicker = () =>
        Promise.reject(new DOMException('blocked', 'SecurityError'))
    })
    await loadDemo(page)
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.keyboard.press('Control+s'),
    ])
    expect(dl.suggestedFilename()).toMatch(/\.flowstate$/)
    await expect(toast(page)).toContainText('Saved a copy to Downloads')
  })

  test('cancelling the picker says nothing was saved', async ({ page }) => {
    await page.addInitScript(() => {
      // biome-ignore lint/suspicious/noExplicitAny: stubbing a browser API for the test
      ;(window as any).showSaveFilePicker = () =>
        new Promise((_, reject) =>
          setTimeout(() => reject(new DOMException('cancelled', 'AbortError')), 600),
        )
    })
    await loadDemo(page)
    await page.keyboard.press('Control+s')
    await expect(toast(page)).toContainText('Nothing saved')
  })

  test('a chosen file reports Saved <name>', async ({ page }) => {
    await page.addInitScript(() => {
      // biome-ignore lint/suspicious/noExplicitAny: stubbing a browser API for the test
      ;(window as any).showSaveFilePicker = async () => ({
        name: 'mine.flowstate',
        kind: 'file',
        createWritable: async () => ({
          write: async () => undefined,
          close: async () => undefined,
        }),
        queryPermission: async () => 'granted',
      })
    })
    await loadDemo(page)
    await page.keyboard.press('Control+s')
    await expect(toast(page)).toContainText('Saved mine.flowstate')
  })

  test('a reload says the last session was restored', async ({ page }) => {
    await loadDemo(page)
    // wait for the autosave to land before reloading
    await expect(page.getByTestId('autosave-status')).toBeVisible({ timeout: 15_000 })
    await page.reload()
    await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
    // short, and gone by itself in a few seconds (it must not sit over the results)
    await expect(toast(page)).toHaveText('Last session restored')
    await expect(toast(page)).toBeHidden({ timeout: 4500 })
  })
})

test.describe('first hour: layout editor', () => {
  async function openLayout(page: Page) {
    await loadDemo(page)
    await page.getByRole('button', { name: 'Layout', exact: true }).click()
    await page.getByTestId('layout-create').click()
    await expect(page.getByTestId('layout-item-plot')).toBeVisible()
  }
  type Box = { x: number; y: number; w: number; h: number }
  const boxes = (page: Page): Promise<Box[]> =>
    page.locator('[data-testid^="layout-item-"]').evaluateAll((els) =>
      els.map((e) => {
        const r = (e as HTMLElement).getBoundingClientRect()
        return { x: r.x, y: r.y, w: r.width, h: r.height }
      }),
    )
  const overlap = (a: Box, b: Box) =>
    a.x < b.x + b.w - 1 && a.x + a.w > b.x + 1 && a.y < b.y + b.h - 1 && a.y + a.h > b.y + 1

  test('new plots and tables are placed in free space; a 4-plot page with a table is a few actions', async ({
    page,
  }) => {
    await openLayout(page)
    // one 2x2 action adds four plots, one more the table
    await page.getByTestId('layout-add-grid').click()
    await page.getByRole('button', { name: 'Table', exact: true }).click()
    await expect.poll(async () => (await boxes(page)).length).toBeGreaterThanOrEqual(5)
    const all = await boxes(page)
    for (const [i, a] of all.entries())
      for (const b of all.slice(i + 1)) expect(overlap(a, b), JSON.stringify([a, b])).toBe(false)
  })

  test('Tidy arranges stacked plots into a grid', async ({ page }) => {
    await openLayout(page)
    await page.getByTestId('layout-add-plot').click()
    await page.getByTestId('layout-add-plot').click()
    await page.getByTestId('layout-add-plot').click()
    await page.getByTestId('layout-arrange').click()
    const all = await boxes(page)
    expect(all.length).toBeGreaterThanOrEqual(4)
    for (const [i, a] of all.entries())
      for (const b of all.slice(i + 1)) expect(overlap(a, b)).toBe(false)
  })

  test('PNG export is cropped to the content unless the whole page is chosen', async ({ page }) => {
    await openLayout(page)
    const png = async () => {
      const [dl] = await Promise.all([
        page.waitForEvent('download'),
        (async () => {
          await page.getByTestId('layout-export').click()
          await page.getByTestId('export-png').click()
        })(),
      ])
      const b = readFileSync(await dl.path())
      return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }
    }
    const cropped = await png()
    await page.getByTestId('layout-export').click()
    await page.getByLabel('PNG area').selectOption('page')
    await page.keyboard.press('Escape')
    const whole = await png()
    expect(whole.w).toBeGreaterThan(cropped.w)
    expect(whole.h).toBeGreaterThan(cropped.h)
    // whole page keeps the A4 proportion (landscape 842 x 595)
    expect(whole.w / whole.h).toBeCloseTo(842 / 595, 1)
  })

  test('Copy page as PNG falls back to a download with a plain message', async ({ page }) => {
    await openLayout(page)
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          write: () =>
            Promise.reject(
              new DOMException("Failed to execute 'write' on 'Clipboard'", 'NotAllowedError'),
            ),
          writeText: () => Promise.reject(new DOMException('denied', 'NotAllowedError')),
        },
      })
    })
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      (async () => {
        await page.getByTestId('layout-export').click()
        await page.getByTestId('export-copy').click()
      })(),
    ])
    expect(dl.suggestedFilename()).toMatch(/\.png$/)
    await expect(toast(page)).toContainText('Clipboard not available here; saved')
    await expect(toast(page)).not.toContainText('Failed to execute')
    await expect(page.getByTestId('layout-export-status')).not.toContainText('Failed to execute')
  })

  test('layout templates: save, replace and append', async ({ page }) => {
    await openLayout(page)
    await page.getByTestId('layout-add-plot').click()
    await page.getByLabel('Template name').fill('Fig')
    await page.getByTestId('layout-tpl-save').click()
    await expect(page.getByRole('list', { name: 'Layout templates' })).toContainText('Fig')
    const n0 = (await boxes(page)).length
    await page.getByTestId('layout-tpl-append').click()
    await expect.poll(async () => (await boxes(page)).length).toBeGreaterThan(n0)
    const all = await boxes(page)
    expect(all.length).toBe(n0 + n0)
    await page.getByTestId('layout-tpl-replace').click()
    await expect.poll(async () => (await boxes(page)).length).toBe(n0)
  })
})
