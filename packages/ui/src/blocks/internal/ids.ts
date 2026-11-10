import { useId } from "react";

/**
 * A stable DOM id that is safe in a URL hash and a CSS selector. `useId` output differs between
 * React versions (`:r1:`, `«r1»`), so strip it down; the SSR and client values stay identical.
 */
export function useDomId(prefix: string, override?: string): string {
  const generated = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return override ?? `${prefix}-${generated}`;
}
