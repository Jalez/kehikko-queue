import { resolve } from 'node:path'

import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/**
 * Builds the fixture page `shoot.mjs` photographs (`.github/workflows/visual.yml`) with the module's own React,
 * Tailwind and theme, and none of its doors: the page is static, so nothing registers, listens or asks a host.
 *
 *   bunx vite build --config visual/vite.config.ts     # writes visual/out/
 */
export default defineConfig({
  root: import.meta.dirname,
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': resolve(import.meta.dirname, '..', 'src') } },
  build: { outDir: resolve(import.meta.dirname, 'out'), emptyOutDir: true },
})
