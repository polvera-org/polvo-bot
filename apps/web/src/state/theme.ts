import { setTheme, type ThemeMode } from "@polvo/ui";
import { useSyncExternalStore } from "react";

const KEY = "polvo.theme";
/** Set once the owner picks a theme by hand. Before direction A the app stored "system" on every
    start, so a stored "system" without this mark is the old default, not a choice. */
const PICKED_KEY = "polvo.theme.picked";
const listeners = new Set<() => void>();

/** Light is the app's look (direction A). Dark and "same as the device" are the owner's to pick. */
export const DEFAULT_THEME: ThemeMode = "light";

function readStored(): ThemeMode {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "light" || v === "dark") return v;
    if (v === "system" && localStorage.getItem(PICKED_KEY) === "1") return v;
  } catch {
    /* storage unavailable */
  }
  return DEFAULT_THEME;
}

let current: ThemeMode = readStored();

export function getStoredTheme(): ThemeMode {
  return current;
}

/**
 * The browser's own chrome (the phone's status bar, an installed app's title bar) takes its colour
 * from `<meta name="theme-color">`, which index.html keys to the device's light or dark setting.
 * With a theme forced, both follow the page instead; with "system" they go back to their own.
 */
function syncChromeColor(mode: ThemeMode): void {
  if (typeof document === "undefined") return;
  const page =
    mode === "system"
      ? ""
      : getComputedStyle(document.documentElement).getPropertyValue("--polvo-bg").trim();
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => {
    meta.dataset.own ??= meta.content;
    meta.content = page || meta.dataset.own;
  });
}

function show(mode: ThemeMode): void {
  current = mode;
  setTheme(mode);
  syncChromeColor(mode);
}

/** Show the stored theme (light until the owner picks another). Call once, before the first paint. */
export function initTheme(): void {
  show(current);
}

/** The owner picked a theme: apply + persist (best effort). Every theme control reads the same
    store, so they stay in sync. */
export function applyTheme(mode: ThemeMode): void {
  show(mode);
  try {
    localStorage.setItem(KEY, mode);
    localStorage.setItem(PICKED_KEY, "1");
  } catch {
    /* storage unavailable */
  }
  listeners.forEach((l) => l());
}

/** The theme actually shown: `system` resolves through the OS preference. */
export function resolvedTheme(mode: ThemeMode = current): "light" | "dark" {
  if (mode !== "system") return mode;
  const dark =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  return dark ? "dark" : "light";
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useTheme(): ThemeMode {
  return useSyncExternalStore(subscribe, getStoredTheme, getStoredTheme);
}
