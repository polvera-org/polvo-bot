import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";

const QUERY = "(prefers-reduced-motion: reduce)";

const canAsk = (): boolean =>
  typeof window !== "undefined" && typeof window.matchMedia === "function";

function subscribe(onChange: () => void): () => void {
  if (!canAsk()) return () => undefined;
  const query = window.matchMedia(QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** True when the system asks for less motion. Follows the setting while the page is open. */
export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => canAsk() && window.matchMedia(QUERY).matches,
    () => false,
  );
}

const PolvoMotionContext = createContext<boolean | null>(null);

export interface PolvoMotionProps {
  /** true: characters blink, breathe and sway. false: every state is one still pose. */
  motion: boolean;
  children?: ReactNode;
}

/**
 * Switches motion for every `PolvoCharacter` inside it (a "Pause motion" control). Without one,
 * characters follow the system's "reduce motion" setting.
 */
export function PolvoMotion({ motion, children }: PolvoMotionProps) {
  return <PolvoMotionContext.Provider value={motion}>{children}</PolvoMotionContext.Provider>;
}

/** Whether characters here may move: the nearest `PolvoMotion`, else the system setting. */
export function usePolvoMotion(): boolean {
  const set = useContext(PolvoMotionContext);
  const reduced = usePrefersReducedMotion();
  return set ?? !reduced;
}
