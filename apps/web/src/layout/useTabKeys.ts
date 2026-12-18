import { useEffect, useLayoutEffect, useRef } from "react";

import { useViewport, type Viewport } from "../lib/viewport";
import type { Dir } from "./panes/geometry";
import { isDragging } from "./panes/dragState";
import { requestRename } from "./panes/PaneMenu";
import { useStage, type Stage } from "./panes/useStage";
import { zoomOf } from "./panes/zoom";

/**
 * Something modal is open, or a drag is in flight (a tab, a pane or a sidebar item, `isDragging`):
 * a dialog, a sheet, a menu or a list of choices takes the keys, and a drag is not to be moved
 * under the pointer by a key.
 */
const somethingOpen = () =>
  isDragging() ||
  document.querySelector(
    '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
  ) !== null;

/** Focus and swap keys: arrows and the vi letters (Alt+Shift keeps the arrows only). */
const FOCUS_KEYS: Readonly<Record<string, Dir>> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
  KeyH: "left",
  KeyL: "right",
  KeyK: "up",
  KeyJ: "down",
};
const SWAP_KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];

/** Alt+1 to Alt+9: the index of the tab it goes to, else -1. */
const digitIndex = (code: string): number => (/^Digit[1-9]$/.test(code) ? Number(code[5]) - 1 : -1);

/**
 * The keys for the tabs and the panes (docs/plans/multiplexing-blueprint.md, section 2.10), handled
 * once at the shell, on `event.code` with Alt alone (Alt+Shift for a swap), so they work with the
 * caret in the message box. Never with a dialog, sheet, menu or list open, nor on a phone (no
 * strip, one pane at a time).
 *
 * - Alt+. next tab, Alt+, previous tab, wrapping. With no tab selected, Alt+. or Alt+, goes back
 *   to the chat looked at last. Alt+1 to Alt+9 go to that tab (the ninth tab, not the last).
 * - Alt+arrows or Alt+H/J/K/L focus the pane in that direction, Alt+Shift+arrows swap the active
 *   pane with it (the focus follows). Groups only: in a plain tab the keys keep their browser
 *   meaning (Alt+Left is Back).
 * - Alt+\ splits right, Alt+- below: an empty pane beside the active one. Desktop only (a tablet
 *   shows the phone's pairs and never splits).
 * - Alt+F zooms the active pane of a group, or shows all; Escape leaves a zoom when nothing else
 *   took the key. Alt+R renames a group in the strip, as F2 does.
 * - Alt+W closes the active pane; in a plain tab, the tab.
 *
 * Alt+N for the "New chat" menu is left out: on a Mac, Option+N is a dead key (it starts a "˜")
 * and cancelling its keydown is not known to stop that in every browser. Untested on real
 * browsers and keyboard layouts; on macOS Option+key would type a character, which
 * `preventDefault()` on keydown stops.
 *
 * Ignored while a drag is in flight (`isDragging`), as while a dialog or a menu is open.
 */
