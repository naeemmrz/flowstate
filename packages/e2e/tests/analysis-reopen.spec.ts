import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { crc32, inflateRawSync } from 'node:zlib'
import { type Browser, expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))
const SHOTS = fileURLToPath(new URL('../../../demo/out/shots/', import.meta.url))

/* ---------------------------------------------------------------- zip (read any, write stored) */

function unzip(buf: Buffer): Record<string, Buffer> {
  let eocd = buf.length - 22
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--
  const n = buf.readUInt16LE(eocd + 10)
  let at = buf.readUInt32LE(eocd + 16)
  const out: Record<string, Buffer> = {}
  for (let i = 0; i < n; i++) {
    const method = buf.readUInt16LE(at + 10)
    const size = buf.readUInt32LE(at + 20)
    const nameLen = buf.readUInt16LE(at + 28)
    const skip = nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32)
    const local = buf.readUInt32LE(at + 42)
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen)
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const data = buf.subarray(start, start + size)
    out[name] = method === 8 ? inflateRawSync(data) : Buffer.from(data)
    at += 46 + skip
  }
  return out
}

function zip(files: Record<string, Buffer>): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, data] of Object.entries(files)) {
    const nm = Buffer.from(name, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x800, 6)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nm.length, 26)
    const cen = Buffer.alloc(46)
    cen.writeUInt32LE(0x02014b50, 0)
    cen.writeUInt16LE(20, 4)
    cen.writeUInt16LE(20, 6)
    cen.writeUInt16LE(0x800, 8)
    cen.writeUInt32LE(crc, 16)
    cen.writeUInt32LE(data.length, 20)
    cen.writeUInt32LE(data.length, 24)
    cen.writeUInt16LE(nm.length, 28)
    cen.writeUInt32LE(offset, 42)
    parts.push(local, nm, data)
    central.push(cen, nm)
    offset += 30 + nm.length + data.length
  }
  const cd = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, cd, end])
}

/* ---------------------------------------------------------------- app helpers */

async function freshPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  // headless Chromium can't drive the File System Access pickers: saving downloads
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>
    delete w.showSaveFilePicker
    delete w.showOpenFilePicker
  })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  return page
}

