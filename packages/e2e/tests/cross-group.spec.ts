import { readFileSync } from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { type Browser, expect, type Page, test } from '@playwright/test'

/**
 * Unstim vs Stim: two groups with the same gate tree (different gate ids), compared in one table,
 * one overlay and one PDF. Stim has no CD8/Act.
 */

const demo = readFileSync(path.resolve(import.meta.dirname, '../../../demo/demo_pbmc.fcs'))
const SAMPLES = ['Unstim_D1', 'Unstim_D2', 'Stim_D1', 'Stim_D2']

/** Entries of a zip (local headers; stored or deflated). */
function unzip(buf: Buffer): Record<string, Buffer> {
  const out: Record<string, Buffer> = {}
  let o = 0
  while (buf.readUInt32LE(o) === 0x04034b50) {
    const method = buf.readUInt16LE(o + 8)
    const size = buf.readUInt32LE(o + 18)
    const nameLen = buf.readUInt16LE(o + 26)
    const extra = buf.readUInt16LE(o + 28)
    const name = buf.toString('utf8', o + 30, o + 30 + nameLen)
    const data = buf.subarray(o + 30 + nameLen + extra, o + 30 + nameLen + extra + size)
    out[name] = method === 8 ? zlib.inflateRawSync(data) : Buffer.from(data)
    o += 30 + nameLen + extra + size
  }
  return out
}

/** A zip with stored entries. */
function zip(files: Record<string, Buffer>): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const [name, data] of Object.entries(files)) {
    const n = Buffer.from(name, 'utf8')
    const crc = zlib.crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(33, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(n.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(33, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(n.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, n, data)
    centrals.push(central, n)
    offset += 30 + n.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}

const lin = { type: 'linear' }
const rect = (
  id: string,
  name: string,
  parent: string | null,
  x: [number, number],
  y: [number, number],
) => ({
  id,
  name,
  parent,
  dims: [
    { param: 'FSC-A', transform: lin },
    { param: 'SSC-A', transform: lin },
  ],
  shape: { kind: 'rect', x, y },
})
/** Cells > CD4 > Act, Cells > CD8 > Act (the second Act only when `cd8Act`). */
function tree(p: string, cd8Act: boolean) {
  const gates = [
    rect(`${p}-cells`, 'Cells', null, [-1e7, 1e7], [-1e7, 1e7]),
    rect(`${p}-cd4`, 'CD4', `${p}-cells`, [-1e7, 80000], [-1e7, 1e7]),
    rect(`${p}-act4`, 'Act', `${p}-cd4`, [-1e7, 1e7], [-1e7, 30000]),
    rect(`${p}-cd8`, 'CD8', `${p}-cells`, [80000, 1e7], [-1e7, 1e7]),
    ...(cd8Act ? [rect(`${p}-act8`, 'Act', `${p}-cd8`, [-1e7, 1e7], [-1e7, 30000])] : []),
  ]
  return {
    gates: Object.fromEntries(gates.map((g) => [g.id, g])),
    gateOrder: gates.map((g) => g.id),
  }
}

let bundle: Buffer | null = null

/** Import the demo file four times, save, and give the project its two gated groups. */
async function makeBundle(browser: Browser): Promise<Buffer> {
  if (bundle) return bundle
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>
    delete w.showSaveFilePicker
    delete w.showOpenFilePicker
  })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(
    SAMPLES.map((n) => ({
      name: `${n}.fcs`,
      mimeType: 'application/octet-stream',
      buffer: demo,
    })),
  )
  await expect(page.getByRole('row', { name: /^Select Stim_D2/ })).toBeVisible({ timeout: 60_000 })
  const dl = page.waitForEvent('download')
  await page.keyboard.press('ControlOrMeta+s')
  const files = unzip(readFileSync(await (await dl).path()))
  await ctx.close()
  const doc = JSON.parse(files['project.json']?.toString('utf8') ?? '{}')
  doc.name = 'Cross'
  doc.groups.U = { id: 'U', name: 'Unstim', views: {}, tailored: {}, ...tree('u', true) }
  doc.groups.S = { id: 'S', name: 'Stim', views: {}, tailored: {}, ...tree('s', false) }
  doc.groupOrder.push('U', 'S')
  for (const s of Object.values(doc.samples) as { name: string; groupId: string }[])
    s.groupId = s.name.startsWith('Stim') ? 'S' : 'U'
  files['project.json'] = Buffer.from(JSON.stringify(doc), 'utf8')
  bundle = zip(files)
  return bundle
}

async function openBundle(page: Page, bytes: Buffer) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.evaluate(
    ({ data }) => {
      const dt = new DataTransfer()
      dt.items.add(new File([new Uint8Array(data)], 'Cross.flowstate'))
      for (const type of ['dragenter', 'dragover', 'drop'])
        document.body.dispatchEvent(
          new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }),
        )
    },
    { data: [...bytes] },
  )
  await expect(page.getByRole('row', { name: /^Select Stim_D2/ })).toBeVisible({ timeout: 30_000 })
}

