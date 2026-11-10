import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router";

/** Marks a history entry that has nothing useful behind it (see `useGoBack`). */
interface BackState {
  noHistory?: boolean;
}

/**
 * Back, the way a phone app does it: return to where you came from. When there is nowhere to
 * return to (the screen was opened from a link or after a reload), go to the screen's parent.
 */
export function useGoBack(parent: string): () => void {
  const navigate = useNavigate();
  const location = useLocation();
  const state = location.state as BackState | null;
  // React Router gives the first entry of a visit the key "default". An entry we put in its place
  // (below) is just as much a dead end, so it carries a mark.
  const deadEnd = location.key === "default" || state?.noHistory === true;
  return useCallback(() => {
    if (deadEnd) void navigate(parent, { replace: true, state: { noHistory: true } });
    else void navigate(-1);
  }, [navigate, deadEnd, parent]);
}
