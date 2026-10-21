import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

async function loadDemo(page: Page, files: string[] = ['demo_pbmc.fcs']) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  const buffer = readFileSync(DEMO)
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles(files.map((name) => ({ name, mimeType: 'application/octet-stream', buffer })))
  await expect(page.getByText(files[0]?.replace('.fcs', '') ?? '').first()).toBeVisible({
    timeout: 30_000,
  })
}

async function drawGate(page: Page) {
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await page.getByTestId('tool-rect').click()
  const box = await page.getByTestId('gate-hitarea').boundingBox()
  if (!box) throw new Error('plot not rendered')
  const at = (fx: number, fy: number) => ({
    x: box.x + fx * box.width,
    y: box.y + (1 - fy) * box.height,
  })
  const a = at(0.27, 0.1)
  const b = at(0.52, 0.26)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
}

async function openLayout(page: Page) {
  await page.getByRole('button', { name: 'Layout editor', exact: true }).click()
  await page.getByTestId('layout-create').click()
  await expect(page.getByTestId('layout-item-plot')).toBeVisible()
}

const pageSvg = (page: Page) => page.getByTestId('layout-page').locator('svg').first()

async function download(page: Page, id: string) {
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    (async () => {
      await page.getByTestId('layout-export').click()
      await page.getByTestId(id).click()
    })(),
  ])
  const path = await dl.path()
  return { name: dl.suggestedFilename(), bytes: readFileSync(path) }
}

