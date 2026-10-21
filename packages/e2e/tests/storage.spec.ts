import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const file = (p: string) => fileURLToPath(new URL(`../../../${p}`, import.meta.url))
// 1M events x 37 parameters (148 MB): above Chromium's ~127 MB limit for one IndexedDB value.
// Make it with: .tools/conda/bin/python demo/make_big_fcs.py demo/beta/data/mid_150.fcs 1000000 30 5
const MID = file('demo/beta/data/mid_150.fcs')
const DEMO = file('demo/demo_pbmc.fcs')
const BAD_SPILL = file('fixtures/fcs/small/variable_int_example.fcs')
const FORTESSA = file('fixtures/fcs/small/fortessa_fcs30.fcs')

// Headless Chromium can't drive the File System Access pickers: exercise the download fallback.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>
    delete w.showSaveFilePicker
    delete w.showOpenFilePicker
  })
})

async function start(page: Page, errors: string[]) {
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
}

const usage = (page: Page) =>
  page.evaluate(async () => (await navigator.storage.estimate()).usage ?? 0)

/** Keys in the FCS object store. */
const fcsKeys = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const q = indexedDB.open('flowstate')
        q.onerror = () => reject(q.error)
        q.onsuccess = () => {
          const r = q.result.transaction('fcs').objectStore('fcs').getAllKeys()
          r.onsuccess = () => {
            q.result.close()
            resolve(r.result.map(String))
          }
          r.onerror = () => reject(r.error)
        }
      }),
  )

async function palette(page: Page, command: string) {
  await page.keyboard.press('ControlOrMeta+k')
  await page.keyboard.type(command)
  await page.keyboard.press('Enter')
}

test('a file above the per-value IndexedDB limit imports, gates and frees its storage', async ({
  page,
}) => {
  test.skip(!existsSync(MID), 'demo/beta/data/mid_150.fcs is not generated')
  test.setTimeout(240_000)
  const errors: string[] = []
  await start(page, errors)

  await page.getByTestId('fcs-input').setInputFiles(MID)
  await expect(page.getByTestId('import-status')).toContainText('Importing 1 of 1: mid_150.fcs')
  await expect(page.getByRole('row', { name: /^Select mid_150/ })).toBeVisible({
    timeout: 120_000,
  })
  await expect(page.getByTestId('import-status')).toHaveCount(0)
  await expect(page.getByLabel('Failed files')).toHaveCount(0)
  // stored in 32 MB chunks under one manifest
  const keys = await fcsKeys(page)
  expect(keys.filter((k) => k.includes('/')).length).toBe(5)
  const stored = await usage(page)
  expect(stored).toBeGreaterThan(140e6)

  // the bytes come back from the store after a reload
  await page.waitForTimeout(1500)
  await page.reload()
  await expect(page.getByRole('row', { name: /^Select mid_150/ })).toBeVisible({
    timeout: 60_000,
  })

  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await page.getByTestId('tool-rect').click()
  const box = await page.getByTestId('gate-hitarea').boundingBox({ timeout: 60_000 })
  if (!box) throw new Error('plot not rendered')
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.6, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tree-Gate 1')).toBeVisible()

  // removing keeps the bytes for undo; New project frees them
  await page.getByRole('button', { name: 'Workspace', exact: true }).click()
  await page.getByLabel('Select mid_150').check()
  await page.getByRole('button', { name: 'Remove 1' }).click()
  await expect(page.getByRole('row', { name: /^Select mid_150/ })).toHaveCount(0)
  expect((await fcsKeys(page)).length).toBe(6)
  await palette(page, 'New project')
  const ask = page.getByRole('dialog', { name: /Save changes to/ })
  if (await ask.isVisible().catch(() => false))
    await ask.getByRole('button', { name: "Don't save" }).click()
  await expect.poll(() => fcsKeys(page), { timeout: 30_000 }).toEqual([])
  await expect.poll(() => usage(page), { timeout: 30_000 }).toBeLessThan(stored - 100e6)
  expect(errors).toEqual([])
})

