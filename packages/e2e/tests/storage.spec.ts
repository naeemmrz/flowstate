import { existsSync, readFileSync } from 'node:fs'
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

test('a file above what the browser engine can hold offers a subsample; one even a subsample cannot fit is refused', async ({
  page,
}) => {
  const errors: string[] = []
  await start(page, errors)
  await page.getByTestId('fcs-input').setInputFiles([
    {
      name: 'giant.fcs',
      mimeType: 'application/octet-stream',
      buffer: fcsHeaderOnly(20_000_000, 47),
    },
    { name: 'notes.fcs', mimeType: 'application/octet-stream', buffer: Buffer.from('hello') },
  ])
  const ask = page.getByTestId('memory-prompt')
  await expect(ask).toContainText('giant.fcs is very large')
  await expect(ask).toContainText('All events cannot be loaded here at all')
  await expect(ask).toContainText('every 2nd event')
  await expect(ask.getByRole('button', { name: 'Load all events anyway' })).toHaveCount(0)
  await expect(ask.getByRole('button', { name: 'Load a subsample' })).toBeFocused()
  await ask.getByRole('button', { name: "Don't import" }).click()
  // skipped at the user's choice is listed apart from real failures
  await expect(page.getByLabel('Skipped files')).toContainText(
    'giant.fcs: Not imported: skipped at your choice',
  )
  const failed = page.getByLabel('Failed files')
  await expect(failed).toContainText('notes.fcs: Not an FCS file')
  expect(await fcsKeys(page)).toEqual([])

  await page.getByTestId('fcs-input').setInputFiles([
    {
      name: 'vast.fcs',
      mimeType: 'application/octet-stream',
      buffer: fcsHeaderOnly(4_000_000_000, 47),
    },
  ])
  await expect(failed).toContainText(
    '4,000,000,000 events × 47 parameters); this exceeds what the browser engine can hold (about 3,618 MB), even as a subsample. Use the desktop app.',
  )
  await expect(page.getByTestId('memory-prompt')).toHaveCount(0)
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
  // keep what undo needs
  await page.getByTestId('confirm-dialog').getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByTestId('toast')).toContainText('Freed 0 stored files')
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
  await expect(b.getByTestId('toast')).toContainText('Freed 0 stored files')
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
  await expect(b.getByTestId('toast')).toContainText('Freed 0 stored files')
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
  await palette(page, 'Free storage used by removed samples')
  const ask = page.getByTestId('confirm-dialog')
  await expect(ask).toContainText('kept so removed samples can come back with Undo')
  await ask.getByTestId('confirm-ok').click()
  await expect(page.getByTestId('toast')).toContainText(/Freed 1 stored file \(\d+ (MB|kB)\)/)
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
  // 18M x 47 (3.4 GB of events): fits the engine, but over its budget
  await page.getByTestId('fcs-input').setInputFiles([
    {
      name: 'big.fcs',
      mimeType: 'application/octet-stream',
      buffer: fcsHeaderOnly(18_000_000, 47),
    },
  ])
  const ask = page.getByTestId('memory-prompt')
  await expect(ask).toContainText('big.fcs is very large')
  await expect(ask).toContainText('18,000,000 events × 47 parameters')
  await expect(ask.getByRole('button', { name: 'Load a subsample' })).toBeVisible()
  await expect(ask.getByRole('button', { name: 'Load all events anyway' })).toBeVisible()
  await ask.getByRole('button', { name: "Don't import" }).click()
  await expect(page.getByLabel('Skipped files')).toContainText('big.fcs: Not imported')
  expect(await fcsKeys(page)).toEqual([])
  expect(errors).toEqual([])
})

const rowOf = (page: Page, name: string) =>
  page.getByRole('row', { name: new RegExp(`^Select ${name}`) })

