import fs from 'node:fs'
import { chromium } from '@playwright/test'

const out = '../../demo/out'
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out + '/frames', { recursive: true })
const b = await chromium.launch()
const ctx = await b.newContext({
  viewport: { width: 1280, height: 760 },
  recordVideo: { dir: out, size: { width: 1280, height: 760 } },
})
const p = await ctx.newPage()
const errors = []
p.on('pageerror', (e) => errors.push(String(e)))
p.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
let n = 0
const shot = async (hold = 1) => {
  for (let i = 0; i < hold; i++)
    await p.screenshot({ path: `${out}/frames/${String(n++).padStart(3, '0')}.png` })
}
await p.goto('http://localhost:4173/')
await p
  .getByTestId('engine-status')
  .filter({ hasText: /engine v\d/ })
  .waitFor({ timeout: 30000 })
await shot(3)
await p.keyboard.press('Control+k')
await p.waitForTimeout(400)
await shot(2)
await p.keyboard.type('hello', { delay: 120 })
await shot(2)
await p.keyboard.press('Enter')
await p.waitForTimeout(500)
await shot(3)
await p.waitForTimeout(2500)
await p.locator('input[type=file]').setInputFiles('../../demo/demo_pbmc.fcs')
await p.waitForTimeout(1200)
await shot(4)
for (let i = 0; i < 2; i++) {
  await p.keyboard.press('Control+k')
  await p.waitForTimeout(250)
  await p.keyboard.type('theme', { delay: 90 })
  if (i) await shot(2)
  await p.keyboard.press('Enter')
  await p.waitForTimeout(500)
}
await shot(4)
for (const k of ['2', '3', '4', '5', '6', '1']) {
  await p.keyboard.press(k)
  await p.waitForTimeout(450)
  await shot(2)
}
console.log('rows:', await p.locator('.fs-table tbody tr').allInnerTexts())
await p.keyboard.press('Control+z')
await p.waitForTimeout(500)
await shot(2)
await p.keyboard.press('Control+Shift+z')
await p.waitForTimeout(500)
await shot(3)
console.log('console/page errors:', JSON.stringify(errors))
console.log('sample row:', await p.locator('.fs-table tbody tr').allInnerTexts())
await ctx.close()
await b.close()
