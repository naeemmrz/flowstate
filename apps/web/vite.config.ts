import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  base: process.env.VITE_BASE_PATH ?? '/',
  plugins: [react(), tailwindcss()],
  // No COOP/COEP: Safari rejects revalidated worker scripts under COEP, and nothing needs SharedArrayBuffer yet.
  // Wasm threads will use coi-serviceworker when they land.
  server: { fs: { allow: ['../..'] } },
  worker: { format: 'es' },
  build: { target: 'es2022', sourcemap: true },
  optimizeDeps: { exclude: ['@flowstate/engine'] },
})