test('a second tab never takes over a project open in another tab, and nothing is lost', async ({
  context,
}) => {
  test.setTimeout(180_000)
  const errors: string[] = []
  const a = await context.newPage()
  await start(a, errors)
  await a.getByTestId('fcs-input').setInputFiles(DEMO)
  await expect(rowOf(a, 'demo_pbmc')).toContainText('ready', { timeout: 30_000 })
  await a.waitForTimeout(1500)

  // B opens while A has the last project: B starts empty and says why
  const b = await context.newPage()
  await start(b, errors)
  const notice = b.getByTestId('held-notice')
  await expect(notice).toContainText('Your last project is open in another tab')
  await expect(rowOf(b, 'demo_pbmc')).toHaveCount(0)
  await b.getByTestId('fcs-input').setInputFiles(FORTESSA)
  await expect(rowOf(b, 'fortessa_fcs30')).toContainText('ready', { timeout: 30_000 })
  await b.waitForTimeout(1500)

  // A keeps working, then both reload: each has its own project
  await a.bringToFront()
  await a.getByRole('button', { name: /Add column/ }).click()
  await a.getByLabel('New column name').fill('Donor')
  await a.keyboard.press('Enter')
  await a.getByLabel('Donor for demo_pbmc').fill('D1')
  await a.waitForTimeout(1500)
  await a.reload()
  await expect(rowOf(a, 'demo_pbmc')).toContainText('ready', { timeout: 30_000 })
  await expect(rowOf(a, 'fortessa_fcs30')).toHaveCount(0)
  await expect(a.getByTestId('held-notice')).toHaveCount(0)
  await b.reload()
  await expect(rowOf(b, 'fortessa_fcs30')).toContainText('ready', { timeout: 30_000 })
  await expect(rowOf(b, 'demo_pbmc')).toHaveCount(0)

  // B removes its sample and frees storage: A's stored data stays
  const keys = (await fcsKeys(a)).length
  await b.getByLabel('Select fortessa_fcs30').check()
  await b.getByRole('button', { name: 'Remove 1' }).click()
  await palette(b, 'Free storage used by removed samples')
  // the removed file is kept for undo until confirmed
  await b.getByTestId('confirm-ok').click()
  await expect(b.getByTestId('toast')).toContainText('Freed')
  expect((await fcsKeys(a)).length).toBeGreaterThan(0)
  expect((await fcsKeys(a)).length).toBeLessThan(keys)
  await a.reload()
  await expect(rowOf(a, 'demo_pbmc')).toContainText('ready', { timeout: 30_000 })

  // a third tab: a copy of the last project, and the sessions in "Open recent"
  const c = await context.newPage()
  await start(c, errors)
  await expect(c.getByTestId('held-notice')).toBeVisible()
  await c.getByRole('button', { name: 'Open a copy here' }).click()
  await expect(rowOf(c, 'demo_pbmc')).toContainText('ready', { timeout: 30_000 })
  await expect(c.getByTestId('held-notice')).toHaveCount(0)
  await palette(c, 'Open recent')
  const recent = c.getByRole('dialog', { name: 'Open recent project' })
  await expect(recent.getByRole('list', { name: 'Recoverable sessions' })).toBeVisible()
  await expect(
    recent.getByTestId('session-row').filter({ hasText: 'open in another tab' }),
  ).not.toHaveCount(0)
  await expect(
    recent.getByTestId('session-row').filter({ hasText: 'open in this tab' }),
  ).toHaveCount(1)
  await expect(recent).toContainText('1 sample · saved')
  await recent.getByRole('button', { name: 'Close' }).click()

  // the copy is separate: A's project is untouched by the copy's edits
  await c.getByLabel('Select demo_pbmc').check()
  await c.getByRole('button', { name: 'Remove 1' }).click()
  await c.waitForTimeout(1500)
  await a.reload()
  await expect(rowOf(a, 'demo_pbmc')).toContainText('ready', { timeout: 30_000 })
  // the tag column is part of A's project: still shown after the reloads, with its value
  await expect(a.getByLabel('Donor for demo_pbmc')).toHaveValue('D1')
  expect(errors).toEqual([])
})

