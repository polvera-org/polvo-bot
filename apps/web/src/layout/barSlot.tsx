import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * The end of the shell's top bar, where the screen on stage puts its own controls (a chat's
 * status, its folder, its "…" menu). The shell holds the element; `null` on a phone, where there
 * is no top bar.
 */
export const BarSlot = createContext<HTMLElement | null>(null);

/** Renders its children at the end of the top bar. Nothing when there is no top bar. */
export function BarContext({ children }: { children: ReactNode }) {
  const slot = useContext(BarSlot);
  return slot ? createPortal(children, slot) : null;
}
