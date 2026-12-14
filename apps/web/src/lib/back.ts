import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router";

import { entryBehind } from "./navLedger";

/**
 * Back is "up": it goes to the screen's declared parent, never somewhere else the owner happened
 * to be, and never a push (a push is how two screens end up as each other's way out).
 *
 * - The parent is the entry right behind this one: pop (`navigate(-1)`), so the browser's back
 *   and the app's agree and the parent keeps its scroll.
 * - Anything else (or nothing: a deep link, a reload): replace this entry with the parent.
 *
 * Paths are compared without search or hash. The ledger is `navLedger.ts`.
 */
export function useGoBack(parent: string): () => void {
  const navigate = useNavigate();
  const { key } = useLocation();
  return useCallback(() => {
    const behind = entryBehind(key);
    if (behind !== null && behind === parent.split(/[?#]/)[0]) void navigate(-1);
    else void navigate(parent, { replace: true });
  }, [navigate, key, parent]);
}