test('the reverse: the second tab edits, the first reloads, and keeps its own work', async ({
  context,
}) => {
  test.setTimeout(120_000)
  const errors: string[] = []
  const a = await context.newPage()
  await start(a, errors)
  await a.getByTestId('fcs-input').setInputFiles(DEMO)
  await expect(rowOf(a, 'demo_pbmc')).toContainText('ready', { timeout: 30_000 })
  await a.waitForTimeout(1500)
  const b = await context.newPage()
  await start(b, errors)
  await expect(b.getByTestId('held-notice')).toBeVisible()
  await b.getByTestId('fcs-input').setInputFiles(FORTESSA)
  await expect(rowOf(b, 'fortessa_fcs30')).toContainText('ready', { timeout: 30_000 })
  // A imports a second sample, B removes its own, A reloads first
  await a.bringToFront()
  await a.getByTestId('fcs-input').setInputFiles(BAD_SPILL)
  await expect(rowOf(a, 'variable_int_example')).toBeVisible({ timeout: 30_000 })
  await b.bringToFront()
  await b.getByLabel('Select fortessa_fcs30').check()
  await b.getByRole('button', { name: 'Remove 1' }).click()
  await b.waitForTimeout(1500)
  await a.reload()
  await expect(rowOf(a, 'demo_pbmc')).toContainText('ready', { timeout: 30_000 })
  await expect(rowOf(a, 'variable_int_example')).toContainText('ready', { timeout: 30_000 })
  await b.reload()
  await expect(rowOf(b, 'fortessa_fcs30')).toHaveCount(0)
  await expect(rowOf(b, 'demo_pbmc')).toHaveCount(0)
  expect(errors).toEqual([])
})

/** A small FCS file under another name (several "wells" of one plate). */
const well = (name: string) => ({
  name,
  mimeType: 'application/octet-stream',
  buffer: readFileSync(FORTESSA),
})

test('a drop that does not fit asks once for the whole batch; a subsample applies to every file', async ({
  page,
}) => {
  // a tiny memory budget (the engine's 20 MB plus 0.56 MB per file): two of these files fit with
  // all their events, four only as a subsample
  await page.addInitScript(() => localStorage.setItem('flowstate.memoryBudget', '21200000'))
  const errors: string[] = []
  await start(page, errors)
  await page
    .getByTestId('fcs-input')
    .setInputFiles([well('well_1.fcs'), well('well_2.fcs'), well('well_3.fcs'), well('well_4.fcs')])
  const ask = page.getByTestId('memory-prompt')
  await expect(ask).toContainText('4 files need more memory')
  await expect(ask.getByTestId('memory-culprits')).toContainText('well_3.fcs and well_4.fcs')
  await expect(ask.getByRole('button', { name: 'Load only the first 2' })).toBeVisible()
  await expect(ask.getByRole('button', { name: 'Load all events anyway' })).toBeVisible()
  const sub = ask.getByRole('button', { name: 'Subsample all 4 files' })
  await expect(sub).toBeFocused()
  // padding: the last button stays inside the dialog
  const [d, btn] = await Promise.all([ask.boundingBox(), sub.boundingBox()])
  expect(btn && d && btn.x + btn.width <= d.x + d.width - 8).toBe(true)
  await page.keyboard.press('Enter')
  for (const n of [1, 2, 3, 4]) {
    const r = rowOf(page, `well_${n}`)
    await expect(r).toContainText('ready', { timeout: 30_000 })
    await expect(r).toContainText('5,793')
    await expect(r.getByTestId('subsample-chip')).toHaveAttribute(
      'title',
      /every 2nd event .*counts are from half the events/,
    )
  }
  await expect(page.getByTestId('memory-prompt')).toHaveCount(0)

  // only the first ones that fit: the others are reported as skipped by choice
  await page.getByTestId('fcs-input').setInputFiles([well('well_5.fcs'), well('well_6.fcs')])
  await page.getByTestId('memory-prompt').getByRole('button', { name: 'Cancel import' }).click()
  const skipped = page.getByLabel('Skipped files')
  await expect(skipped).toContainText('well_5.fcs: Not imported: skipped at your choice')
  await expect(skipped).not.toContainText('more memory than the browser engine has room for')
  expect(errors).toEqual([])
})

