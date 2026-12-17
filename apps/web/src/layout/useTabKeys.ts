import { useEffect, useLayoutEffect, useRef } from "react";

import { useStage } from "./panes/useStage";

/** Something modal is open: a dialog, a sheet, a menu or a list of choices takes the keys. */
const somethingOpen = () =>
  document.querySelector(
    '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
  ) !== null;

/**
 * The open chats from the keyboard (docs/plans/chat-shell.design.md, section 3), handled once at
 * the shell, on `event.code` with Alt alone, so they work with the caret in the message box:
 *
 * - Alt+. next tab, Alt+, previous tab, wrapping. With no tab selected, Alt+. or Alt+, goes back
 *   to the chat looked at last.
 * - Alt+W closes the selected tab.
 *
 * Alt+N for the "New chat" menu is left out: on a Mac, Option+N is a dead key (it starts a "˜")
 * and cancelling its keydown is not known to stop that in every browser. Untested on real
 * browsers and keyboard layouts; on macOS Option+key would type a character, which
 * `preventDefault()` on keydown stops.
 */
export function useTabKeys(): void {
  const { tabs, activeTab, selectTab, closeTab } = useStage();
  const active = activeTab?.id ?? null;
  const latest = useRef({ tabs, active, selectTab, closeTab });
  // Updated in the commit, not after paint: a key pressed as soon as a new screen shows must see
  // that screen's chat (or none), not the one before, or Alt+. steps from a chat no longer shown.
  useLayoutEffect(() => {
    latest.current = { tabs, active, selectTab, closeTab };
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing) return;
      if (e.code !== "Period" && e.code !== "Comma" && e.code !== "KeyW") return;
      if (somethingOpen()) return;
      const { tabs, active, selectTab, closeTab } = latest.current;
      const at = tabs.findIndex((t) => t.id === active);
      if (e.code === "KeyW") {
        if (at < 0) return;
        e.preventDefault();
        closeTab(tabs[at]!.id);
        return;
      }
      if (tabs.length === 0) return;
      e.preventDefault();
      const next =
        at < 0
          ? tabs.reduce((a, b) => (b.at > a.at ? b : a))
          : tabs[(at + (e.code === "Period" ? 1 : -1) + tabs.length) % tabs.length]!;
      selectTab(next.id);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
}
