import fs from 'node:fs'
import path from 'node:path'
import { expect, type FrameLocator, type Page, test } from '@playwright/test'
import { McpClient } from './mcpClient'

// The real bridge between an MCP client and the page: `cargo build --release -p flowstate-mcp` first.
const demo = path.resolve(import.meta.dirname, '../../../demo/demo_pbmc.fcs')

let c: McpClient
test.beforeEach(() => {
  c = new McpClient()
})
test.afterEach(() => c.close())

async function turnOn(page: Page | FrameLocator, access: 'Read only' | 'Read and edit') {
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: access, exact: true }).click()
}

async function connect(page: Page, access: 'Read only' | 'Read and edit' = 'Read and edit') {
  await page.goto('/')
  await turnOn(page, access)
  await page.getByLabel('Connection code').fill(await c.code())
  await expect(page.getByTestId('claude-chip')).toBeVisible({ timeout: 20_000 })
}

test('off by default; read only refuses changes; off disconnects', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Off', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(page.getByLabel('Connection code')).toHaveCount(0)

  await connect(page, 'Read only')
  await page.keyboard.press('Escape')
  const refused = await c.tool('import_files', { paths: [demo] })
  expect(refused.isError).toBe(true)
  expect(refused.text).toContain('Read and edit')
  expect((await c.json('get_project')).access).toBe('read only')
  expect((await c.json('list_projects'))[0].access).toBe('read only')

  await page.getByRole('button', { name: 'Off', exact: true }).click()
  await expect(page.getByTestId('claude-chip')).toHaveCount(0)
  const gone = await c.tool('get_project')
  expect(gone.isError).toBe(true)
})

test('a wrong code connects nothing', async ({ page }) => {
  await page.goto('/')
  await turnOn(page, 'Read and edit')
  await page.getByLabel('Connection code').fill('AAAAAA-AAAAAA-AAAAAA-AAAAAA')
  await expect(page.getByTestId('claude-status')).toContainText('does not match', {
    timeout: 20_000,
  })
  await expect(page.getByTestId('claude-chip')).toHaveCount(0)
})

test('gates, statistics, figures and files; undo stops at the user', async ({ page }) => {
  test.setTimeout(120_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await connect(page)
  const imported = await c.json('import_files', { paths: [demo] })
  expect(imported.imported[0]).toMatchObject({ name: 'demo_pbmc', events: 50_000 })

  // data units in, data units out
  const points = [
    [20_000, 1000],
    [200_000, 1000],
    [200_000, 100_000],
    [20_000, 60_000],
  ]
  await c.ok('create_gate', {
    name: 'Cells',
    shape: 'polygon',
    x: 'FSC-A',
    y: 'SSC-A',
    geometry: { points },
  })
  await c.ok('create_gate', {
    shape: 'quadrant',
    parent: 'Cells',
    x: 'CD3',
    y: 'CD4',
    geometry: { x: 1000, y: 1000 },
  })
  const { gates } = await c.json('get_gates', { sample: 'demo_pbmc' })
  expect(gates).toHaveLength(5)
  expect(gates[0].geometry.points).toEqual(points)
  const quad = Object.fromEntries(
    gates.slice(1).map((g: any) => [g.population.split('/').at(-1), g]),
  )
  // the names say where each quadrant is
  expect(quad['CD3+ CD4−'].geometry).toEqual({ x: [1000, null], y: [null, 1000] })
  expect(quad['CD3− CD4+'].geometry).toEqual({ x: [null, 1000], y: [1000, null] })
  expect(gates.slice(1).reduce((n: number, g: any) => n + g.count, 0)).toBe(gates[0].count)

  // the same numbers as the app shows
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByText(gates[0].count.toLocaleString('en-US')).first()).toBeVisible()

  const stats = await c.ok('get_statistics', {
    populations: ['/Cells/CD3+ CD4+'],
    parameters: ['CD3'],
    statistics: ['count', 'median'],
  })
  const [head, row] = stats.split('\n').map((l) => l.split('\t')) as [string[], string[]]
  expect(head).toEqual(['sample', 'population', 'count', 'median CD3'])
  expect(Number(row[2])).toBe(quad['CD3+ CD4+'].count)
  expect(Number(row[3])).toBeGreaterThan(1000)

  const plot = await c.tool('show_plot', { samples: ['demo_pbmc'], population: 'Cells' })
  expect(plot.isError).toBe(false)
  expect(plot.images[0]?.subarray(1, 4).toString()).toBe('PNG')
  expect(plot.images[0]?.length).toBeGreaterThan(20_000)

  const table = await c.ok('create_table', {
    name: 'Freq',
    columns: [{ population: '/Cells', statistic: 'percent_parent' }],
  })
  expect(table).toContain('79.66')
  await c.ok('export_file', { path: 'freq.csv', table: 'Freq' })
  expect(fs.readFileSync(path.join(c.home, 'freq.csv'), 'utf8')).toContain('demo_pbmc')
  const again = await c.tool('export_file', { path: 'freq.csv', table: 'Freq' })
  expect(again.isError).toBe(true)
  const odd = await c.tool('export_file', { path: 'freq.exe', table: 'Freq' })
  expect(odd.isError).toBe(true)

  // the user's own change is not Claude's to undo
  await c.ok('undo')
  await page.getByRole('button', { name: 'Workspace', exact: true }).click()
  await page.getByRole('button', { name: 'New group' }).click()
  await page.getByLabel('New group name').fill('Mine')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('option', { name: /Mine/ })).toBeVisible()
  expect(await c.ok('undo')).toContain("the user's own")
  await expect(page.getByRole('option', { name: /Mine/ })).toBeVisible()

  // wrong names say what there is
  const wrong = await c.tool('get_gates', { population: 'Cellz' })
  expect(wrong.isError).toBe(true)
  expect(wrong.text).toContain('/Cells')
  expect(errors).toEqual([])
})

