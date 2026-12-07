/**
 * Offline shell registration. Deliberately refuses to register inside the
 * Lovable editor preview, iframes and dev — offline behaviour is only real in
 * the published app, and a stale worker inside the editor breaks live reload.
 */

const SW_URL = "/sw.js";

/**
 * The native shell already ships every asset inside the APK, so a service
 * worker adds nothing there and its cache can outlive an app update. Capacitor
 * injects `window.Capacitor` only inside its webviews.
 */
function isNativeShell(): boolean {
  const capacitor = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } })
    .Capacitor;
  if (!capacitor) return false;
  try {
    return typeof capacitor.isNativePlatform === "function" ? capacitor.isNativePlatform() : true;
  } catch {
    return true;
  }
}

function isRefusedContext(): boolean {
  if (typeof window === "undefined") return true;
  if (!import.meta.env.PROD) return true;
  if (isNativeShell()) return true;
  if (window.top !== window.self) return true;
  const host = window.location.hostname;
  if (host.startsWith("id-preview--") || host.startsWith("preview--")) return true;
  if (host === "lovableproject.com" || host.endsWith(".lovableproject.com")) return true;
  if (host === "lovableproject-dev.com" || host.endsWith(".lovableproject-dev.com")) return true;
  if (host === "beta.lovable.dev" || host.endsWith(".beta.lovable.dev")) return true;
  if (
    new URLSearchParams(window.location.search).has("sw") &&
    new URLSearchParams(window.location.search).get("sw") === "off"
  )
    return true;
  return false;
}

async function unregisterMatching() {
  if (!("serviceWorker" in navigator)) return;
  const regs = await navigator.serviceWorker.getRegistrations();
  await Promise.allSettled(
    regs
      .filter((r) => (r.active?.scriptURL ?? r.installing?.scriptURL ?? "").endsWith(SW_URL))
      .map((r) => r.unregister()),
  );
}

let registrationStarted = false;

function registerWorker() {
  if (registrationStarted) return;
  registrationStarted = true;
  void navigator.serviceWorker.register(SW_URL, { scope: "/" }).catch(() => {
    // Allow a later attempt (e.g. after a transient network failure).
    registrationStarted = false;
    /* offline shell unavailable — bundled map data still works from cache */
  });
}

export function registerOfflineShell() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  if (isRefusedContext()) {
    void unregisterMatching();
    return;
  }
  // Called from a React effect, which usually runs after the document has
  // already reached "complete"; a "load" listener added at that point would
  // never fire, so the worker would never register. Register immediately then.
  if (document.readyState === "complete") {
    registerWorker();
    return;
  }
  window.addEventListener("load", registerWorker, { once: true });
}
