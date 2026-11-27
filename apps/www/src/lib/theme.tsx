import { IconButton } from "@polvo/ui";
import { useCallback, useState } from "react";

import { CONTROLS } from "../content";
import { Icon } from "./icons";

/** Same key as the pre-paint script in index.html. */
const STORAGE_KEY = "polvo-www-theme";
const MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/** Light is the default whatever the system says; dark is a second theme the visitor picks. */
export type PageTheme = "light" | "dark";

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

/**
 * One icon button. It shows where a press takes you: the moon in the light theme, the sun in the
 * dark one. Its name says the same in words.
 */
export function ThemeToggle({ theme, onChange }: ThemeToggleProps) {
  const dark = theme === "dark";
  return (
    <IconButton
      size="sm"
      aria-label={dark ? CONTROLS.toLight : CONTROLS.toDark}
      icon={<Icon name={dark ? "sun" : "moon"} size={18} />}
      onClick={() => onChange(dark ? "light" : "dark")}
    />
  );
}
