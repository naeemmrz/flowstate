import { readFileSync } from 'node:fs'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The desktop config carries the release version; the web build reports the same one.
const appVersion = (
  JSON.parse(
    readFileSync(new URL('../desktop/src-tauri/tauri.conf.json', import.meta.url), 'utf8'),
  ) as {
    version: string
  }
).version

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  base: process.env.VITE_BASE_PATH ?? '/',
  plugins: [react(), tailwindcss()],
  // No COOP/COEP: Safari rejects revalidated worker scripts under COEP, and nothing needs SharedArrayBuffer yet.
  // Wasm threads will use coi-serviceworker when they land.
  server: { fs: { allow: ['../..'] } },
  worker: { format: 'es' },
  // no source maps in the shipped build: they would carry the whole source, comments included
  build: { target: 'es2022', sourcemap: false },
  optimizeDeps: { exclude: ['@flowstate/engine'] },
})
