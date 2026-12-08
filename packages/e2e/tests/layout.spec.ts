import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { constants, inflateSync } from 'node:zlib'
import { expect, type Locator, type Page, test } from '@playwright/test'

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
  await page.getByRole('button', { name: 'Layout', exact: true }).click()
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

/** Every stream of a PDF, inflated when compressed. */
function pdfStreams(pdf: Buffer): string[] {
  const s = pdf.toString('latin1')
  const out: string[] = []
  const re = /stream\r?\n/g
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const start = m.index + m[0].length
    const end = s.indexOf('endstream', start)
    if (end < 0) break
    const dict = s.slice(s.lastIndexOf(' obj', m.index), m.index)
    let data = pdf.subarray(start, end)
    if (dict.includes('FlateDecode'))
      try {
        data = inflateSync(data, { finishFlush: constants.Z_SYNC_FLUSH })
      } catch {
        data = Buffer.alloc(0)
      }
    out.push(data.toString('latin1'))
    re.lastIndex = end + 'endstream'.length
  }
  return out
}

/** The text runs (one per Tj/TJ) of each page of a PDF, decoded through the fonts' ToUnicode maps. */
function pdfPageTexts(pdf: Buffer): string[][] {
  const streams = pdfStreams(pdf)
  const utf16 = (h: string) =>
    String.fromCharCode(...(h.match(/.{4}/g) ?? []).map((x) => Number.parseInt(x, 16)))
  const maps = streams
    .filter((t) => t.includes('begincmap'))
    .map((t) => {
      const map = new Map<number, string>()
      for (const b of t.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
        for (const [, src, dst] of (b[1] ?? '').matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g))
          map.set(Number.parseInt(src ?? '', 16), utf16(dst ?? ''))
      for (const b of t.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
        for (const [, lo, hi, dst] of (b[1] ?? '').matchAll(
          /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g,
        )) {
          const d = Number.parseInt(dst ?? '', 16)
          const l = Number.parseInt(lo ?? '', 16)
          for (let c = l; c <= Number.parseInt(hi ?? '', 16); c++)
            map.set(c, String.fromCharCode(d + c - l))
        }
      return map
    })
  const decode = (h: string) => {
    const codes = (h.match(/.{4}/g) ?? []).map((x) => Number.parseInt(x, 16))
    for (const m of maps)
      if (codes.every((c) => m.has(c))) return codes.map((c) => m.get(c)).join('')
    return '?'
  }
  return streams
    .filter((t) => /\bBT\b/.test(t) && !t.includes('begincmap'))
    .map((t) =>
      [...t.matchAll(/<([0-9a-fA-F]*)>\s*Tj|\[([^\]]*)\]\s*TJ/g)].map((m) =>
        (m[1] !== undefined
          ? [m[1]]
          : [...(m[2] ?? '').matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => x[1] ?? '')
        )
          .map(decode)
          .join(''),
      ),
    )
}

/** Drop a file on the window, as a user dropping a project. */
async function dropFile(page: Page, name: string, bytes: Buffer) {
  await page.evaluate(
    ({ name, data }) => {
      const dt = new DataTransfer()
      dt.items.add(new File([new Uint8Array(data)], name))
      for (const type of ['dragenter', 'dragover', 'drop'])
        document.body.dispatchEvent(
          new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }),
        )
    },
    { name, data: [...bytes] },
  )
}

