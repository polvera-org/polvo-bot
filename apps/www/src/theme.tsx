import { SegmentedControl } from "@polvo/ui";
import { useCallback, useState } from "react";

import { CONTROLS } from "./content";

/** Same key as the pre-paint script in index.html. */
const STORAGE_KEY = "polvo-www-theme";
const MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/** Light is the default whatever the system says; dark is a second theme the visitor picks. */
export type PageTheme = "light" | "dark";

const OPTIONS = [
  { value: "light", label: CONTROLS.light },
  { value: "dark", label: CONTROLS.dark },
] as const;

/** The visitor's saved choice. Anything else, or blocked storage, means light. */
export function readStoredTheme(): PageTheme {
  try {
    if (window.localStorage.getItem(STORAGE_KEY) === "dark") return "dark";
  } catch {
    // private windows and blocked site data: light is the answer
  }
  return "light";
}

function storeTheme(theme: PageTheme): void {
  try {
    if (theme === "light") window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // the choice still holds for this visit
  }
}

export function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(MOTION_QUERY).matches;
}

export interface ThemeState {
  theme: PageTheme;
  setTheme: (theme: PageTheme) => void;
}

export function usePageTheme(): ThemeState {
  const [theme, setThemeState] = useState<PageTheme>(readStoredTheme);
  const setTheme = useCallback((next: PageTheme) => {
    setThemeState(next);
    storeTheme(next);
  }, []);
  return { theme, setTheme };
}

export interface ThemeToggleProps {
  theme: PageTheme;
  onChange: (theme: PageTheme) => void;
}

export function ThemeToggle({ theme, onChange }: ThemeToggleProps) {
  return (
    <SegmentedControl
      aria-label={CONTROLS.theme}
      size="sm"
      options={OPTIONS}
      value={theme}
      onValueChange={(next) => {
        if (next === "light" || next === "dark") onChange(next);
      }}
    />
  );
}