test('status bar shows import progress; cancel stops after the current file', async ({ page }) => {
  test.skip(!existsSync(MID), 'demo/beta/data/mid_150.fcs is not generated')
  test.setTimeout(240_000)
  const errors: string[] = []
  await start(page, errors)
  await page.getByTestId('fcs-input').setInputFiles([MID, DEMO])
  const status = page.getByTestId('import-status')
  await expect(status).toContainText('Importing 1 of 2: mid_150.fcs')
  await status.getByRole('button', { name: 'Cancel' }).click()
  await expect(status).toContainText('Stopping after mid_150.fcs')
  await expect(page.getByRole('row', { name: /^Select mid_150/ })).toBeVisible({
    timeout: 120_000,
  })
  await expect(page.getByTestId('import-report')).toContainText('the import was cancelled')
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toHaveCount(0)
  await expect(status).toHaveCount(0)

  // a later import is not cancelled
  await page.getByTestId('fcs-input').setInputFiles(DEMO)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 60_000,
  })
  expect(errors).toEqual([])
})

test('a spillover matrix naming an unknown detector imports without compensation', async ({
  page,
}) => {
  const errors: string[] = []
  await start(page, errors)
  await page.getByTestId('fcs-input').setInputFiles(BAD_SPILL)
  await expect(page.getByRole('row', { name: /^Select variable_int_example/ })).toBeVisible({
    timeout: 30_000,
  })
  await expect(page.getByLabel('Import warnings')).toContainText(
    /variable_int_example.fcs: Spillover matrix names a detector \(.+\) that is not in the file; imported without compensation/,
  )
  await expect(page.getByLabel('Failed files')).toHaveCount(0)
  await expect(page.getByText(/column of the frame/)).toHaveCount(0)
  await page.waitForTimeout(500)
  expect(errors).toEqual([])
})

test('a .flowstate given to Import FCS opens as a project', async ({ page }) => {
  test.setTimeout(120_000)
  const errors: string[] = []
  await start(page, errors)
  await page.getByTestId('fcs-input').setInputFiles(DEMO)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
  const download = page.waitForEvent('download')
  await page.keyboard.press('ControlOrMeta+s')
  const saved = await (await download).createReadStream()
  const chunks: Buffer[] = []
  for await (const c of saved) chunks.push(c as Buffer)
  const bytes = Buffer.concat(chunks)

  await palette(page, 'New project')
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toHaveCount(0)
  // named like an FCS file: the zip signature decides
  await page
    .getByTestId('fcs-input')
    .setInputFiles({ name: 'Run 9.fcs', mimeType: 'application/octet-stream', buffer: bytes })
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
  await expect(page.getByTestId('toast')).toContainText('Opened Run 9.fcs')
  await expect(page.getByTestId('import-report')).toContainText('Opened Run 9.fcs')
  await expect(page.getByTestId('import-report')).not.toContainText('Imported 0 files')
  expect(errors).toEqual([])
})

/** Just the header and TEXT of an FCS 3.1 file announcing `tot` x `par` float events (no data). */
function fcsHeaderOnly(tot: number, par: number): Buffer {
  const kw: Record<string, string> = { $BYTEORD: '1,2,3,4', $DATATYPE: 'F', $MODE: 'L' }
  Object.assign(kw, { $PAR: String(par), $TOT: String(tot), $NEXTDATA: '0' })
  for (let i = 1; i <= par; i++)
    Object.assign(kw, {
      [`$P${i}B`]: '32',
      [`$P${i}E`]: '0,0',
      [`$P${i}N`]: `P${i}`,
      [`$P${i}R`]: '1024',
    })
  const text = `|${Object.entries(kw)
    .map(([k, v]) => `${k}|${v}`)
    .join('|')}|`
  const pad = (n: number) => String(n).padStart(8, ' ')
  const header = `FCS3.1    ${pad(58)}${pad(58 + text.length - 1)}${pad(0)}${pad(0)}${pad(0)}${pad(0)}`
  return Buffer.from(header + text, 'latin1')
}

test('files the browser engine cannot hold are refused before loading, with sizes', async ({
  page,
}) => {
  const errors: string[] = []
  await start(page, errors)
  await page.getByTestId('fcs-input').setInputFiles([
    {
      name: 'giant.fcs',
      mimeType: 'application/octet-stream',
      buffer: fcsHeaderOnly(10_000_000, 47),
    },
    { name: 'notes.fcs', mimeType: 'application/octet-stream', buffer: Buffer.from('hello') },
  ])
  const failed = page.getByLabel('Failed files')
  await expect(failed).toContainText(
    '10,000,000 events × 47 parameters); this exceeds what the browser engine can hold (about 1,600 MB). Use the desktop app or a subsample.',
  )
  await expect(failed).toContainText('notes.fcs: Not an FCS file')
  expect(await fcsKeys(page)).toEqual([])
  // the engine is still usable
  await page.getByTestId('fcs-input').setInputFiles(DEMO)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
  expect(errors).toEqual([])
})

