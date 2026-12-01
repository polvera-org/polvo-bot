import { useEffect, useLayoutEffect, useRef } from "react";

import { useOpenChats } from "./useTabThreads";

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
  const { chats, active, select, close } = useOpenChats();
  const latest = useRef({ chats, active, select, close });
  // Updated in the commit, not after paint: a key pressed as soon as a new screen shows must see
  // that screen's chat (or none), not the one before, or Alt+. steps from a chat no longer shown.
  useLayoutEffect(() => {
    latest.current = { chats, active, select, close };
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing) return;
      if (e.code !== "Period" && e.code !== "Comma" && e.code !== "KeyW") return;
      if (somethingOpen()) return;
      const { chats, active, select, close } = latest.current;
      const at = chats.findIndex((c) => c.id === active);
      if (e.code === "KeyW") {
        if (at < 0) return;
        e.preventDefault();
        close(chats[at]!.id);
        return;
      }
      if (chats.length === 0) return;
      e.preventDefault();
      const next =
        at < 0
          ? chats.reduce((a, b) => (b.at > a.at ? b : a))
          : chats[(at + (e.code === "Period" ? 1 : -1) + chats.length) % chats.length]!;
      select(next.id);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
}