test.describe('layout editor', () => {
  test('create from the gating plot, show the gate, export SVG, PNG and PDF', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await loadDemo(page)
    await drawGate(page)
    await openLayout(page)

    // The page renders axis labels and the title token expands to the sample name.
    await expect
      .poll(async () => (await pageSvg(page).innerHTML()).includes('FSC-A'), { timeout: 20_000 })
      .toBe(true)
    const html = await pageSvg(page).innerHTML()
    expect(html).toContain('SSC-A')
    expect(html).toContain('demo_pbmc')
    expect(html).toContain('Gate 1') // the gate drawn in Gating shows on the figure

    const svg = await download(page, 'export-svg')
    expect(svg.name).toMatch(/\.svg$/)
    const text = svg.bytes.toString('utf8')
    expect(text.startsWith('<svg')).toBe(true)
    expect(text).toContain('FSC-A')
    expect(text).toContain('SSC-A')
    expect(text).toContain('Gate 1')
    // Image data is base64, which can contain any letters; only the vector markup is checked.
    expect(text.replace(/xlink:href="data:[^"]*"/g, '')).not.toContain('NaN')

    // PNG at the chosen resolution, recorded in the file (pHYs, pixels per metre).
    await page.getByTestId('layout-export').click()
    await page.getByLabel('PNG resolution').selectOption('150')
    await page.getByTestId('layout-export').click()
    const png = await download(page, 'export-png')
    expect(png.bytes.subarray(1, 4).toString('ascii')).toBe('PNG')
    expect(png.bytes.length).toBeGreaterThan(5_000)
    const phys = png.bytes.indexOf('pHYs')
    expect(phys).toBeGreaterThan(0)
    expect(Math.round(png.bytes.readUInt32BE(phys + 4) * 0.0254)).toBe(150)
    expect(png.bytes.readUInt32BE(16)).toBe(Math.round((842 * 150) / 72))

    // PDF carries title (layout name) and author.
    await page.getByTestId('layout-page').click({ position: { x: 3, y: 3 } })
    await page.getByLabel('PDF author').fill('A. Researcher')
    const pdf = await download(page, 'export-pdf')
    expect(pdf.bytes.subarray(0, 5).toString('ascii')).toBe('%PDF-')
    expect(pdf.bytes.length).toBeGreaterThan(3_000)
    const meta = pdf.bytes.toString('latin1')
    expect(meta).toMatch(/\/Title \(Layout 1\)/)
    expect(meta).toMatch(/\/Author \(A\. Researcher\)/)
    expect(errors).toEqual([])
  })

  test('drag a population on to the page, move and resize items, undo is one step', async ({
    page,
  }, testInfo) => {
    testInfo.fixme(
      testInfo.project.name === 'webkit',
      'Known issue: in Playwright WebKit a pointer drag on a layout item does not move it (see docs/engineering/known-issues.md)',
    )
    await loadDemo(page)
    await drawGate(page)
    await openLayout(page)
    await expect(page.getByTestId('layout-item-plot')).toHaveCount(1)

    await page
      .getByRole('list', { name: 'Populations' })
      .getByText('Gate 1', { exact: true })
      .dragTo(page.getByTestId('layout-page'), {
        targetPosition: { x: 360, y: 120 },
      })
    await expect(page.getByTestId('layout-item-plot')).toHaveCount(2)
    // WebKit can keep an HTML5 drag session open briefly after a synthetic drop; let it end before pointer drags.
    await page.mouse.move(2, 2)
    await page.waitForTimeout(400)

    // Select the new plot and drag it: one gesture, one undo step.
    const item = page.getByTestId('layout-item-plot').nth(1)
    const box = await item.boundingBox()
    if (!box) throw new Error('item missing')
    const x0 = box.x + box.width / 2
    const y0 = box.y + box.height / 2
    await page.mouse.move(x0, y0)
    await page.mouse.down()
    await page.mouse.move(x0 - 90, y0 + 40, { steps: 8 })
    await page.mouse.up()
    const moved = await item.boundingBox()
    expect(moved?.x ?? Number.NaN).toBeGreaterThan(box.x - 90 - 14)
    expect(moved?.x ?? Number.NaN).toBeLessThan(box.x - 90 + 14)
    await page.keyboard.press('Control+z')
    const back = await item.boundingBox()
    expect(back && Math.abs(back.x - box.x) < 2).toBe(true)

    // Delete removes the selected item; undo restores it.
    await page.keyboard.press('Delete')
    await expect(page.getByTestId('layout-item-plot')).toHaveCount(1)
    await page.keyboard.press('Control+z')
    await expect(page.getByTestId('layout-item-plot')).toHaveCount(2)
  })

  test('iterates samples and exports one PDF page per sample', async ({ page }) => {
    await loadDemo(page, ['donor_a.fcs', 'donor_b.fcs'])
    await page.getByRole('button', { name: 'Layout editor', exact: true }).click()
    await page.getByTestId('layout-create').click()
    await expect(page.getByTestId('layout-item-plot')).toBeVisible()
    await expect
      .poll(async () => (await pageSvg(page).innerHTML()).includes('donor_a'), { timeout: 20_000 })
      .toBe(true)

    await page.getByRole('button', { name: 'Next sample' }).click()
    await expect
      .poll(async () => (await pageSvg(page).innerHTML()).includes('donor_b'), { timeout: 20_000 })
      .toBe(true)

    const pdf = await download(page, 'export-pdf-all')
    expect(pdf.bytes.subarray(0, 5).toString('ascii')).toBe('%PDF-')
    const pages = pdf.bytes.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []
    expect(pages.length).toBe(2)

    const zip = await download(page, 'export-png-all')
    expect(zip.name).toMatch(/\.zip$/)
    expect(zip.bytes.subarray(0, 2).toString('ascii')).toBe('PK')
  })

  test('layouts survive a reload', async ({ page }) => {
    await loadDemo(page)
    await page.getByRole('button', { name: 'Layout editor', exact: true }).click()
    await page.getByTestId('layout-create').click()
    await expect(page.getByTestId('layout-item-plot')).toBeVisible()
    await page.waitForTimeout(1500) // autosave debounce
    await page.reload()
    await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
    await page.getByRole('button', { name: 'Layout editor', exact: true }).click()
    await expect(page.getByTestId('layout-item-plot')).toBeVisible({ timeout: 20_000 })
    await expect
      .poll(async () => (await pageSvg(page).innerHTML()).includes('FSC-A'), { timeout: 30_000 })
      .toBe(true)
  })
  test('zoom shortcuts, ctrl+click and marquee selection', async ({ page }) => {
    await loadDemo(page)
    await openLayout(page)
    const scroll = page.getByTestId('layout-scroll')
    const z0 = Number(await scroll.getAttribute('data-zoom'))
    await page.keyboard.press('Control+=')
    await expect
      .poll(async () => Number(await scroll.getAttribute('data-zoom')))
      .toBeGreaterThan(z0)
    await page.keyboard.press('Control+-')
    await page.keyboard.press('Control+-')
    await expect.poll(async () => Number(await scroll.getAttribute('data-zoom'))).toBeLessThan(z0)

    // Add a second item, then ctrl+click both.
    await page.getByTestId('layout-add-plot').click()
    const items = page.getByTestId('layout-item-plot')
    await expect(items).toHaveCount(2)
    await page.getByTestId('layout-page').click({ position: { x: 2, y: 2 } })
    await items.nth(0).click({ modifiers: ['Control'] })
    await items.nth(1).click({ modifiers: ['Control'] })
    await expect(page.locator('.fs-lay-item.is-selected')).toHaveCount(2)
    await items.nth(1).click({ modifiers: ['Control'] })
    await expect(page.locator('.fs-lay-item.is-selected')).toHaveCount(1)

    // Marquee from the page's top-left to the corner of the visible area touches every item.
    const box = await page.getByTestId('layout-page').boundingBox()
    const view = await scroll.boundingBox()
    if (!box || !view) throw new Error('no page')
    const ex = Math.min(box.x + box.width, view.x + view.width) - 6
    const ey = Math.min(box.y + box.height, view.y + view.height) - 6
    await page.mouse.move(box.x + 3, box.y + 3)
    await page.mouse.down()
    await page.mouse.move(ex, ey, { steps: 8 })
    await page.mouse.up()
    await expect(page.locator('.fs-lay-item.is-selected')).toHaveCount(
      await page.locator('.fs-lay-item').count(),
    )
  })

  test('pages panel: add, duplicate, reorder, delete pages and apply a page to all samples', async ({
    page,
  }) => {
    await loadDemo(page, ['donor_a.fcs', 'donor_b.fcs'])
    await openLayout(page)
    const thumbs = page.getByTestId('layout-page-thumb')
    await expect(thumbs).toHaveCount(1)
    await expect(page.getByText(/^Next:/)).toHaveCount(0)

    // A new page is empty and becomes the current page.
    await page.getByTestId('layout-page-new').click()
    await expect(thumbs).toHaveCount(2)
    await expect(thumbs.nth(1)).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('layout-item-plot')).toHaveCount(0)

    // Back to page 1, duplicate it: the copy lands after it with the same items.
    await thumbs.nth(0).click()
    await expect(page.getByTestId('layout-item-plot')).toHaveCount(1)
    await page.getByTestId('layout-page-duplicate').click()
    await expect(thumbs).toHaveCount(3)
    await expect(thumbs.nth(1)).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('layout-item-plot')).toHaveCount(1)
    const copyId = await thumbs.nth(1).getAttribute('data-page')

    // Drag the empty page (last) to the top.
    const emptyId = await thumbs.nth(2).getAttribute('data-page')
    await thumbs.nth(2).dragTo(thumbs.nth(0), { targetPosition: { x: 20, y: 4 } })
    await expect(thumbs.nth(0)).toHaveAttribute('data-page', emptyId ?? '')
    // Alt+Down moves the focused page one step; undo puts it back.
    await thumbs.nth(0).focus()
    await page.keyboard.press('Alt+ArrowDown')
    await expect(thumbs.nth(1)).toHaveAttribute('data-page', emptyId ?? '')
    await page.keyboard.press('Control+z')
    await expect(thumbs.nth(0)).toHaveAttribute('data-page', emptyId ?? '')

    // Right-click the copy and delete it; the last page can never be deleted.
    await page.locator(`[data-page="${copyId}"]`).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Delete page' }).click()
    await expect(thumbs).toHaveCount(2)
    await thumbs.nth(0).focus()
    await page.keyboard.press('Delete')
    await expect(thumbs).toHaveCount(1)
    await expect(page.getByTestId('layout-page-delete')).toBeDisabled()

    // Each page is labelled with the sample it shows; a repeating page shows the toolbar's sample.
    const labels = page.getByTestId('layout-page-sample')
    await expect(labels).toHaveText(['donor_a'])
    const applyAll = page.getByTestId('layout-apply-all')
    await expect(applyAll).toHaveAttribute(
      'title',
      'Generate this page for every sample in the group',
    )

    // Apply to all samples: one page per sample, in one undo step.
    await applyAll.click()
    await expect(thumbs).toHaveCount(2)
    await expect(labels).toHaveText(['donor_a', 'donor_b'])
    await expect(applyAll).toBeDisabled()
    await page.keyboard.press('Control+z')
    await expect(thumbs).toHaveCount(1)
    await expect(applyAll).toBeEnabled()
    await applyAll.click()
    await expect(thumbs).toHaveCount(2)

    // The new page draws its own sample, and the toolbar names it.
    await thumbs.nth(1).click()
    await expect(page.getByTestId('layout-item-plot')).toHaveCount(1)
    await expect
      .poll(async () => (await pageSvg(page).innerHTML()).includes('donor_b'), { timeout: 20_000 })
      .toBe(true)
    const sampleSelect = page.getByTestId('layout-sample')
    await expect(sampleSelect.locator('option:checked')).toHaveText('donor_b')
    // Picking a sample that has its own page opens that page.
    await sampleSelect.selectOption({ label: 'donor_a' })
    await expect(thumbs.nth(0)).toHaveAttribute('aria-current', 'page')

    // A new page goes right after the current one and shows the same sample.
    await page.getByTestId('layout-page-new').click()
    await expect(thumbs).toHaveCount(3)
    await expect(thumbs.nth(1)).toHaveAttribute('aria-current', 'page')
    await expect(labels).toHaveText(['donor_a', 'donor_a', 'donor_b'])
    // Pinned pages are exported once each.
    let pdf = await download(page, 'export-pdf-all')
    const count = (b: Buffer) => (b.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length
    expect(count(pdf.bytes)).toBe(3)
    // A repeating page is exported for every sample.
    await thumbs.nth(1).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Repeat for every sample' }).click()
    pdf = await download(page, 'export-pdf-all')
    expect(count(pdf.bytes)).toBe(4)

    // On a pinned page, picking a sample without a page makes one (never re-pins this page).
    await thumbs.nth(2).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Delete page' }).click()
    await expect(thumbs).toHaveCount(2)
    await thumbs.nth(0).click()
    await sampleSelect.selectOption({ label: 'donor_b' })
    await expect(thumbs).toHaveCount(3)
    // It goes after the pages of the samples before it in the group.
    await expect(thumbs.nth(1)).toHaveAttribute('aria-current', 'page')
    await expect(labels.nth(1)).toHaveText('donor_b')
    await expect(labels.nth(0)).toHaveText('donor_a')
  })

  test('copy and paste items across pages, text grows to fit, add tiles a full page', async ({
    page,
  }) => {
    await loadDemo(page)
    await openLayout(page)
    const plots = page.getByTestId('layout-item-plot')
    await expect(plots).toHaveCount(1)
    // Ctrl+C / Ctrl+V: on the same page the copy steps aside; on another page it keeps its place.
    await plots.first().click()
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Control+v')
    await expect(plots).toHaveCount(2)
    await page.getByTestId('layout-page-new').click()
    await expect(plots).toHaveCount(0)
    await page.keyboard.press('Control+v')
    await expect(plots).toHaveCount(1)
    // Typing in a field keeps the browser's own copy and paste.
    await page.getByLabel('Title').first().fill('abc')
    await page.getByLabel('Title').first().press('Control+a')
    await page.getByLabel('Title').first().press('Control+c')
    await expect(plots).toHaveCount(1)

    // A long text item grows to fit its wrapped lines.
    await page.getByRole('button', { name: 'Text', exact: true }).click()
    const text = page.getByTestId('layout-item-text')
    const h0 = (await text.boundingBox())?.height ?? 0
    await page
      .getByLabel('Text', { exact: true })
      .fill('A long figure title that certainly needs more than one line in this box')
    await expect.poll(async () => (await text.boundingBox())?.height ?? 0).toBeGreaterThan(h0 * 1.8)

    // Point size never goes below 0.2.
    await plots.first().click()
    const size = page.getByLabel('Point size')
    if (await size.count()) {
      await size.fill('-1')
      await size.blur()
      await expect(size).toHaveValue('0.2')
    }

    // Adding plots to a full page re-tiles them into a grid: no two overlap.
    for (let i = 0; i < 14; i++) await page.getByTestId('layout-add-plot').click()
    await expect(plots).toHaveCount(15)
    const boxes = await plots.evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect()
        return { x: r.x, y: r.y, w: r.width, h: r.height }
      }),
    )
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1))
        expect(
          a.x < b.x + b.w - 1 && a.x + a.w > b.x + 1 && a.y < b.y + b.h - 1 && a.y + a.h > b.y + 1,
        ).toBe(false)
  })
})
