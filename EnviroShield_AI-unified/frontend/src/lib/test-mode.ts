export function isTestMode(): boolean {
  if (typeof window !== "undefined") {
    const params = new URLSearchParams(window.location.search);
    if (params.get("testMode") === "1") return true;
  }
  const env = (import.meta as ImportMeta & { env?: { MODE?: string } }).env;
  return env?.MODE === "test";
}