test('re-importing a file that is already in the project offers skip, replace or keep both', async ({
  page,
}) => {
  const errors: string[] = []
  await start(page, errors)
  const input = page.getByTestId('fcs-input')
  await input.setInputFiles(FORTESSA)
  const row = rowOf(page, 'fortessa_fcs30')
  await expect(row).toContainText('ready', { timeout: 30_000 })

  await input.setInputFiles(FORTESSA)
  const ask = page.getByTestId('duplicate-prompt')
  await expect(ask).toContainText('fortessa_fcs30.fcs is already in the project')
  await expect(ask.getByRole('button', { name: 'Skip it' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Skipped files')).toContainText(
    'fortessa_fcs30.fcs: Not imported: already in the project (skipped at your choice)',
  )
  await expect(page.getByTestId('import-report')).toContainText(
    '1 file skipped: already in the project',
  )
  await expect(row).toHaveCount(1)

  await input.setInputFiles(FORTESSA)
  await ask.getByRole('button', { name: 'Replace' }).click()
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('ready', { timeout: 30_000 })
  await expect(page.getByTestId('import-report')).toContainText('Imported 1 file')

  await input.setInputFiles(FORTESSA)
  await ask.getByRole('button', { name: 'Keep both' }).click()
  await expect(row).toHaveCount(2, { timeout: 30_000 })
  expect(errors).toEqual([])
})

test('a queue left by a closed browser is reported even when reopened at once', async ({
  page,
}) => {
  const errors: string[] = []
  await start(page, errors)
  await page.getByTestId('fcs-input').setInputFiles(FORTESSA)
  await expect(rowOf(page, 'fortessa_fcs30')).toContainText('ready', { timeout: 30_000 })
  // the shared copy of a page instance that no longer runs, heartbeat just now
  await page.evaluate(() =>
    localStorage.setItem(
      'flowstate.importQueue.shared',
      JSON.stringify({
        at: Date.now(),
        owner: 'dead-instance',
        queue: [{ name: 'panel_donor2.fcs', id: 'gone-1' }],
      }),
    ),
  )
  await page.reload()
  await expect(page.getByTestId('import-interrupted')).toHaveText(
    'Import interrupted: panel_donor2.fcs was not imported',
    { timeout: 30_000 },
  )
  expect(errors).toEqual([])
})

test('a reload during an import reports the files that were not imported', async ({ page }) => {
  const errors: string[] = []
  await start(page, errors)
  await page.getByTestId('fcs-input').setInputFiles(FORTESSA)
  await expect(rowOf(page, 'fortessa_fcs30')).toContainText('ready', { timeout: 30_000 })
  // what an import cut off by a reload leaves behind: its queue, one file of which got in
  const id = 'missing-id'
  await page.evaluate(
    (missing) =>
      sessionStorage.setItem(
        'flowstate.importQueue',
        JSON.stringify([
          { name: 'panel_donor2.fcs', id: missing },
          { name: 'panel_donor3.fcs', id: `${missing}-3` },
        ]),
      ),
    id,
  )
  await page.reload()
  const report = page.getByTestId('import-interrupted')
  await expect(report).toHaveText(
    'Import interrupted: panel_donor2.fcs and panel_donor3.fcs were not imported',
    { timeout: 30_000 },
  )
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Retry…' }).click()
  await (await chooser).setFiles(FORTESSA)
  await expect(page.getByTestId('duplicate-prompt')).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('Escape')
  // a later reload does not report it again
  await page.reload()
  await expect(rowOf(page, 'fortessa_fcs30')).toContainText('ready', { timeout: 30_000 })
  await expect(page.getByTestId('import-interrupted')).toHaveCount(0)
  expect(errors).toEqual([])
})

/** The memory meter's figure ("Memory ~22 MB of 22 MB"), without "working…". */
const meterFigure = (page: Page) => page.getByTestId('resource-meter').locator('.fs-num').first()

test('the import question counts the samples already loaded, against the meter’s budget', async ({
  page,
}) => {
  // the engine's 20 MB, demo_pbmc 1.8 MB and fortessa 0.6 MB: each fits alone, not both
  await page.addInitScript(() => localStorage.setItem('flowstate.memoryBudget', '22000000'))
  const errors: string[] = []
  await start(page, errors)
  await page.getByTestId('fcs-input').setInputFiles(DEMO)
  await expect(rowOf(page, 'demo_pbmc')).toContainText('ready', { timeout: 30_000 })
  await expect(page.getByTestId('memory-prompt')).toHaveCount(0)
  await expect(meterFigure(page)).toHaveText(/Memory ~22 MB of 22 MB/)
  await page.getByTestId('fcs-input').setInputFiles(FORTESSA)
  const ask = page.getByTestId('memory-prompt')
  await expect(ask).toContainText('fortessa_fcs30.fcs is very large')
  await expect(ask).toContainText('counting the')
  await expect(ask).toContainText('the memory meter in the status bar shows the same figure')
  await ask.getByRole('button', { name: "Don't import" }).click()
  await expect(page.getByLabel('Skipped files')).toContainText('fortessa_fcs30.fcs: Not imported')
  expect(errors).toEqual([])
})

test('the memory meter reads the same after a reload as after plotting every sample', async ({
  page,
}) => {
  test.setTimeout(120_000)
  const errors: string[] = []
  await start(page, errors)
  await page.getByTestId('fcs-input').setInputFiles([DEMO, FORTESSA])
  for (const n of ['demo_pbmc', 'fortessa_fcs30'])
    await expect(rowOf(page, n)).toContainText('ready', { timeout: 30_000 })
  const meter = page.getByTestId('resource-meter')
  await expect(meter).toHaveAttribute('data-tip', /the 2 samples with their working copies/)
  const loaded = await meterFigure(page).textContent()
  expect(loaded).toMatch(/^Memory ~\d+ MB of 3\.60 GB$/)

  await page.reload()
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  // counted from the load (queued samples included), not from the first plot
  await expect(meterFigure(page)).toHaveText(loaded ?? '', { timeout: 30_000 })
  await expect(meter).toHaveAttribute('data-tip', /the 2 samples/)
  for (const n of ['demo_pbmc', 'fortessa_fcs30']) {
    await expect(rowOf(page, n)).toContainText('ready', { timeout: 30_000 })
    await rowOf(page, n).click()
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await expect(page.locator('canvas').first()).toBeVisible({ timeout: 30_000 })
    await expect(meterFigure(page)).toHaveText(loaded ?? '')
    await page.getByRole('button', { name: 'Workspace', exact: true }).click()
  }
  expect(errors).toEqual([])
})

test('with several tabs the meter’s tooltip gives the total of the window', async ({ page }) => {
  test.setTimeout(120_000)
  await page.addInitScript(() => localStorage.removeItem('flowstate.tabs.off'))
  await page.goto('/')
  const frame = (i: number) => page.frameLocator(`[data-testid="tab-frame"] >> nth=${i}`)
  for (const i of [0, 1]) {
    if (i === 1) await page.getByTestId('tab-new').click()
    const f = frame(i)
    await expect(f.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
    await f.getByTestId('fcs-input').setInputFiles(i === 0 ? DEMO : FORTESSA)
    await expect(
      f.getByRole('row', { name: i === 0 ? /^Select demo_pbmc/ : /^Select fortessa/ }),
    ).toContainText('ready', { timeout: 30_000 })
  }
  await expect(frame(1).getByTestId('resource-meter')).toHaveAttribute(
    'data-tip',
    /All 2 FlowState tabs in this window: \d+ MB in total/,
    { timeout: 10_000 },
  )
})
