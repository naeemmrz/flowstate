import fs from 'node:fs'
import { chromium } from '@playwright/test'

const out = '../../demo/tour'
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
const b = await chromium.launch()
const p = await (await b.newContext({ viewport: { width: 1440, height: 860 } })).newPage()
const errors = []
p.on('pageerror', (e) => errors.push(String(e)))
const shot = async (n) => {
  await p.waitForTimeout(700)
  await p.screenshot({ path: `${out}/${n}.png` })
}
await p.goto('http://localhost:4173/')
await p
  .getByTestId('engine-status')
  .filter({ hasText: /engine v\d/ })
  .waitFor({ timeout: 30000 })
await shot('01-empty')
await p.getByTestId('load-samples').click()
await p.waitForTimeout(2500)
await shot('02-workspace')
await p.getByRole('button', { name: 'Gating', exact: true }).click()
await shot('03-gating')
await p.getByRole('button', { name: 'Compensation & transforms' }).click()
await shot('04-comp')
await p.getByRole('button', { name: 'Table editor' }).click()
await shot('05-tables')
await p.getByRole('button', { name: 'Layout editor', exact: true }).click()
await shot('06-layout')
await p.getByRole('button', { name: 'Advanced analysis' }).click()
await shot('07-analysis')
await p.getByRole('button', { name: 'QC & CyTOF' }).click()
await shot('08-qc')
console.log('errors', JSON.stringify(errors))
await b.close()
