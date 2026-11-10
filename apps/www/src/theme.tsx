import { SegmentedControl, type ThemeMode } from "@polvo/ui";
import { useCallback, useEffect, useState } from "react";

const STORAGE_KEY = "polvo-www-theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";
const MOTION_QUERY = "(prefers-reduced-motion: reduce)";

const OPTIONS = [
  { value: "system", label: "Auto" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const;

function matches(query: string): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(query).matches;
}

/** The visitor's saved choice. Anything else, or blocked storage, means "follow the system". */
export function readStoredMode(): ThemeMode {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // private windows and blocked site data: the system setting is the answer
  }
  return "system";
}

function storeMode(mode: ThemeMode): void {
  try {
    if (mode === "system") window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // the choice still holds for this visit
  }
}

export function prefersReducedMotion(): boolean {
  return matches(MOTION_QUERY);
}

export interface ThemeState {
  /** What the visitor picked. `system` until they pick. */
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  /** What is on screen right now, for art that cannot read CSS tokens (the canvas character). */
  resolved: "light" | "dark";
}

export function useThemeMode(): ThemeState {
  const [mode, setModeState] = useState<ThemeMode>(readStoredMode);
  const [systemDark, setSystemDark] = useState(() => matches(DARK_QUERY));

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(DARK_QUERY);
    const onChange = () => setSystemDark(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  const setMode = useCallback((next: ThemeMode) => {
    setModeState(next);
    storeMode(next);
  }, []);

  const resolved = mode === "system" ? (systemDark ? "dark" : "light") : mode;
  return { mode, setMode, resolved };
}

export interface ThemeToggleProps {
  mode: ThemeMode;
  onChange: (mode: ThemeMode) => void;
}

/** Auto follows the system setting; Light and Dark pin the page. */
export function ThemeToggle({ mode, onChange }: ThemeToggleProps) {
  return (
    <SegmentedControl
      aria-label="Theme"
      size="sm"
      options={OPTIONS}
      value={mode}
      onValueChange={(next) => {
        if (next === "system" || next === "light" || next === "dark") onChange(next);
      }}
    />
  );
}