async function dropProject(page: Page, name: string, bytes: Buffer) {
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

async function save(page: Page): Promise<Buffer> {
  const dl = page.waitForEvent('download')
  await page.keyboard.press('ControlOrMeta+s')
  return readFileSync(await (await dl).path())
}

const rangeGate = (id: string, name: string, parent: string | null, param: string, lo: number) => ({
  id,
  name,
  parent,
  dims: [{ param, transform: { type: 'linear' } }],
  shape: { kind: 'range', x: [lo, null] },
})

/**
 * A project like the beta's: a "Comp" group of controls, then Unstim and Stim, each with
 * /Cells/CD3+ (same names, own gate ids). Every sample is demo_pbmc.
 */
async function threeGroupProject(browser: Browser): Promise<Buffer> {
  const page = await freshPage(browser)
  await page.getByTestId('fcs-input').setInputFiles(DEMO)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
  const files = unzip(await save(page))
  await page.context().close()
  const doc = JSON.parse(String(files['project.json']))
  const base = Object.values(doc.samples)[0] as Record<string, unknown>
  const groups: Record<string, unknown> = {}
  const samples: Record<string, unknown> = {}
  const add = (gid: string, name: string, sample: string, gated: boolean, controls = false) => {
    const gates = gated
      ? [
          rangeGate(`${gid}-cells`, 'Cells', null, 'FSC-A', 20_000),
          rangeGate(`${gid}-cd3`, 'CD3+', `${gid}-cells`, 'CD3', 300),
        ]
      : []
    groups[gid] = {
      id: gid,
      name,
      gates: Object.fromEntries(gates.map((g) => [g.id, g])),
      gateOrder: gates.map((g) => g.id),
      views: {},
      tailored: {},
      ...(controls ? { controls: true } : {}),
    }
    samples[`s-${gid}`] = { ...base, id: `s-${gid}`, name: sample, groupId: gid }
  }
  add('comp', 'Comp', 'Comp_CD3', false, true)
  add('unstim', 'Unstim', 'Unstim_D1', true)
  add('stim', 'Stim', 'Stim_D1', true)
  doc.groups = groups
  doc.groupOrder = Object.keys(groups)
  doc.samples = samples
  doc.sampleOrder = Object.keys(samples)
  files['project.json'] = Buffer.from(JSON.stringify(doc))
  return zip(files)
}

const treeCount = async (page: Page, name: string | RegExp) => {
  const row = page.getByTestId(typeof name === 'string' ? `tree-${name}` : name).first()
  await expect(row).toBeVisible()
  return Number((await row.locator('.fs-g-rowcount').innerText()).replace(/[^0-9]/g, '') || '0')
}

/* ---------------------------------------------------------------- tests */

test('run form defaults, cluster gates in every group, results saved in the project file', async ({
  browser,
}) => {
  test.setTimeout(300_000)
  const project = await threeGroupProject(browser)
  const page = await freshPage(browser)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await dropProject(page, 'groups.flowstate', project)
  await expect(page.getByRole('row', { name: /^Select Stim_D1/ })).toBeVisible({ timeout: 30_000 })

  // b4-power-11: the form starts from a sample group, never the controls; population for all
  let clicks = 0
  await page.getByRole('button', { name: 'Advanced analysis', exact: true }).click()
  await page.getByRole('button', { name: /^FlowSOM/ }).click()
  clicks++
  const form = page.getByRole('form', { name: /FlowSOM settings/ })
  await expect(form.getByRole('checkbox', { name: 'All samples of Unstim' })).toBeChecked()
  await expect(form.getByRole('checkbox', { name: 'All samples of Comp' })).not.toBeChecked()
  await expect(form.getByRole('checkbox', { name: 'All samples of Stim' })).not.toBeChecked()
  await form.getByRole('checkbox', { name: 'All samples of Stim' }).check()
  clicks++
  await form.getByLabel('Population for all samples').selectOption({ label: '/Cells/CD3+' })
  clicks += 2
  await expect(form.getByLabel('Population for Stim_D1')).toHaveValue('stim-cd3')
  await expect(form.getByLabel('Population for Unstim_D1')).toHaveValue('unstim-cd3')
  // sample rows do not overlap
  const a = await form.getByLabel('Population for Unstim_D1').boundingBox()
  const b = await form.getByText('Stim_D1', { exact: true }).boundingBox()
  if (!a || !b) throw new Error('form not rendered')
  expect(b.y).toBeGreaterThanOrEqual(a.y + a.height - 1)
  await page.screenshot({ path: `${SHOTS}a4_runform.png` })
  // smaller run for the test (defaults would also work)
  await form.getByLabel('Events per sample').fill('5000')
  await form.getByLabel('Grid width').fill('5')
  await form.getByLabel('Grid height').fill('5')
  await form.getByLabel('Metaclusters').fill('6')
  await form.getByRole('button', { name: 'Run' }).click()
  clicks++
  const res = page.getByRole('region', { name: 'Results of FlowSOM 1' })
  await expect(res).toBeVisible({ timeout: 120_000 })
  console.log(`clicks for a FlowSOM on CD3+ of two groups: ${clicks}`)

  // the next run starts from the same samples and population in one click
  await page.getByRole('button', { name: /^k-means/ }).click()
  const km = page.getByRole('form', { name: /k-means settings/ })
  await km.getByRole('button', { name: /^Same samples as FlowSOM 1/ }).click()
  await expect(km.getByRole('checkbox', { name: 'All samples of Stim' })).toBeChecked()
  await expect(km.getByLabel('Population for all samples')).toHaveValue('["Cells","CD3+"]')
  await km.getByRole('button', { name: 'Close' }).click()

  // b4-power-9: gates go inside the run's population, in both groups
  await expect(res.getByLabel('Parent population for cluster gates')).toHaveValue('unstim-cd3')
  await res.getByRole('button', { name: 'Make gates from clusters' }).click()
  await expect(page.getByTestId('toast')).toContainText('in groups Unstim, Stim inside /Cells/CD3+')

  // b4-power-14: the results travel in the project file
  const saved = await save(page)
  const names = Object.keys(unzip(saved))
  expect(names.some((n) => /^runs\/[^/]+\.json$/.test(n))).toBe(true)
  expect(names.filter((n) => /^runs\/[^/]+\/\d+\.f32$/.test(n))).toHaveLength(2)
  await page.context().close()

  // a fresh profile (no result cache) opens it ready: no recompute, gate counts right away
  const again = await freshPage(browser)
  await dropProject(again, 'groups.flowstate', saved)
  await expect(again.getByRole('row', { name: /^Select Stim_D1/ })).toBeVisible({ timeout: 30_000 })
  await again.getByRole('row', { name: /^Select Stim_D1/ }).click()
  const t0 = Date.now()
  await again.getByRole('button', { name: 'Advanced analysis', exact: true }).click()
  await expect(again.getByRole('region', { name: 'Results of FlowSOM 1' })).toBeVisible({
    timeout: 20_000,
  })
  console.log(`results shown ${Date.now() - t0} ms after opening Analysis`)
  await expect(again.getByTestId('run-restarted')).toHaveCount(0)
  await again.getByRole('button', { name: 'Gating', exact: true }).click()
  const gate = /^tree-(MC1|Metacluster 1)( |$)/
  await expect.poll(() => treeCount(again, gate), { timeout: 10_000 }).toBeGreaterThan(0)
  const cd3 = await treeCount(again, 'CD3+')
  expect(await treeCount(again, gate)).toBeLessThanOrEqual(cd3)
  await again.screenshot({ path: `${SHOTS}a4_reopen_gating.png` })
  expect(errors).toEqual([])
})
