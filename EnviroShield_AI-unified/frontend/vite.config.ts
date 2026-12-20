// @lovable.dev/vite-tanstack-config already includes:
// - TanStack devtools
// - tanstackStart
// - viteReact
// - tailwindcss
// - tsConfigPaths
// - nitro
// - VITE_* env injection
// - @ path alias
// - React/TanStack dedupe
// - error logger plugins
// - sandbox detection
//
// Do NOT add those plugins manually.

import { defineConfig } from "@lovable.dev/vite-tanstack-config";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  tanstackStart: {
    spa: {
      enabled: true,
    },

    server: {
      entry: "server",
    },
  },

  vite: {
    plugins: [
      VitePWA({
        strategies: "generateSW",
        registerType: "autoUpdate",
        injectRegister: null,
        filename: "sw.js",
        manifest: false,

        // TanStack Start publishes the served client tree to .output/public (see
        // capacitor.config.ts webDir and nitro.json publicDir). Vite's own
        // build.outDir is not that directory, so point the worker at the
        // published tree explicitly instead of the default `dist`.
        outDir: ".output/public",

        devOptions: {
          enabled: false,
        },

        workbox: {
          // Must match outDir above, otherwise the precache manifest globs an
          // empty directory and is silently emitted empty.
          globDirectory: ".output/public",
          maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,

          globPatterns: ["**/*.{js,css,html,png,jpg,svg,ico,webmanifest,woff2}"],

          // The SPA shell is emitted after Workbox runs its glob, so it must be
          // added explicitly: navigateFallback needs it in the precache manifest,
          // otherwise createHandlerBoundToURL throws while the worker installs.
          additionalManifestEntries: [{ url: "_shell.html", revision: null }],

          // index.html is only created after `vite build` returns (see the build
          // script), so the shell that exists at generation time is _shell.html.
          navigateFallback: "/_shell.html",

          navigateFallbackDenylist: [/^\/~oauth/, /^\/api\//],

          runtimeCaching: [
            {
              urlPattern: ({ request, sameOrigin }) => sameOrigin && request.mode === "navigate",

              handler: "NetworkFirst",

              options: {
                cacheName: "floodsafe-pages",
                networkTimeoutSeconds: 4,
              },
            },

            {
              urlPattern: ({ sameOrigin, url }) => sameOrigin && /\/assets\//.test(url.pathname),

              handler: "CacheFirst",

              options: {
                cacheName: "floodsafe-assets",
              },
            },
          ],
        },
      }),
    ],
  },
});