const num = (s: string) => Number(s.replace(/[,%]/g, ''))

test.describe('cross-group comparison', () => {
  test.setTimeout(180_000)

  test('one table: Unstim and Stim rows, same columns; group switch keeps them; new stats; Prism', async ({
    page,
    browser,
  }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await openBundle(page, await makeBundle(browser))
    await page.keyboard.press('4')
    await page.getByRole('button', { name: /Create counts/ }).click()
    const table = page.getByRole('table', { name: /Counts and % parent/ })
    await expect(table.getByRole('row')).toHaveCount(3, { timeout: 30_000 })
    const inspector = page.getByLabel('Inspector')
    await inspector.getByRole('checkbox', { name: 'Stim', exact: true }).check()
    await expect(table.getByRole('row')).toHaveCount(5)
    const headers = await table.getByRole('columnheader').allTextContents()
    expect(headers.slice(0, 2)).toEqual(['Sample', 'Group'])
    // same-name gates are told apart in headers
    expect(headers).toContain('CD4/Act · Count')
    expect(headers).toContain('CD8/Act · Count')
    const col = (h: string) => headers.indexOf(h)
    const stim = table.getByRole('row').filter({ hasText: /^Stim_D1/ })
    const unstim = table.getByRole('row').filter({ hasText: /^Unstim_D1/ })
    await expect(stim.getByRole('cell').nth(col('CD4/Act · Count'))).toHaveText(/^\d[\d,]*$/, {
      timeout: 30_000,
    })
    // identical data: identical values, resolved through Stim's own gates
    for (const h of ['Cells · Count', 'CD4 · Count', 'CD4/Act · Count', 'CD8 · % of parent'])
      expect(await stim.getByRole('cell').nth(col(h)).textContent()).toBe(
        await unstim.getByRole('cell').nth(col(h)).textContent(),
      )
    // Stim has no CD8/Act: a dash that says why
    const absent = stim.getByRole('cell').nth(col('CD8/Act · Count'))
    await expect(absent).toHaveText('—')
    await expect(absent).toHaveAttribute('title', 'No population /Cells/CD8/Act in group Stim')

    // the home group switches to Stim: every column stays
    const tableItem = page.getByRole('listbox', { name: 'Tables' }).getByRole('option').first()
    const before = (await tableItem.textContent())?.match(/(\d+) columns/)?.[1]
    await page.locator('#tbl-group').selectOption({ label: 'Stim' })
    await expect(tableItem).toContainText(`${before} columns`)
    await page.locator('#tbl-group').selectOption({ label: 'Unstim' })
    await expect(tableItem).toContainText(`${before} columns`)

    // % of grandparent (Act / Cells via CD4) and a ratio CD4 : CD8, checked against the counts
    await page.getByLabel('Population', { exact: true }).selectOption({ label: 'CD4/Act' })
    await page.getByLabel('Statistic', { exact: true }).selectOption('percent_grandparent')
    await page.getByRole('button', { name: 'Add column' }).click()
    await page.getByLabel('Statistic', { exact: true }).selectOption('formula')
    await page.getByLabel('Formula').fill('A/B')
    await page.getByLabel('Column A').selectOption({ label: 'A = CD4 · Count' })
    await page.getByLabel('Column B').selectOption({ label: 'B = CD8 · Count' })
    await page.getByRole('button', { name: 'Add column' }).click()
    const h2 = await table.getByRole('columnheader').allTextContents()
    const at = (h: string) => h2.findIndex((x) => x.startsWith(h))
    const cells = unstim.getByRole('cell')
    await expect(cells.nth(at('CD4/Act · % of grandparent'))).toHaveText(/\d|—/, {
      timeout: 30_000,
    })
    const act = num((await cells.nth(at('CD4/Act · Count')).textContent()) ?? '')
    const all = num((await cells.nth(at('Cells · Count')).textContent()) ?? '')
    const cd4 = num((await cells.nth(at('CD4 · Count')).textContent()) ?? '')
    const cd8 = num((await cells.nth(at('CD8 · Count')).textContent()) ?? '')
    expect(all).toBeGreaterThan(0)
    expect(
      num((await cells.nth(at('CD4/Act · % of grandparent')).textContent()) ?? ''),
    ).toBeCloseTo((act / all) * 100, 1)
    const ratio = (await cells.nth(at('[CD4 · Count]/[CD8 · Count]')).textContent()) ?? ''
    if (cd8 > 0) expect(num(ratio)).toBeCloseTo(cd4 / cd8, 2)
    else expect(ratio).toBe('—')

    // Prism grouped by group: Unstim and Stim are data sets, samples their sub-columns
    await page.locator('#tbl-prism').selectOption('group')
    const dl = page.waitForEvent('download')
    await page.getByLabel('Export in another format').selectOption('prism')
    const z = unzip(readFileSync(await (await dl).path()))
    const count = Object.entries(z).find(([n]) => n.endsWith('_Count.csv'))?.[1]
    const lines = (count?.toString('utf8') ?? '').replace(/^﻿/, '').split('\n')
    expect(lines[0]).toBe('Population,Unstim,,Stim,')
    expect(lines[1]).toBe(',Unstim_D1,Unstim_D2,Stim_D1,Stim_D2')
    expect(lines.find((l) => l.startsWith('CD8/Act,'))).toMatch(/^CD8\/Act,\d+,\d+,,$/)
    expect(errors).toEqual([])
  })

  test('column picker adds every combination; a template applies to another table', async ({
    page,
    browser,
  }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await openBundle(page, await makeBundle(browser))
    await page.keyboard.press('4')
    await page.getByRole('button', { name: /Create counts/ }).click()
    const item = page.getByRole('listbox', { name: 'Tables' }).getByRole('option').first()
    await expect(item).toContainText('11 columns')
    await page.getByRole('button', { name: 'Add several…' }).click()
    const picker = page.getByTestId('column-picker')
    const pops = picker.getByRole('group', { name: 'Populations' })
    await pops.getByRole('checkbox', { name: 'CD4', exact: true }).click()
    await pops.getByRole('checkbox', { name: 'CD8/Act' }).click({ modifiers: ['Shift'] })
    await picker
      .getByRole('group', { name: 'Statistics' })
      .getByRole('checkbox', { name: 'Median' })
      .click()
    const params = picker.getByRole('group', { name: 'Parameters' }).getByRole('checkbox')
    await params.nth(0).click()
    await params.nth(2).click({ modifiers: ['Shift'] })
    // CD4, CD4/Act, CD8, CD8/Act × median × 3 parameters
    await picker.getByTestId('column-picker-add').click()
    await expect(item).toContainText('23 columns')

    const inspector = page.getByLabel('Inspector')
    await inspector.getByLabel('Template name').fill('MFI panel')
    await inspector.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByRole('button', { name: 'New blank table' }).click()
    const second = page.getByRole('listbox', { name: 'Tables' }).getByRole('option').nth(1)
    await expect(second).toContainText('0 columns')
    await page.locator('#tbl-group').selectOption({ label: 'Stim' })
    await inspector
      .getByRole('list', { name: 'Table templates' })
      .getByRole('button', { name: /^Replace with template/ })
      .click()
    await expect(second).toContainText('23 columns')
    const table = page.getByRole('table', { name: 'Untitled table' })
    // a new table takes the rows of every group (header + the four samples), not just Stim's
    await expect(table.getByRole('row')).toHaveCount(5)
    expect(errors).toEqual([])
  })

  test('layout: Unstim vs Stim overlay by path; all-samples PDF reports a missing population', async ({
    page,
    browser,
  }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await openBundle(page, await makeBundle(browser))
    // Unstim_D2 selected (not the first sample): the layout editor opens on it
    await page.getByRole('row', { name: /^Select Unstim_D2/ }).click()
    await page.getByRole('button', { name: 'Layout', exact: true }).click()
    await page.getByTestId('layout-create').click()
    await expect(page.getByTestId('layout-item-plot')).toBeVisible()
    await expect(page.getByTestId('layout-sample').locator('option:checked')).toHaveText(
      'Unstim_D2',
    )

    // overlay: CD4 of Unstim_D1 against CD4 of Stim_D1 (the Unstim gate, found by path in Stim)
    await page.getByRole('button', { name: 'Overlay', exact: true }).click()
    const inspector = page.getByLabel('Inspector')
    const series = inspector.locator('.fs-lay-series')
    await expect(series.first()).toBeVisible()
    while ((await series.count()) > 2)
      await series.last().getByRole('button', { name: 'Remove' }).click()
    await series.nth(0).getByLabel('Population').selectOption('u-cd4')
    await series.nth(0).getByLabel('Sample').selectOption({ label: 'Unstim_D1' })
    await series.nth(1).getByLabel('Population').selectOption('u-cd4')
    await series.nth(1).getByLabel('Sample').selectOption({ label: 'Stim_D1' })
    const svg = page.getByTestId('layout-page').locator('svg').first()
    await expect
      .poll(async () => (await svg.innerHTML()).includes('Stim_D1'), { timeout: 30_000 })
      .toBe(true)
    const html = await svg.innerHTML()
    expect(html).not.toMatch(/unknown population/i)
    expect(html).toContain('Unstim_D1')
    expect(html).toContain('stroke="#E69F00"')

    // a plot of CD8/Act, which Stim lacks; the layout covers every group
    await page.getByTestId('layout-page').click({ position: { x: 4, y: 4 } })
    await inspector.getByRole('checkbox', { name: /^All groups/ }).check()
    await page.getByTestId('layout-add-plot').click()
    await inspector.getByLabel('Population', { exact: true }).selectOption('u-act8')
    await expect(page.getByTestId('layout-sample').locator('option')).toHaveCount(4)

    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      (async () => {
        await page.getByTestId('layout-export').click()
        await page.getByTestId('export-pdf-all').click()
      })(),
    ])
    const pdf = readFileSync(await dl.path()).toString('latin1')
    expect(pdf.match(/\/Type\s*\/Page\b/g)?.length).toBe(4)
    const problems = page.getByTestId('layout-export-problems')
    await expect(problems).toContainText('2 pages: samples without the plotted populations')
    await problems.locator('summary').click()
    await expect(problems).toContainText(
      'Stim_D1, page 1: No population /Cells/CD8/Act in group Stim',
    )
    expect(errors).toEqual([])
  })

  test('gating strategy: pick the sample; a group without gates is explained', async ({
    page,
    browser,
  }) => {
    await openBundle(page, await makeBundle(browser))
    await page.getByRole('button', { name: 'Layout', exact: true }).click()
    await page.getByTestId('layout-strategy-side').click()
    const dialog = page.getByTestId('strategy-dialog')
    await expect(dialog.getByLabel('Strategy sample')).toHaveValue(/.+/)
    await expect(dialog.getByTestId('strategy-create')).toContainText(/Add page \([1-9]/)
    await dialog.getByLabel('Strategy sample').selectOption({ label: 'Stim_D1' })
    await expect(dialog.getByTestId('strategy-create')).toContainText(/Add page \([1-9]/)
    await dialog.getByTestId('strategy-create').click()
    await expect(page.getByTestId('layout-item-plot').first()).toBeVisible()
  })
})