test('removing a sample and freeing storage keeps the bytes undo needs', async ({ page }) => {
  const errors: string[] = []
  await start(page, errors)
  await page.getByTestId('fcs-input').setInputFiles(DEMO)
  const row = page.getByRole('row', { name: /^Select demo_pbmc/ })
  await expect(row).toBeVisible({ timeout: 30_000 })
  await page.getByLabel('Select demo_pbmc').check()
  await page.getByRole('button', { name: 'Remove 1' }).click()
  await expect(row).toHaveCount(0)
  await palette(page, 'Free storage used by removed samples')
  await expect(page.getByTestId('toast')).toContainText('Freed 0 stored file(s)')
  await page.keyboard.press('Control+z')
  await expect(row).toBeVisible()
  await expect(row).toContainText('ready', { timeout: 30_000 })
  expect(errors).toEqual([])
})

test("tabs keep their own projects: New project in one leaves the other's data alone", async ({
  context,
}) => {
  test.setTimeout(120_000)
  const errors: string[] = []
  const a = await context.newPage()
  await start(a, errors)
  await a.getByTestId('fcs-input').setInputFiles(DEMO)
  await expect(a.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({ timeout: 30_000 })
  const keysA = await fcsKeys(a)
  expect(keysA.length).toBeGreaterThan(0)

  const b = await context.newPage()
  await start(b, errors)
  await palette(b, 'New project')
  const ask = b.getByRole('dialog', { name: /Save changes to/ })
  if (await ask.isVisible().catch(() => false))
    await ask.getByRole('button', { name: "Don't save" }).click()
  await expect(b.getByRole('row', { name: /^Select demo_pbmc/ })).toHaveCount(0)
  await palette(b, 'Free storage used by removed samples')
  await expect(b.getByTestId('toast')).toContainText('Freed 0 stored file(s)')
  expect(await fcsKeys(b)).toEqual(keysA)

  // A's sample still loads from the store: drop it from A's engine via remove + undo
  await a.bringToFront()
  await a.getByLabel('Select demo_pbmc').check()
  await a.getByRole('button', { name: 'Remove 1' }).click()
  await a.keyboard.press('Control+z')
  const row = a.getByRole('row', { name: /^Select demo_pbmc/ })
  await expect(row).toContainText('ready', { timeout: 30_000 })
  await a.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(a.getByTestId('gate-hitarea')).toBeVisible({ timeout: 30_000 })

  // each tab keeps its own autosave slot: B imports its own sample, then both reload
  await b.bringToFront()
  await b.getByTestId('fcs-input').setInputFiles(FORTESSA)
  const rowB = b.getByRole('row', { name: /^Select fortessa_fcs30/ })
  await expect(rowB).toBeVisible({ timeout: 30_000 })
  await b.waitForTimeout(1500)
  await a.getByRole('button', { name: 'Workspace', exact: true }).click()
  await a.reload()
  await expect(row).toContainText('ready', { timeout: 30_000 })
  await expect(a.getByRole('row', { name: /^Select fortessa_fcs30/ })).toHaveCount(0)
  await b.reload()
  await expect(rowB).toContainText('ready', { timeout: 30_000 })
  await expect(b.getByRole('row', { name: /^Select demo_pbmc/ })).toHaveCount(0)

  // A closed: its project lives on in its autosave slot, so nothing is freed
  await a.close()
  await palette(b, 'Free storage used by removed samples')
  await expect(b.getByTestId('toast')).toContainText('Freed 0 stored file(s)')
  expect((await fcsKeys(b)).length).toBeGreaterThan(keysA.length)
  expect(errors).toEqual([])
})

test('a legacy single autosave is migrated into a project slot', async ({ page }) => {
  const errors: string[] = []
  await start(page, errors)
  await page.getByTestId('fcs-input').setInputFiles(DEMO)
  const row = page.getByRole('row', { name: /^Select demo_pbmc/ })
  await expect(row).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(1500)
  // rewrite the store the way older versions left it
  const project = (f: string) =>
    page.evaluate(
      (f) =>
        new Promise<string[]>((resolve) => {
          const q = indexedDB.open('flowstate')
          q.onsuccess = () => {
            const tx = q.result.transaction('project', 'readwrite')
            const st = tx.objectStore('project')
            if (f === 'legacy') {
              const keys = st.getAllKeys()
              keys.onsuccess = () => {
                for (const k of keys.result.map(String)) {
                  if (k.startsWith('autosave/')) {
                    const g = st.get(k)
                    g.onsuccess = () => st.put(g.result, 'autosave')
                    st.delete(k)
                  } else if (k === 'autosave-index' || k.startsWith('autosave-file/')) st.delete(k)
                }
              }
            }
            const all = st.getAllKeys()
            tx.oncomplete = () => {
              q.result.close()
              resolve(all.result.map(String).filter((k) => k.startsWith('autosave')))
            }
          }
        }),
      f,
    )
  await project('legacy')
  await page.evaluate(() => sessionStorage.clear())
  expect(await project('list')).toEqual(['autosave'])
  await page.reload()
  await expect(row).toContainText('ready', { timeout: 30_000 })
  const keys = await project('list')
  expect(keys).toContain('autosave-index')
  expect(keys).not.toContain('autosave')
  expect(keys.some((k) => k.startsWith('autosave/'))).toBe(true)
  expect(errors).toEqual([])
})

test('after a reload the status bar says which sample is loading', async ({ page }) => {
  test.skip(!existsSync(MID), 'demo/beta/data/mid_150.fcs is not generated')
  test.setTimeout(240_000)
  const errors: string[] = []
  await start(page, errors)
  await page.getByTestId('fcs-input').setInputFiles(MID)
  const row = page.getByRole('row', { name: /^Select mid_150/ })
  await expect(row).toContainText('ready', { timeout: 120_000 })
  await page.waitForTimeout(1500)
  await page.reload()
  const status = page.getByTestId('load-status')
  await expect(status).toContainText('Loading mid_150', { timeout: 30_000 })
  await expect(row).toContainText('ready', { timeout: 120_000 })
  await expect(status).toHaveCount(0)
  expect(errors).toEqual([])
})

test('free storage can release the bytes kept for undo, and says how much it freed', async ({
  page,
}) => {
  const errors: string[] = []
  await start(page, errors)
  await page.getByTestId('fcs-input').setInputFiles(DEMO)
  const row = page.getByRole('row', { name: /^Select demo_pbmc/ })
  await expect(row).toBeVisible({ timeout: 30_000 })
  await page.getByLabel('Select demo_pbmc').check()
  await page.getByRole('button', { name: 'Remove 1' }).click()
  await expect(row).toHaveCount(0)
  expect((await fcsKeys(page)).length).toBeGreaterThan(0)
  let asked = ''
  page.once('dialog', (d) => {
    asked = d.message()
    void d.accept()
  })
  await palette(page, 'Free storage used by removed samples')
  await expect(page.getByTestId('toast')).toContainText(/Freed 1 stored file\(s\) \(\d+ (MB|kB)\)/)
  expect(asked).toContain('kept so removed samples can come back with Undo')
  await expect.poll(() => fcsKeys(page)).toEqual([])
  // the removal can no longer be undone (its bytes are gone)
  await page.keyboard.press('Control+z')
  await expect(row).toHaveCount(0)
  expect(errors).toEqual([])
})

test('a file over the memory budget asks first: load anyway, a subsample, or not at all', async ({
  page,
}) => {
  const errors: string[] = []
  await start(page, errors)
  // 7.5M x 47 (1.4 GB of events): fits the engine, but not comfortably
  await page.getByTestId('fcs-input').setInputFiles([
    {
      name: 'big.fcs',
      mimeType: 'application/octet-stream',
      buffer: fcsHeaderOnly(7_500_000, 47),
    },
  ])
  const ask = page.getByTestId('memory-prompt')
  await expect(ask).toContainText('big.fcs is very large')
  await expect(ask).toContainText('7,500,000 events × 47 parameters')
  await expect(ask.getByRole('button', { name: 'Load a subsample' })).toBeVisible()
  await expect(ask.getByRole('button', { name: 'Load all events anyway' })).toBeVisible()
  await ask.getByRole('button', { name: "Don't import" }).click()
  await expect(page.getByLabel('Failed files')).toContainText('big.fcs: Not imported')
  expect(await fcsKeys(page)).toEqual([])
  expect(errors).toEqual([])
})
