import { useEffect, type ReactNode } from "react";

export type ThemeMode = "light" | "dark" | "system";

const OVERRIDE_STYLE_ID = "polvo-theme-overrides";

/** Force light/dark via `data-theme` on <html>; "system" removes it (follows the OS). */
export function setTheme(mode: ThemeMode, root: HTMLElement = document.documentElement): void {
  if (mode === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", mode);
}

/**
 * Inject user override CSS at runtime into one managed <style id="polvo-theme-overrides">.
 * The tag is unlayered, so it beats all @polvo/ui rules without !important.
 * Pass an empty string to remove it. Returns a cleanup fn.
 */
export function applyThemeOverrides(css: string, doc: Document = document): () => void {
  let el = doc.getElementById(OVERRIDE_STYLE_ID);
  if (!css) {
    el?.remove();
    return () => undefined;
  }
  if (!el) {
    el = doc.createElement("style");
    el.id = OVERRIDE_STYLE_ID;
    doc.head.appendChild(el);
  }
  el.textContent = css;
  return () => doc.getElementById(OVERRIDE_STYLE_ID)?.remove();
}

export interface ThemeProviderProps {
  mode?: ThemeMode;
  /** Raw override CSS text (e.g. a user's theme file). */
  overrides?: string;
  children?: ReactNode;
}

/** Applies mode + overrides to the document. Renders children untouched (no wrapper element). */
export function ThemeProvider({ mode = "system", overrides = "", children }: ThemeProviderProps) {
  useEffect(() => {
    setTheme(mode);
  }, [mode]);
  useEffect(() => applyThemeOverrides(overrides), [overrides]);
  return <>{children}</>;
}
