import { ListIcon } from "@phosphor-icons/react/dist/csr/List";
import { CountBadge, Drawer, Icon, IconButton } from "@polvo/ui";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router";

import "../components/back-button.css";
import { entryBehind } from "../lib/navLedger";
import { useWaitingElsewhere } from "../lib/waiting";
import { PlaceStrip } from "./MainDock";
import { NavDrawerContext, useNavDrawer, type NavDrawerControl } from "./navDrawerContext";
import { Roster } from "./Roster";
import { sidebarOf } from "./sidebars";

/**
 * The drawer is a history entry of its own: opening pushes the same path with `navDrawer` in its
 * state, so the system or browser back closes it (and only it). Closing pops that entry. Going
 * anywhere from inside it replaces the entry, so back from there skips it. An entry the owner
 * left some other way is spent: back onto it shows the page, and one more step on.
 */
const FLAG = "navDrawer";
const spent = new Set<string>();

const flagged = (state: unknown): boolean =>
  typeof state === "object" && state !== null && (state as Record<string, unknown>)[FLAG] === true;

/** Where an edge swipe may start (px from the left edge): clear of iOS Safari's back swipe. */
export const EDGE_MIN = 16;
export const EDGE_MAX = 40;
const EDGE_OPEN_DISTANCE = 56;

/** The drawer's state on the history stack, for the frame. `enabled` is true on a phone only. */
export function useNavDrawerControl(enabled: boolean) {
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
    void navigate({ pathname, search, hash }, { state: { ...base, [FLAG]: true } });
  }, [navigate, pathname, search, hash, state]);
  const close = useCallback(() => {
    if (isOpen) void navigate(-1);
  }, [navigate, isOpen]);
  /** Leave for another screen from inside the drawer: this entry is replaced, not stacked on. */
  const go = useCallback((to: string) => void navigate(to, { replace: true }), [navigate]);

  const control = useMemo<NavDrawerControl | null>(
    () => (enabled ? { open, isOpen, id } : null),
    [enabled, open, isOpen, id],
  );

  // A swipe from the left edge opens it. The start zone sits EDGE_MIN..EDGE_MAX px in: a touch
  // that begins nearer the edge is iOS Safari's back swipe (or the browser's), and is left alone.
  useEffect(() => {
    if (!enabled || isOpen) return;
    let start: { x: number; y: number } | null = null;
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      const modal = document.querySelector('[aria-modal="true"]');
      start =
        e.touches.length === 1 && t && !modal && t.clientX >= EDGE_MIN && t.clientX <= EDGE_MAX
          ? { x: t.clientX, y: t.clientY }
          : null;
    };
    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!start || !t) return;
      const dx = t.clientX - start.x;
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
  }, [enabled, isOpen, open]);

  return { control, close, go };
}

export function NavDrawerProvider({
  control,
  children,
}: {
  control: NavDrawerControl | null;
  children: React.ReactNode;
}) {
  return <NavDrawerContext.Provider value={control}>{children}</NavDrawerContext.Provider>;
}

/**
 * The hamburger: opens the navigation drawer. On every phone screen; renders nothing elsewhere.
 * It carries the count of chats waiting for the owner (the drawer is where the chats are), the way
 * the back arrow does where there is no phone drawer.
 */
export function MenuButton() {
  const drawer = useNavDrawer();
  const { count, asking } = useWaitingElsewhere();
  if (!drawer) return null;
  const what = `${count} ${count === 1 ? "chat" : "chats"} waiting for you`;
  return (
    <span className="back-button">
      <IconButton
        icon={<Icon icon={ListIcon} />}
        aria-label={count > 0 ? `Open navigation, ${what}` : "Open navigation"}
        aria-expanded={drawer.isOpen}
        aria-controls={drawer.id}
        aria-haspopup="dialog"
        onClick={drawer.open}
      />
      {count > 0 ? (
        <CountBadge
          className="back-button__count"
          count={count}
          tone={asking ? "warning" : "accent"}
          label={what}
          data-testid="menu-waiting"
        />
      ) : null}
    </span>
  );
}

/**
 * The phone's navigation: the desktop's place strip and the place's sidebar (the agents where it
 * has none) side by side in a drawer. A tap on a link inside it goes there and closes it; the
 * current place's link just closes it.
 */
export function NavDrawer({
  control,
  onClose,
  onGo,
}: {
  control: NavDrawerControl;
  onClose: () => void;
  onGo: (to: string) => void;
}) {
  const location = useLocation();
  const sidebar = sidebarOf(location.pathname);
  // Focus lands on the strip's one tab stop: the current place. Set when the body mounts, which
  // is before the drawer's own effect moves focus.
  const focusRef = useRef<HTMLElement | null>(null);
  const bodyRef = useCallback((body: HTMLElement | null) => {
    focusRef.current = body?.querySelector<HTMLElement>(".strip__item[tabindex='0']") ?? null;
  }, []);

  const onClickCapture = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element).closest<HTMLAnchorElement>("a[href]");
    if (!link || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;
    const url = new URL(link.href, window.location.href);
    if (url.origin !== window.location.origin) return;
    event.preventDefault();
    event.stopPropagation();
    const here = location.pathname + location.search;
    if (url.pathname + url.search === here) onClose();
    else onGo(url.pathname + url.search + url.hash);
  };

  return (
    <Drawer
      open
      id={control.id}
      label="Navigation"
      onClose={onClose}
      initialFocusRef={focusRef}
      className="nav-drawer"
    >
      <div ref={bodyRef} className="nav-drawer__body" onClickCapture={onClickCapture}>
        <PlaceStrip variant="drawer" className="nav-drawer__strip" />
        <section className="nav-drawer__side" aria-label={sidebar?.label ?? "Chats"}>
          {sidebar ? (
            <sidebar.Body />
          ) : (
            <div className="roster__scroll polvo-scroll">
              <Roster />
            </div>
          )}
        </section>
      </div>
    </Drawer>
  );
}
