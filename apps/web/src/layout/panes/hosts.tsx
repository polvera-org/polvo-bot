import { useLayoutEffect, useRef, useState } from "react";

/**
 * How the stage keeps a pane's screen mounted while the tree around it changes (a split, a close, a
 * zoom). Each pane screen is rendered through a portal into a host element of its own, keyed by
 * pane; the tree only draws empty slots, and a slot takes its pane's host in when it mounts. A
 * slot that moves (its split collapsed, a zoom put it alone) moves the host, never the screen: no
 * remount, so a chat keeps its state and a file keeps its unsaved text. A host out of every slot
 * (a pane hidden by zoom) stays mounted, off the page.
 */

/** Which React key each pane renders under, and the key of the last tab of one pane on stage. */
export interface PaneKeys {
  byLeaf: Readonly<Record<string, string>>;
  solo: string | null;
}

export const NO_KEYS: PaneKeys = Object.freeze({ byLeaf: Object.freeze({}), solo: null });

/**
 * The keys for the panes now on stage. A pane keeps the key it had. A new pane gets its own,
 * except the one pane of a plain tab that follows another plain tab: it takes that tab's key, so
 * going from one plain tab to another changes its screen's props as it always did (no remount).
 * Returns `prev` when nothing changed.
 */
export function assignKeys(prev: PaneKeys, leafIds: readonly string[]): PaneKeys {
  const single = leafIds.length === 1;
  const byLeaf: Record<string, string> = {};
  let changed = leafIds.length !== Object.keys(prev.byLeaf).length;
  for (const id of leafIds) {
    const had = prev.byLeaf[id];
    const key = had ?? (single && prev.solo !== null ? prev.solo : `pane:${id}`);
    byLeaf[id] = key;
    if (had !== key) changed = true;
  }
  const solo = single ? byLeaf[leafIds[0]!]! : null;
  if (!changed && solo === prev.solo) return prev;
  return { byLeaf, solo };
}

/** The key per pane on stage, kept across renders by `assignKeys`. */
export function usePaneKeys(leafIds: readonly string[]): PaneKeys {
  const [keys, setKeys] = useState(NO_KEYS);
  const next = assignKeys(keys, leafIds);
  if (next !== keys) setKeys(next);
  return next;
}

/** The hosts for `keys`: each kept from `prev`, a new element for a new key. `prev` when equal. */
function hostsFor(
  prev: Readonly<Record<string, HTMLElement>>,
  keys: readonly string[],
): Readonly<Record<string, HTMLElement>> {
  if (keys.length === Object.keys(prev).length && keys.every((k) => prev[k])) return prev;
  const next: Record<string, HTMLElement> = {};
  for (const key of keys) {
    let host = prev[key];
    if (!host) {
      host = document.createElement("div");
      host.className = "pane-host";
    }
    next[key] = host;
  }
  return next;
}

/** One host element per key, made when its key first shows and dropped once it is gone. */
export function usePaneHosts(keys: PaneKeys): (key: string) => HTMLElement {
  const [hosts, setHosts] = useState<Readonly<Record<string, HTMLElement>>>({});
  const next = hostsFor(hosts, Object.values(keys.byLeaf));
  if (next !== hosts) setHosts(next);
  return (key) => next[key]!;
}

/** What a host held when it left the page: scroll offsets and the focused element. */
interface Kept {
  scrolls: [Element, number, number][];
  focus: HTMLElement | null;
}

const kept = new WeakMap<HTMLElement, Kept>();

function keep(host: HTMLElement): void {
  const scrolls: [Element, number, number][] = [];
  for (const el of host.querySelectorAll("*")) {
    if (el.scrollTop !== 0 || el.scrollLeft !== 0) scrolls.push([el, el.scrollTop, el.scrollLeft]);
  }
  const active = document.activeElement;
  const focus = active instanceof HTMLElement && host.contains(active) ? active : null;
  kept.set(host, { scrolls, focus });
}

function restore(host: HTMLElement): void {
  const was = kept.get(host);
  if (!was) return;
  kept.delete(host);
  for (const [el, top, left] of was.scrolls) {
    if (!host.contains(el)) continue;
    el.scrollTop = top;
    el.scrollLeft = left;
  }
  if (was.focus && host.contains(was.focus)) was.focus.focus({ preventScroll: true });
}

/**
 * Where a pane shows in the tree: an empty box that takes the pane's host in. Rendered before the
 * portals, so the host is on the page before the screen's own effects run (a focus on mount, a
 * measure).
 */
export function PaneSlot({ host, className }: { host: HTMLElement; className?: string }) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = slot.current;
    if (!box) return;
    box.appendChild(host);
    restore(host);
    return () => {
      keep(host);
      if (host.parentNode === box) box.removeChild(host);
    };
  }, [host]);
  return <div ref={slot} className={className ? `pane-slot ${className}` : "pane-slot"} />;
}