test.describe('layout editor', () => {
  test('create from the gating plot, show the gate, export SVG, PNG and PDF', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    // this test checks the whole-page PNG size (the default crops to the content)
    await page.addInitScript(() => localStorage.setItem('fs.layout.pngArea', '"page"'))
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
    await page.getByLabel('Export resolution').selectOption('150')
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
    await page.getByRole('button', { name: 'Layout', exact: true }).click()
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
    await page.getByRole('button', { name: 'Layout', exact: true }).click()
    await page.getByTestId('layout-create').click()
    await expect(page.getByTestId('layout-item-plot')).toBeVisible()
    await page.waitForTimeout(1500) // autosave debounce
    await page.reload()
    await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
    await page.getByRole('button', { name: 'Layout', exact: true }).click()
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
    // Delete on a focused thumbnail asks first; Cancel keeps the page.
    await thumbs.nth(0).focus()
    await page.keyboard.press('Delete')
    await expect(page.getByTestId('confirm-dialog')).toBeVisible()
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(thumbs).toHaveCount(2)
    await thumbs.nth(0).focus()
    await page.keyboard.press('Delete')
    await page.getByTestId('confirm-ok').click()
    await expect(thumbs).toHaveCount(1)
    await expect(page.getByTestId('layout-page-delete')).toBeDisabled()

    // Each page is labelled with the sample it shows; a repeating page shows the toolbar's sample.
    const labels = page.getByTestId('layout-page-sample')
    await expect(labels).toHaveText(['donor_a'])
    const applyAll = page.getByTestId('layout-apply-all')
    // the title says which samples it covers
    await expect(applyAll).toHaveAttribute(
      'title',
      'Generate this page for every sample of All samples (2)',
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

  /** Set the page zoom with the toolbar: reset to 100%, then 10% steps. */
  async function setZoom(page: Page, z: number) {
    await page.getByRole('button', { name: 'Reset zoom' }).click()
    const steps = Math.round((z - 1) / 0.1)
    const btn = page.getByRole('button', { name: steps > 0 ? 'Zoom in' : 'Zoom out' })
    for (let i = 0; i < Math.abs(steps); i++) await btn.click()
    await expect(page.getByTestId('layout-scroll')).toHaveAttribute('data-zoom', String(z))
  }

  /** Drag the item so its left edge lands `off` screen pixels right of `target`'s left edge. */
  async function dragLeftTo(page: Page, item: Locator, target: Locator, off: number) {
    const a = await item.boundingBox()
    const b = await target.boundingBox()
    if (!a || !b) throw new Error('item missing')
    const x0 = a.x + 20
    const y0 = a.y + 20
    await page.mouse.move(x0, y0)
    await page.mouse.down()
    await page.mouse.move(x0 + (b.x + off - a.x) / 2, y0 + 7, { steps: 4 })
    await page.mouse.move(x0 + (b.x + off - a.x), y0 + 13, { steps: 4 })
    await page.mouse.up()
    return (await item.boundingBox())?.x ?? Number.NaN
  }

  for (const zoom of [0.5, 2]) {
    test(`snapping is the same 6 screen pixels at zoom ${zoom}`, async ({ page }, testInfo) => {
      testInfo.fixme(
        testInfo.project.name === 'webkit',
        'Known issue: in Playwright WebKit a pointer drag on a layout item does not move it',
      )
      await loadDemo(page)
      await openLayout(page)
      await page.getByTestId('layout-add-plot').click()
      const items = page.getByTestId('layout-item-plot')
      await expect(items).toHaveCount(2)
      // Two small plots near the top left, so both stay on screen at any zoom.
      for (const [i, x, y] of [
        [0, 100, 100],
        [1, 200, 220],
      ] as const) {
        await items.nth(i).click()
        for (const [k, v] of [
          ['W', 80],
          ['H', 80],
          ['X', x],
          ['Y', y],
        ] as const) {
          await page.getByLabel(k, { exact: true }).fill(String(v))
          await page.getByLabel(k, { exact: true }).blur()
        }
      }
      await setZoom(page, zoom)
      await page.getByTestId('layout-scroll').evaluate((el) => el.scrollTo(0, 0))
      const [first, second] = [items.nth(0), items.nth(1)]
      // 4 px away: snaps exactly onto the first plot's left edge, with a guide while dragging.
      const left = (await first.boundingBox())?.x ?? 0
      expect(Math.abs((await dragLeftTo(page, second, first, 4)) - left)).toBeLessThan(0.6)
      // 11 px away: stays where it was dropped (to the nearest point).
      const x = await dragLeftTo(page, second, first, 11)
      expect(Math.abs(x - left - 11)).toBeLessThanOrEqual(zoom + 0.6)
    })
  }

  test('a multi-selection resizes as a group, edits together and copies', async ({
    page,
  }, testInfo) => {
    testInfo.fixme(
      testInfo.project.name === 'webkit',
      'Known issue: in Playwright WebKit a pointer drag on a layout item does not move it',
    )
    await loadDemo(page)
    await openLayout(page)
    await page.getByTestId('layout-add-plot').click()
    const items = page.getByTestId('layout-item-plot')
    await expect(items).toHaveCount(2)
    await page.keyboard.press('Control+a')
    await expect(page.getByTestId('layout-groupbox')).toBeVisible()
    await expect(page.getByTestId('layout-multi-inspector')).toBeVisible()
    const before = await items.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width))
    const group0 = await page.getByTestId('layout-groupbox').boundingBox()
    const h = await page.getByTestId('layout-group-handle-e').boundingBox()
    if (!h || !group0) throw new Error('no handle')
    // Alt: no snapping, so the group grows by exactly the drag.
    await page.keyboard.down('Alt')
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2)
    await page.mouse.down()
    await page.mouse.move(h.x + h.width / 2 - group0.width * 0.25, h.y + h.height / 2, {
      steps: 6,
    })
    await page.mouse.up()
    await page.keyboard.up('Alt')
    const after = await items.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width))
    for (const [i, w] of after.entries()) expect(w / (before[i] ?? 1)).toBeCloseTo(0.75, 1)
    // One undo step restores both.
    await page.keyboard.press('Control+z')
    await expect
      .poll(() => items.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width)))
      .toEqual(before)

    // Hiding the X axis title on both plots.
    await expect
      .poll(async () => (await pageSvg(page).innerHTML()).includes('>FSC-A<'), { timeout: 20_000 })
      .toBe(true)
    await page.keyboard.press('Control+a')
    await page.getByTestId('layout-showXLabel').uncheck()
    await expect
      .poll(async () => (await pageSvg(page).innerHTML()).includes('>FSC-A<'), { timeout: 20_000 })
      .toBe(false)
    expect(await pageSvg(page).innerHTML()).toContain('>SSC-A<')
    // Limits typed in data units apply to every selected plot.
    await page.getByTestId('layout-xLim-max').fill('150K')
    await page.getByTestId('layout-xLim-max').press('Enter')
    await expect(page.getByTestId('layout-xLim-max')).toHaveValue('150K')

    // Copy, paste and duplicate from the toolbar.
    await page.getByTestId('layout-copy').click()
    await page.getByTestId('layout-paste').click()
    await expect(items).toHaveCount(4)
    await page.getByTestId('layout-duplicate').click()
    await expect(items).toHaveCount(6)
    await page.keyboard.press('Control+d')
    await expect(items).toHaveCount(8)
  })

  test('gating strategy: one plot per gate on its parent, in hierarchy order', async ({ page }) => {
    await loadDemo(page)
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    const hit = page.getByTestId('gate-hitarea')
    const rect = async (x0: number, y0: number, x1: number, y1: number) => {
      await page.getByTestId('tool-rect').click()
      const box = await hit.boundingBox()
      if (!box) throw new Error('plot not rendered')
      await page.mouse.move(box.x + x0 * box.width, box.y + (1 - y0) * box.height)
      await page.mouse.down()
      await page.mouse.move(box.x + x1 * box.width, box.y + (1 - y1) * box.height, { steps: 6 })
      await page.mouse.up()
      await page.keyboard.press('Enter')
    }
    const axes = async (x: string, y: string) => {
      for (const [key, name] of [
        ['x', x],
        ['y', y],
      ] as const) {
        await page.keyboard.press(key)
        await page
          .getByRole('dialog', { name: 'Choose parameter' })
          .getByRole('combobox')
          .fill(name)
        await page.keyboard.press('Enter')
      }
      await expect(page.getByLabel(new RegExp(`^X axis: ${x}`))).toBeVisible()
    }
    const AXES = [
      ['FSC-A', 'SSC-A'],
      ['CD3', 'CD19'],
      ['CD4', 'CD8'],
      ['CD14', 'Live'],
    ]
    for (const [i, [x, y]] of AXES.entries()) {
      if (i > 0) {
        await page.getByTestId(`tree-Gate ${i}`).dblclick()
        await axes(x as string, y as string)
      }
      await rect(0.2, 0.1, 0.7, 0.6)
      await expect(page.getByTestId(`tree-Gate ${i + 1}`)).toBeVisible()
    }

    await page.getByRole('button', { name: 'Layout', exact: true }).click()
    await page.getByTestId('layout-strategy-side').click()
    await expect(page.getByTestId('strategy-create')).toContainText('4 plots')
    await page.getByTestId('strategy-create').click()
    const plots = page.getByTestId('layout-item-plot')
    await expect(plots).toHaveCount(4)
    // Left to right, top to bottom: "Parent → Gate" on the gate's axes.
    const boxes = await plots.evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect()
        return [Math.round(r.y), Math.round(r.x)]
      }),
    )
    const sorted = [...boxes].sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0) || (a[1] ?? 0) - (b[1] ?? 0))
    expect(boxes).toEqual(sorted)
    await expect
      .poll(async () => (await pageSvg(page).innerHTML()).includes('Gate 3 → Gate 4'), {
        timeout: 30_000,
      })
      .toBe(true)
    const groups = await pageSvg(page).evaluate((svg) =>
      [...svg.querySelectorAll(':scope > g')]
        .map((g) => g.textContent ?? '')
        .filter((t) => t.includes('→')),
    )
    const parents = ['All events', 'Gate 1', 'Gate 2', 'Gate 3']
    expect(groups).toHaveLength(4)
    for (const [i, t] of groups.entries()) {
      expect(t).toContain(`${parents[i]} → Gate ${i + 1}`)
      expect(t).toContain(AXES[i]?.[0] as string)
      expect(t).toContain(AXES[i]?.[1] as string)
    }
    expect(await pageSvg(page).innerHTML()).toContain('gating strategy')
  })
})