export function useTabKeys(): void {
  const stage = useStage();
  const viewport = useViewport();
  const latest = useRef({ stage, viewport });
  // Updated in the commit, not after paint: a key pressed as soon as a new screen shows must see
  // that screen's chat (or none), not the one before, or Alt+. steps from a chat no longer shown.
  useLayoutEffect(() => {
    latest.current = { stage, viewport };
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.ctrlKey || e.metaKey) return;
      const { stage, viewport } = latest.current;
      if (viewport === "phone") return;
      if (!e.altKey) leaveZoom(e, stage);
      else if (!somethingOpen()) altKey(e, stage, viewport);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
}

/** Escape leaves a zoom, when nothing else (a menu, a field's own Escape) took the key. */
function leaveZoom(e: KeyboardEvent, stage: Stage): void {
  if (e.code !== "Escape" || e.shiftKey || e.defaultPrevented) return;
  if (e.target instanceof HTMLInputElement || somethingOpen()) return;
  const tab = stage.activeTab;
  if (tab && tab.group && zoomOf(tab.id) !== null) stage.toggleZoom();
}

/** The most the caret waits for a move that was asked for to show (a lazy screen can take a second). */
const FOLLOW_CAP_MS = 3000;
/** Quiet time after the active pane changed before the caret goes there (a second key may follow). */
const FOLLOW_SETTLE_MS = 80;

/** After the last key, the follow stays on this long: its move may still be on its way. */
const FOLLOW_KEY_WINDOW_MS = 600;

/** When the last key that asked for a follow was pressed. */
let lastKeyAt = 0;

/** The key's caret follow still waiting, if any: a newer key takes it over, keeping its start. */
let following: { from: string | null; stop: () => void } | null = null;

const activeLeaf = () => document.querySelector(".pane--active")?.getAttribute("data-leaf") ?? null;

function focusPaneBox(pane: Element | null): void {
  if (!pane || pane.contains(document.activeElement)) return;
  const target =
    pane.querySelector<HTMLElement>('textarea, input:not([type="hidden"])') ??
    pane.querySelector<HTMLElement>(".pane__title");
  target?.focus({ preventScroll: true });
}

/**
 * Puts the keyboard in the active pane once the move has landed (its message box, else its title),
 * as a click does: the caret that sent the key must not stay in the pane left behind. The active
 * pane comes from the address, which a key changes a moment later (a navigation, not a frame), so
 * this does not count time: it waits for `.pane--active` to differ from the pane that was active
 * at the key, lets the moves settle, then focuses it. A key that moves nothing (an edge, a zoom
 * of the same pane) focuses the active pane after the cap, only if the caret is not already in it.
 */
function focusActivePane(): void {
  const from = following ? following.from : activeLeaf();
  following?.stop();
  lastKeyAt = Date.now();
  let settle: ReturnType<typeof setTimeout> | undefined;
  let end: ReturnType<typeof setTimeout> | undefined;
  // The caret goes to the active pane at each quiet moment, but the follow lives on until the
  // window after the last key has passed: a first move that lands early must not end it while a
  // newer key's move is still expected (it would then land with nobody to take the caret there).
  const land = () => {
    focusPaneBox(document.querySelector(".pane--active"));
    end = setTimeout(stop, Math.max(0, lastKeyAt + FOLLOW_KEY_WINDOW_MS - Date.now()));
  };
  const check = () => {
    if (activeLeaf() === from) return;
    clearTimeout(settle);
    clearTimeout(end);
    settle = setTimeout(land, FOLLOW_SETTLE_MS);
  };
  const observer = new MutationObserver(check);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["class", "data-leaf"],
  });
  const cap = setTimeout(() => {
    stop();
    focusPaneBox(document.querySelector(".pane--active"));
  }, FOLLOW_CAP_MS);
  const entry = {
    from,
    stop: () => {
      observer.disconnect();
      document.removeEventListener("pointerdown", entry.stop, true);
      document.removeEventListener("focusin", leaves, true);
      clearTimeout(cap);
      clearTimeout(settle);
      clearTimeout(end);
      if (following === entry) following = null;
    },
  };
  following = entry;
  // The owner took the pointer: where they click is where the caret goes, not where the key went.
  document.addEventListener("pointerdown", entry.stop, true);
  // The same when the keyboard took the caret out of the panes (a button, the search field).
  const leaves = (e: FocusEvent) => {
    if (!(e.target instanceof Element) || !e.target.closest("[data-leaf]")) entry.stop();
  };
  document.addEventListener("focusin", leaves, true);
  const stop = entry.stop;
  check();
}

/** A key with Alt held (and Shift for a swap), with nothing modal open. */
function altKey(e: KeyboardEvent, stage: Stage, viewport: Viewport): void {
  const { tabs, activeTab } = stage;
  const group = activeTab?.group === true;
  const handled = () => e.preventDefault();

  if (e.shiftKey) {
    const dir = SWAP_KEYS.includes(e.code) ? FOCUS_KEYS[e.code] : undefined;
    if (dir && group) {
      handled();
      stage.swapWithNeighbour(dir);
      focusActivePane();
    }
    return;
  }
  const dir = FOCUS_KEYS[e.code];
  if (dir) {
    if (!group) return;
    handled();
    stage.focusNeighbour(dir);
    focusActivePane();
    return;
  }
  const digit = digitIndex(e.code);
  if (digit >= 0) {
    const tab = tabs[digit];
    if (!tab) return;
    handled();
    stage.selectTab(tab.id);
    return;
  }
  otherKey(e, stage, viewport, handled);
}

/** The Alt keys that are not a direction or a number. */
function otherKey(e: KeyboardEvent, stage: Stage, viewport: Viewport, handled: () => void): void {
  const { activeTab, activeLeafId } = stage;
  const group = activeTab?.group === true;
  switch (e.code) {
    case "Backslash":
    case "Minus":
      if (viewport !== "desktop" || activeTab === null || activeLeafId === null) return;
      handled();
      stage.split(e.code === "Backslash" ? "row" : "col");
      focusActivePane();
      return;
    case "KeyF":
      if (!group) return;
      handled();
      stage.toggleZoom();
      focusActivePane();
      return;
    case "KeyR":
      if (!activeTab || !group) return;
      handled();
      requestRename(activeTab.id);
      return;
    case "KeyW":
      if (activeTab === null) return;
      handled();
      stage.closePane();
      return;
    case "Period":
    case "Comma":
      step(stage, e.code === "Period" ? 1 : -1, handled);
      return;
  }
}

/** The next (1) or previous (-1) tab, wrapping; from no tab, the one seen last. */
function step(stage: Stage, by: 1 | -1, handled: () => void): void {
  const { tabs, activeTab } = stage;
  if (tabs.length === 0) return;
  handled();
  const at = tabs.findIndex((t) => t.id === activeTab?.id);
  const next =
    at < 0
      ? tabs.reduce((a, b) => (b.at > a.at ? b : a))
      : tabs[(at + by + tabs.length) % tabs.length]!;
  stage.selectTab(next.id);
}
