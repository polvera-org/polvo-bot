import { Drawer } from "@polvo/ui";
import { useCallback, useEffect, useId, useMemo, useRef } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router";

import { entryBehind } from "../lib/navLedger";
import { FoldersPane } from "../routes/folders/FoldersSidebar";
import { FILES_DRAWER_FLAG } from "./filesPanel";

/**
 * The files drawer is a history entry of its own, like the navigation drawer (`NavDrawer.tsx`):
 * opening pushes the same path with the flag in its state, so the system or browser back closes it
 * (and only it). Going anywhere from inside it replaces the entry, so back from there skips it. An
 * entry the owner left some other way is spent: back onto it shows the page, and one more step on.
 */
const spent = new Set<string>();

const flagged = (state: unknown): boolean =>
  typeof state === "object" &&
  state !== null &&
  (state as Record<string, unknown>)[FILES_DRAWER_FLAG] === true;

/** Where a swipe may start (px from the right edge): clear of iOS Safari's forward swipe. */
export const EDGE_MIN = 16;
export const EDGE_MAX = 40;
const EDGE_OPEN_DISTANCE = 56;
/** A touch that starts here is the pane header's, a pair swipe or the tabs strip: never ours. */
const OWN_SWIPES = ".pane__head, .phone-pairs, .phone-header__tabs";

export interface FilesDrawerControl {
  isOpen: boolean;
  id: string;
  open: () => void;
  close: () => void;
  /** Leave for another screen from inside the drawer: this entry is replaced, not stacked on. */
  go: (to: string) => void;
}

/**
 * The drawer's state on the history stack, for the frame. `enabled` is true on phone and tablet;
 * `swipe` says a right-edge swipe may open it (only where the Workspace is).
 */
export function useFilesDrawerControl(enabled: boolean, swipe: boolean): FilesDrawerControl {
  const location = useLocation();
  const navigate = useNavigate();
  const popped = (useNavigationType() as string) === "POP";
  const id = useId();
  const last = useRef<{ key: string; flagged: boolean } | null>(null);
  const isOpen = enabled && flagged(location.state) && !spent.has(location.key);

  useEffect(() => {
    const prev = last.current;
    if (prev?.flagged && prev.key !== location.key) spent.add(prev.key);
    last.current = { key: location.key, flagged: flagged(location.state) };
    // Back (or the browser's) onto an entry the drawer already left: step past it.
    if (
      enabled &&
      popped &&
      flagged(location.state) &&
      spent.has(location.key) &&
      entryBehind(location.key) === location.pathname
    ) {
      void navigate(-1);
    }
  }, [enabled, popped, location.key, location.state, location.pathname, navigate]);

  const { pathname, search, hash } = location;
  const state: unknown = location.state;
  const open = useCallback(() => {
    const base = typeof state === "object" && state !== null ? state : {};
    void navigate({ pathname, search, hash }, { state: { ...base, [FILES_DRAWER_FLAG]: true } });
  }, [navigate, pathname, search, hash, state]);
  const key = location.key;
  const close = useCallback(() => {
    if (!isOpen) return;
    // An entry with nothing of ours behind it (a redirect landed here with the drawer open): the
    // page stays, the drawer goes, and back never leaves the app from a closed drawer.
    if (entryBehind(key) === pathname) void navigate(-1);
    else void navigate({ pathname, search, hash }, { replace: true });
  }, [navigate, isOpen, key, pathname, search, hash]);
  const go = useCallback((to: string) => void navigate(to, { replace: true }), [navigate]);

  // A swipe from the right edge opens it (the start zone is clear of the browser's own swipes), but
  // never one that starts where the pane header, the pairs or the tabs strip swipe themselves.
  useEffect(() => {
    if (!enabled || !swipe || isOpen) return;
    let start: { x: number; y: number } | null = null;
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      const modal = document.querySelector('[aria-modal="true"]');
      const own = e.target instanceof Element && e.target.closest(OWN_SWIPES) !== null;
      const from = window.innerWidth - (t?.clientX ?? 0);
      start =
        e.touches.length === 1 && t && !modal && !own && from >= EDGE_MIN && from <= EDGE_MAX
          ? { x: t.clientX, y: t.clientY }
          : null;
    };
    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!start || !t) return;
      const dx = start.x - t.clientX;
      const dy = Math.abs(t.clientY - start.y);
      if (dy > Math.max(dx, 12))
        start = null; // a vertical scroll
      else if (dx > EDGE_OPEN_DISTANCE) {
        start = null;
        open();
      }
    };
    const onEnd = () => (start = null);
    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: true });
    document.addEventListener("touchend", onEnd, { passive: true });
    document.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onEnd);
    };
  }, [enabled, swipe, isOpen, open]);

  return useMemo(() => ({ isOpen, id, open, close, go }), [isOpen, id, open, close, go]);
}

/**
 * The files panel as a drawer from the right edge, on phone and tablet. Picking a file goes there
 * and closes it (`onGo`); folders opening, Refresh and Add a folder keep it open.
 */
export function FilesDrawer({
  control,
  onClose,
  onGo,
}: {
  control: FilesDrawerControl;
  onClose: () => void;
  onGo: (to: string) => void;
}) {
  // A row menu that opened a file (tablet) closes the drawer when nothing navigated; when the open
  // did navigate, the entry is already replaced and the drawer is gone, so nothing is popped.
  const stillOpen = useRef(control.isOpen);
  useEffect(() => {
    stillOpen.current = control.isOpen;
  });
  const closeAfterOpen = useCallback(() => {
    setTimeout(() => {
      if (stillOpen.current) onClose();
    }, 0);
  }, [onClose]);
  return (
    <Drawer
      open
      side="end"
      id={control.id}
      label="Files"
      onClose={onClose}
      className="files-drawer"
    >
      <FoldersPane variant="drawer" onClose={closeAfterOpen} onOpenFile={onGo} />
    </Drawer>
  );
}
