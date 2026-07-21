import { defineConfig } from 'vite'

import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import { nitro } from 'nitro/vite'

import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Build a Cloudflare Worker (SSR + static assets). Nitro generates
// .output/server/wrangler.json and the .wrangler/deploy/config.json redirect,
// so `wrangler deploy` from the repo root just works; name/compat live in the
// root wrangler.jsonc, which Nitro merges in.
//
// The cloudflare preset is applied only at build time. `vite dev` on the
// workerd (cloudflare-dev) emulation can't load React's CommonJS entry
// (`module is not defined`), so dev stays on Nitro's node emulation — the SSR
// shell is identical either way, and the real Worker is validated via
// `pnpm preview` / `wrangler dev` against the build.
export default defineConfig(({ command }) => ({
  resolve: { tsconfigPaths: true },
  plugins: [
    tailwindcss(),
    tanstackStart(),
    nitro(command === 'build' ? { preset: 'cloudflare-module' } : {}),
    viteReact(),
  ],
}))
