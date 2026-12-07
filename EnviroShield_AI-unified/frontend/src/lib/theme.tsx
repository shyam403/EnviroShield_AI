/**
 * Application theme provider.
 *
 * One source of truth for the whole UI:
 *   - `mode` is what the user picked (persisted in localStorage)
 *   - `resolved` is what is actually painted right now
 *
 * "system" follows `prefers-color-scheme` live, including changes made while
 * the app is open. Manual light/dark choices always win over the system.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { syncSystemBars } from "./native-bars";

export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "enviroshield_theme";

export const THEME_MODE_LABEL: Record<ThemeMode, string> = {
  light: "Light",
  dark: "Dark",
  system: "System",
};

const DARK_QUERY = "(prefers-color-scheme: dark)";
const THEME_COLOR: Record<ResolvedTheme, string> = {
  light: "#f7fafb",
  dark: "#070c12",
};

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === "light" || value === "dark" || value === "system";
}

export function readStoredThemeMode(): ThemeMode {
  if (typeof window === "undefined") return "system";
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (isThemeMode(stored)) return stored;
  } catch {
    // localStorage can be unavailable in private/embedded contexts.
  }
  return "system";
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode !== "system") return mode;
  if (typeof window === "undefined" || !window.matchMedia) return "dark";
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

/**
 * Paints a resolved theme onto the document. Called by the provider and by the
 * pre-paint bootstrap script in the document head, so the first frame already
 * matches the stored preference (no flash of the wrong theme).
 */
function applyResolvedTheme(resolved: ResolvedTheme) {
  const root = document.documentElement;
  root.classList.toggle("dark", resolved === "dark");
  root.style.colorScheme = resolved;

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", THEME_COLOR[resolved]);

  // Keep the Android system bars readable over the web header/footer.
  void syncSystemBars(resolved === "dark");
}

interface ThemeContextValue {
  mode: ThemeMode;
  resolved: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  mode: "system",
  resolved: "dark",
  setMode: () => {},
});

/** Runs before first paint; keep it dependency-free and tiny. */
export const THEME_INIT_SCRIPT = `(function(){try{var k=${JSON.stringify(THEME_STORAGE_KEY)};var m=localStorage.getItem(k);if(m!=="light"&&m!=="dark"&&m!=="system"){m="system";}var d=m==="dark"||(m==="system"&&window.matchMedia&&window.matchMedia("${DARK_QUERY}").matches);var e=document.documentElement;e.classList.toggle("dark",d);e.style.colorScheme=d?"dark":"light";var t=document.querySelector('meta[name="theme-color"]');if(t){t.setAttribute("content",d?"${THEME_COLOR.dark}":"${THEME_COLOR.light}");}}catch(e){}})();`;

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(() => readStoredThemeMode());
  const [systemDark, setSystemDark] = useState<boolean>(() => {
    if (typeof window === "undefined" || !window.matchMedia) return true;
    return window.matchMedia(DARK_QUERY).matches;
  });
  const firstRun = useRef(true);
  const transitionTimer = useRef<number | undefined>(undefined);

  const resolved: ResolvedTheme = mode === "system" ? (systemDark ? "dark" : "light") : mode;

  // Track the OS appearance so "system" reacts without a reload.
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia(DARK_QUERY);
    const sync = () => setSystemDark(query.matches);
    sync();
    query.addEventListener("change", sync);
    // Some Android WebViews do not deliver the media-query event while the app
    // is backgrounded, so re-read the OS preference when it comes back.
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("focus", sync);
    return () => {
      query.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("focus", sync);
    };
  }, []);

  // `resolved` is enough to repaint everything, but re-run on mode changes too
  // so a system-mode preference change re-applies the native bar appearance.
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      applyResolvedTheme(resolved);
      return;
    }
    const root = document.documentElement;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches !== true) {
      root.classList.add("theme-switching");
      window.clearTimeout(transitionTimer.current);
      transitionTimer.current = window.setTimeout(
        () => root.classList.remove("theme-switching"),
        240,
      );
    }
    applyResolvedTheme(resolved);
  }, [resolved, mode]);

  useEffect(() => () => window.clearTimeout(transitionTimer.current), []);

  const setMode = useCallback((next: ThemeMode) => {
    setModeState(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Persistence is best-effort; the in-memory mode still applies.
    }
  }, []);

  const value = useMemo(() => ({ mode, resolved, setMode }), [mode, resolved, setMode]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  return useContext(ThemeContext);
}
