#!/usr/bin/env node
/**
 * Fails the build when the PWA output is not actually publishable.
 *
 * The original defect was silent: sw.js was generated into `dist/` with an empty
 * precache manifest, so offline support did not exist while the build passed.
 *
 * Checks:
 *   - .output/public/sw.js exists
 *   - it registers a non-empty precache manifest
 *   - the workbox runtime chunk exists and is imported by the worker
 *   - _shell.html is an actual precache ENTRY (navigateFallback depends on it)
 *   - every built JS/CSS asset is a precache entry
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = resolve(repoRoot, "frontend/.output/public");
const swPath = resolve(publicDir, "sw.js");
const shellName = "_shell.html";

const failures = [];
let precacheUrls = [];
let runtimeChunk = null;

if (!existsSync(swPath)) {
  failures.push(
    `${swPath} is missing. The service worker was not published to the served directory; check the VitePWA outDir in frontend/vite.config.ts.`,
  );
} else {
  const sw = readFileSync(swPath, "utf8");

  if (!sw.includes("precacheAndRoute")) {
    failures.push("sw.js never calls precacheAndRoute, so nothing is precached.");
  }

  // Parse real manifest entries, not incidental mentions of a filename.
  precacheUrls = [...sw.matchAll(/\{url:"([^"]+)"/g)].map((match) => match[1]);
  if (precacheUrls.length === 0) {
    failures.push(
      "sw.js has an empty precache manifest. The Workbox glob likely scanned the wrong directory.",
    );
  }

  if (!precacheUrls.includes(shellName)) {
    failures.push(
      `the precache manifest has no "${shellName}" entry, so navigateFallback would throw at install time.`,
    );
  }

  const runtimeChunks = readdirSync(publicDir).filter((name) => /^workbox-.*\.js$/.test(name));
  if (runtimeChunks.length === 0) {
    failures.push("no Workbox runtime chunk (workbox-*.js) was published next to sw.js.");
  } else {
    runtimeChunk = runtimeChunks.find((chunk) => sw.includes(chunk.replace(/\.js$/, ""))) ?? null;
    if (!runtimeChunk) {
      failures.push(
        `sw.js does not import the published Workbox runtime chunk (${runtimeChunks.join(", ")}).`,
      );
    }
  }

  const assetDir = resolve(publicDir, "assets");
  if (!existsSync(assetDir)) {
    failures.push(`${assetDir} is missing, so no client assets were published.`);
  } else {
    const assets = readdirSync(assetDir).filter((name) => /\.(js|css)$/.test(name));
    if (assets.length === 0) {
      failures.push("no built JS/CSS assets were found in the published assets directory.");
    }
    const missing = assets.filter((name) => !precacheUrls.includes(`assets/${name}`));
    if (missing.length > 0) {
      failures.push(`the precache manifest is missing production assets: ${missing.join(", ")}`);
    }
  }
}

if (failures.length > 0) {
  console.error("PWA output check failed:");
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(
  `PWA output OK: ${precacheUrls.length} precache entries, runtime chunk ${runtimeChunk}, shell ${shellName}.`,
);
console.log(`precached: ${precacheUrls.join(", ")}`);
