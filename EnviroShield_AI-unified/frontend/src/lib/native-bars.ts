/**
 * Android system-bar appearance bridge.
 *
 * The Android build is edge-to-edge, so the web UI paints behind the status and
 * navigation bars. Which icon colour the system uses is a native window flag,
 * exposed by a tiny local Capacitor plugin (`SystemBarsPlugin`). In a browser
 * `registerPlugin` returns a proxy whose call rejects, so this is a no-op there.
 */

import { Capacitor, registerPlugin } from "@capacitor/core";

export interface SystemBarsPlugin {
  /** `dark: true` paints the bars for a dark UI (light icons). */
  setAppearance(options: { dark: boolean }): Promise<void>;
}

let plugin: SystemBarsPlugin | null = null;
let lastApplied: boolean | null = null;

/** Registered lazily so the server/prerender pass never touches the bridge. */
function getPlugin(): SystemBarsPlugin {
  plugin ??= registerPlugin<SystemBarsPlugin>("SystemBars");
  return plugin;
}

export async function syncSystemBars(dark: boolean): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  if (lastApplied === dark) return;
  lastApplied = dark;
  try {
    await getPlugin().setAppearance({ dark });
  } catch {
    // Older APK without the plugin: keep whatever the theme set.
  }
}
