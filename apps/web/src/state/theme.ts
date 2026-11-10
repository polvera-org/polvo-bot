import { setTheme, type ThemeMode } from "@polvo/ui";
import { useSyncExternalStore } from "react";

const KEY = "polvo.theme";
const listeners = new Set<() => void>();

function readStored(): ThemeMode {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "light" || v === "dark" || v === "system") return v;
  } catch {
    /* storage unavailable */
  }
  return "system";
}

let current: ThemeMode = readStored();

export function getStoredTheme(): ThemeMode {
  return current;
}

/** Apply + persist (best effort). Every theme control reads the same store, so they stay in sync. */
export function applyTheme(mode: ThemeMode): void {
  current = mode;
  setTheme(mode);
  try {
    localStorage.setItem(KEY, mode);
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
