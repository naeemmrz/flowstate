import { readFileSync } from 'node:fs'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

// The desktop config carries the release version; the web build reports the same one.
const appVersion = (
  JSON.parse(
    readFileSync(new URL('../desktop/src-tauri/tauri.conf.json', import.meta.url), 'utf8'),
  ) as {
    version: string
  }
).version

/**
 * Content security policy of the built page (web and desktop: both load this index.html). The app
 * needs nothing from another origin, so script may come only from its own files: markup that got
 * into the page some other way (a figure built from a crafted project file, say) cannot run code,
 * and nothing can be fetched from or sent to a server. Allowed beyond the app's own files:
 * WebAssembly (the engine), a blob: worker (the Claude link's timer), data: and blob: images and
 * fonts (plots and figure export), the local Claude bridge, the desktop app's IPC, and GitHub's
 * API for the update check on the About page. Not applied by the dev server, whose hot reload
 * needs inline script.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self' data: blob: ipc: http://ipc.localhost https://api.github.com ${[0, 1, 2, 3, 4, 5].map((i) => `ws://127.0.0.1:${47615 + i}`).join(' ')}`,
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')
const csp = (): Plugin => ({
  name: 'flowstate-csp',
  apply: 'build',
  transformIndexHtml: (html) =>
    html.replace(
      '<meta charset="UTF-8" />',
      `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`,
    ),
})

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  base: process.env.VITE_BASE_PATH ?? '/',
  plugins: [react(), tailwindcss(), csp()],
  // No COOP/COEP: Safari rejects revalidated worker scripts under COEP, and nothing needs SharedArrayBuffer yet.
  // Wasm threads will use coi-serviceworker when they land.
  server: { fs: { allow: ['../..'] } },
  worker: { format: 'es' },
  // no source maps in the shipped build: they would carry the whole source, comments included
  build: { target: 'es2022', sourcemap: false },
  optimizeDeps: { exclude: ['@flowstate/engine'] },
})