test.describe('layout editor: focus, validation and exports', () => {
  test('a clicked plot takes keyboard focus: Delete removes the plot, not the page; paste after a field edit pastes items', async ({
    page,
  }) => {
    await loadDemo(page)
    await openLayout(page)
    const plots = page.getByTestId('layout-item-plot')
    const thumbs = page.getByTestId('layout-page-thumb')
    await page.getByTestId('layout-page-new').click()
    await expect(thumbs).toHaveCount(2)
    // The thumbnail of page 1 has focus, then the plot is clicked.
    await thumbs.nth(0).click()
    await expect(thumbs.nth(0)).toBeFocused()
    await plots.first().click()
    await expect(page.getByTestId('layout-scroll')).toBeFocused()
    await page.keyboard.press('Delete')
    await expect(plots).toHaveCount(0)
    await expect(thumbs).toHaveCount(2)
    await page.keyboard.press('Control+z')
    await expect(plots).toHaveCount(1)

    // Typing a limit, then clicking the plot: the field commits and Ctrl+C/V copy the plot.
    await plots.first().click()
    const xmin = page.getByTestId('layout-xLim-min')
    await xmin.fill('1000')
    await expect(xmin).toBeFocused()
    await plots.first().click()
    await expect(xmin).toHaveValue('1K')
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Control+v')
    await expect(plots).toHaveCount(2)
    await expect(xmin).toHaveValue('1K')
  })

  test('an item reached with Tab is selected: arrows nudge 1 pt, Ctrl+D and Delete act on it, focus moves on', async ({
    page,
  }) => {
    await loadDemo(page)
    await openLayout(page)
    const items = page.locator('.fs-lay-overlay > .fs-lay-item')
    const n = await items.count()
    await page.getByTestId('layout-scroll').focus()
    await page.keyboard.press('Tab')
    // the first item (the page title) is focused and selected, as a click would select it
    await expect(items.first()).toBeFocused()
    await expect(items.first()).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Tab')
    await expect(items.nth(1)).toBeFocused()
    await expect(items.nth(1)).toHaveAttribute('aria-pressed', 'true')
    await expect(items.first()).toHaveAttribute('aria-pressed', 'false')
    // one arrow press moves the item 1 pt (the Inspector's X is in points), at any zoom
    const x = page
      .locator('label.fs-lay-num')
      .filter({ has: page.locator('span', { hasText: /^X$/ }) })
      .first()
      .locator('input')
    const x0 = Number(await x.inputValue())
    await page.keyboard.press('ArrowRight')
    await expect.poll(async () => Number(await x.inputValue()) - x0).toBeCloseTo(1, 2)
    await page.keyboard.press('Shift+ArrowLeft')
    await expect.poll(async () => Number(await x.inputValue()) - x0).toBeCloseTo(-9, 2)
    await page.keyboard.press('Control+d')
    await expect(items).toHaveCount(n + 1)
    // the copy is selected; Delete removes it and focus goes to an item left, selected
    await page.keyboard.press('Delete')
    await expect(items).toHaveCount(n)
    await expect(page.locator('.fs-lay-overlay > .fs-lay-item:focus')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(page.getByTestId('layout-announce')).toContainText(/^Deleted \w+ item/)
    for (let k = n; k > 0; k--) {
      await page.keyboard.press('Delete')
      await expect(items).toHaveCount(k - 1)
    }
    await expect(page.getByTestId('layout-scroll')).toBeFocused()
    await expect(page.getByTestId('layout-announce')).toContainText('no items left')
    await page.keyboard.press('Control+z')
    await expect(items).toHaveCount(1)
  })

  test('deleting a gate a layout table uses says so; undo brings the rows back', async ({
    page,
  }) => {
    await loadDemo(page)
    await drawGate(page)
    await page.getByRole('button', { name: 'Layout', exact: true }).click()
    await page.getByTestId('layout-create').click()
    await page.getByRole('button', { name: 'Table', exact: true }).click()
    await page.getByTestId('layout-table-all').click()
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await page.getByTestId('tree-Gate 1').click()
    await page.keyboard.press('Delete')
    // a leaf gate in use asks, naming what uses it
    const dlg = page.getByTestId('confirm-dialog')
    await expect(dlg).toContainText(
      /Gate 1 is used by \d+ layout items?; they will show it as missing\./,
    )
    await page.getByTestId('confirm-ok').click()
    await expect(page.getByTestId('tree-Gate 1')).toHaveCount(0)
    await page.keyboard.press('Control+z')
    await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
  })

  test('impossible axis limits and style values are refused with a message', async ({ page }) => {
    await loadDemo(page)
    await openLayout(page)
    await page.getByTestId('layout-item-plot').first().click()
    const xmax = page.getByTestId('layout-xLim-max')
    const xmin = page.getByTestId('layout-xLim-min')
    for (const bad of ['-5', '0', '1e9', 'abc']) {
      await xmax.fill(bad)
      await xmax.press('Enter')
      await expect(xmax).toHaveAttribute('aria-invalid', 'true')
      await expect(page.getByTestId('layout-limit-error')).toBeVisible()
      await xmax.press('Escape')
      await expect(xmax).toHaveValue('')
    }
    await expect(page.getByTestId('layout-limit-error')).toHaveCount(0)
    // Min above max: the max is refused, the stored limits stay as they were.
    await xmin.fill('200K')
    await xmin.press('Enter')
    await expect(xmin).toHaveValue('200K')
    await xmax.fill('150K')
    await xmax.press('Enter')
    await expect(page.getByTestId('layout-limit-error')).toContainText('above the minimum')
    await xmax.press('Escape')
    await expect(xmax).toHaveValue('')

    // Gate label size: whole points from 0 to 48.
    await page.getByTestId('layout-page').click({ position: { x: 3, y: 3 } })
    const gl = page.getByRole('spinbutton', { name: 'Gate label' })
    await gl.fill('200')
    await expect(gl).toHaveAttribute('aria-invalid', 'true')
    await expect(page.getByRole('alert').filter({ hasText: '0 to 48' })).toBeVisible()
    await gl.blur()
    await expect(gl).toHaveValue('48')
    await gl.fill('1.5')
    await expect(gl).toHaveAttribute('aria-invalid', 'true')
    await gl.blur()
    await expect(gl).toHaveValue('2')
  })

  test('strategy offers one page per sample on first use; all-samples PDF is ordered by sample', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await loadDemo(page, ['donor_a.fcs', 'donor_b.fcs'])
    await drawGate(page)
    await page.getByRole('button', { name: 'Layout', exact: true }).click()
    await page.getByTestId('layout-strategy-side').click()
    const every = page.getByRole('checkbox', { name: /One page per sample \(2\)/ })
    await expect(every).toBeVisible()
    await every.check()
    await page.getByTestId('strategy-create').click()
    const thumbs = page.getByTestId('layout-page-thumb')
    const labels = page.getByTestId('layout-page-sample')
    await expect(thumbs).toHaveCount(2)
    await expect(labels).toHaveText(['donor_a', 'donor_b'])

    // A page repeating for every sample, last: [donor_a page, donor_b page, repeating page].
    await thumbs.nth(1).click()
    await page.getByTestId('layout-page-new').click()
    await expect(thumbs).toHaveCount(3)
    await page.getByRole('button', { name: 'Text', exact: true }).click()
    await page.getByLabel('Text', { exact: true }).fill('{sample} extra page')
    await thumbs.nth(2).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Repeat for every sample' }).click()

    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      (async () => {
        await page.getByTestId('layout-export').click()
        await page.getByTestId('export-pdf-all').click()
      })(),
    ])
    const texts = pdfPageTexts(readFileSync(await dl.path()))
    const who = texts
      .filter((t) => t.some((x) => /donor_/.test(x)))
      .map((t) => {
        const line = t.find((x) => /donor_[ab]/.test(x)) ?? ''
        return `${/donor_([ab])/.exec(line)?.[1]}${line.includes('extra') ? '+' : ''}`
      })
    expect(who).toEqual(['a', 'a+', 'b', 'b+'])
  })

  test('PDF tick labels are one text run ("10²", no space)', async ({ page }) => {
    test.setTimeout(120_000)
    await loadDemo(page)
    await openLayout(page)
    await page.getByTestId('layout-item-plot').first().click()
    await page.getByLabel('X axis scale').selectOption('log')
    await expect
      .poll(async () => (await pageSvg(page).innerHTML()).includes('<tspan'), { timeout: 20_000 })
      .toBe(true)
    const pdf = await download(page, 'export-pdf')
    const runs = pdfPageTexts(pdf.bytes).flat()
    expect(runs.some((r) => /^10[²³⁴⁵⁶⁷⁸⁹]$/.test(r))).toBe(true)
    expect(runs).not.toContain(' ')
  })

  test('the PDF author is saved with the project', async ({ page, browser }) => {
    test.setTimeout(120_000)
    const noPickers = () => {
      const w = window as unknown as Record<string, unknown>
      delete w.showSaveFilePicker
      delete w.showOpenFilePicker
    }
    await page.addInitScript(noPickers)
    await loadDemo(page)
    await openLayout(page)
    await page.getByTestId('layout-page').click({ position: { x: 3, y: 3 } })
    await page.getByLabel('PDF author').fill('B3 Flow')
    const save = page.waitForEvent('download')
    await page.keyboard.press('ControlOrMeta+s')
    const bytes = readFileSync(await (await save).path())

    // A fresh browser profile: no local preference to fall back on.
    const ctx = await browser.newContext()
    const fresh = await ctx.newPage()
    await fresh.addInitScript(noPickers)
    await fresh.goto('/')
    await expect(fresh.getByTestId('engine-status')).toContainText(/engine v\d/, {
      timeout: 30_000,
    })
    await dropFile(fresh, 'Fig.flowstate', bytes)
    await expect(fresh.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
    await fresh.getByRole('button', { name: 'Layout', exact: true }).click()
    await expect(fresh.getByLabel('PDF author')).toHaveValue('B3 Flow', { timeout: 20_000 })
    await ctx.close()
  })

  test('a table lists every population; All and None set its rows', async ({ page }) => {
    await loadDemo(page)
    await page.getByRole('button', { name: 'Layout', exact: true }).click()
    await page.getByTestId('layout-create').click()
    await page.getByRole('button', { name: 'Table', exact: true }).click()
    const events = page.getByLabel('All events')
    await expect(events).toBeChecked()
    await page.getByRole('button', { name: 'None', exact: true }).click()
    await expect(events).not.toBeChecked()
    await page.getByTestId('layout-table-all').click()
    await expect(events).toBeChecked()
  })
})