test('an analysis reports progress and stops when it is cancelled', async ({ page }) => {
  test.setTimeout(120_000)
  await connect(page)
  await c.ok('import_files', { paths: [demo] })
  const args = { parameters: ['CD3', 'CD4', 'CD8', 'CD19'] }
  const id = c.nextId
  void c.tool('run_analysis', { ...args, method: 'tsne', max_events: 20_000 })
  await expect.poll(() => c.progress.length, { timeout: 60_000 }).toBeGreaterThan(0)
  c.send({ method: 'notifications/cancelled', params: { requestId: id } })
  // the next change waits for the cancelled one to let go
  expect(await c.ok('run_analysis', { ...args, method: 'kmeans', options: { k: 4 } })).toContain(
    'finished',
  )
  const { analysis_runs } = await c.json('get_project')
  expect(analysis_runs.filter((r: any) => r.status === 'ready')).toHaveLength(1)
})

test('with two projects in tabs, the call names one', async ({ page }) => {
  test.setTimeout(120_000)
  await page.addInitScript(() => localStorage.removeItem('flowstate.tabs.off'))
  await page.goto('/')
  const frame = (i: number) => page.frameLocator(`[data-testid="tab-frame"] >> nth=${i}`)
  await turnOn(frame(0), 'Read and edit')
  await frame(0)
    .getByLabel('Connection code')
    .fill(await c.code())
  await expect(frame(0).getByTestId('claude-chip')).toBeVisible({ timeout: 20_000 })
  await c.ok('import_files', { paths: [demo] })
  await page.getByTestId('tab-new').click()
  // the second tab follows the setting and the code by itself
  await expect.poll(async () => (await c.json('list_projects')).length, { timeout: 40_000 }).toBe(2)
  const unclear = await c.tool('get_project')
  expect(unclear.isError).toBe(true)
  const list = await c.json('list_projects')
  const full = list.find((p: any) => p.samples === 1)
  const project = await c.json('get_project', { project: full.project })
  expect(project.groups[0].samples[0].name).toBe('demo_pbmc')
})

test('desktop app: Connect adds FlowState to a Claude program', async ({ page }) => {
  // the desktop shell's side, played by the test; the engine falls back to the built-in one
  await page.addInitScript(() => {
    const clients = {
      desktop: { found: true, added: false },
      code: { found: false, added: false },
    }
    let failOnce = true
    const invoke = async (cmd: string, args: any) => {
      if (cmd === 'claude_setup')
        return { code: 'ABCDEF-GHJKMN-PQRSTU-VWXYZ2', exe: '/x/flowstate', clients }
      if (cmd === 'claude_add') {
        if (failOnce) {
          failOnce = false
          throw 'The settings file is not valid JSON'
        }
        clients.desktop = { found: true, added: args.add }
        return { ...clients }
      }
      throw new Error(`not in this test: ${cmd}`)
    }
    Object.assign(window, { __TAURI_INTERNALS__: { invoke, transformCallback: () => 0 } })
  })
  await page.goto('/')
  await turnOn(page, 'Read only')
  await expect(page.getByLabel('Connection code')).toHaveCount(0)
  const row = page.getByTestId('claude-desktop')
  await page.getByRole('button', { name: 'Connect Claude Desktop' }).click()
  await expect(row).toContainText('not valid JSON')
  await page.getByRole('button', { name: 'Connect Claude Desktop' }).click()
  await expect(row).toContainText('Quit Claude Desktop completely')
  await expect(page.getByRole('button', { name: 'Remove from Claude Desktop' })).toBeVisible()
  await expect(page.getByTestId('claude-code')).toContainText('Not found')
  await expect(page.getByRole('button', { name: 'Connect Claude Code' })).toBeDisabled()
  await row.scrollIntoViewIfNeeded()
  if (process.env.FS_SHOT) await page.screenshot({ path: process.env.FS_SHOT })
})
