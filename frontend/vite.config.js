import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { localePlugin } from './scripts/vite-locale-plugin.mjs'

// API_PORT (shell env, not .env) lets the dev server proxy to a backend that is
// not on 8000, e.g. the parallel test instance on 8010.
const apiPort = process.env.API_PORT || '8000'

export default defineConfig({
  plugins: [react(), localePlugin()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      // An object keeps the browser's Host; the string form makes vite set changeOrigin, and the backend's
      // origin guard would then see Host localhost:8000 with Origin localhost:5173 and answer 403.
      '/api': { target: `http://localhost:${apiPort}`, changeOrigin: false },
      '/ws': { target: `ws://localhost:${apiPort}`, ws: true },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    // Node 25+ ships Web Storage on by default (opt-out via --no-experimental-webstorage);
    // Vitest's jsdom key-copy allowlist (getWindowKeys) does not include localStorage/
    // sessionStorage, so it refuses to overwrite Node's already-present-but-broken global
    // with jsdom's working one. Fixed upstream only in Vitest 5 (beta, breaking) — see
    // vitest-dev/vitest#10867 and rejected 4.x backport #10873. Safe to remove once this
    // repo is on Vitest 5+. Guarded by major version because Node <25 has Web Storage off
    // by default and therefore does not need the flag; whether older versions would also
    // reject it as unknown was not verified (no Node <25 available here), so the guard
    // keeps the flag off where it has no purpose either way.
    execArgv:
      Number(process.versions.node.split('.')[0]) >= 25
        ? ['--no-experimental-webstorage']
        : [],
  },
})
