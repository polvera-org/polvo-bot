import { ArrowLeftIcon } from "@phosphor-icons/react/dist/csr/ArrowLeft";
import { FolderIcon } from "@phosphor-icons/react/dist/csr/Folder";
import { Icon, IconButton, PaneGlyph, WindowTab, WindowTabs } from "@polvo/ui";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useLocation } from "react-router";

import { useGoBack } from "../../lib/back";
import { useIsPhone } from "../../lib/viewport";
import { parentOfThread } from "../../routes/chat/parent";
import { useFilesPanel } from "../filesPanel";
import { OpenChatsButton } from "../OpenChatsMenu";
import { groupSpoken, groupState, TabMark, tabHint, TabMedia } from "../TabStrip";
import type { OpenChat } from "../useTabThreads";
import { contentOfPath } from "./address";
import { pairsOf, type PaneRect } from "./geometry";
import type { PaneLeaf } from "./tree";
import { useStage, type StagePane, type StageTab } from "./useStage";
import { emptyPaneWords } from "./words";

import "./phone-stage.css";

/**
 * A phone's and a tablet's group (multiplexing blueprint 2.13): the panes two at a time, a pair on
 * screen (upper and lower half on a phone, side by side on a tablet), and the pairs as a second
 * row of tabs. These screens never split; they write focus and closes, never a tree's shape.
 */

/** How far a swipe goes before it counts (CSS px), and how much more sideways than up or down. */
export const SWIPE_PX = 50;
const MOSTLY_SIDEWAYS = 2;

/** How long a half keeps the full height after the keyboard leaves its message box (ms). */
const FOLD_HOLD_MS = 250;
/** A focus this soon after the owner's press or key is theirs (not the chat's own autofocus), ms. */
const OWN_INPUT_MS = 600;

/** What a swipe by (`dx`, `dy`) asks for: the next pair (a swipe left), the one before, or nothing. */
export function swipeStep(dx: number, dy: number): -1 | 0 | 1 {
  if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) < Math.abs(dy) * MOSTLY_SIDEWAYS) return 0;
  return dx < 0 ? 1 : -1;
}

/** The pair `step` away from `index`, after the last the first and before the first the last. */
export const wrapPair = (index: number, count: number, step: number): number =>
  (((index + step) % count) + count) % count;

/** The pairs of a tab and which one is on screen. */
export interface PairView {
  pairs: PaneLeaf[][];
  index: number;
  /** The panes on screen, upper (or left) first. */
  leaves: PaneLeaf[];
  /** The pane that takes the whole stage: asked for ("Full height") or an odd one out; else null. */
  full: string | null;
}

/**
 * The pair a tab shows: the one that holds the active pane (the address is the one truth, so a
 * swipe is only a focus change), with `zoomed` (Full height) and `typing` (the half whose message
 * box has the focus) turned into the one pane that fills the stage.
 */
export function pairView(
  tab: Pick<StageTab, "root">,
  activeLeafId: string | null,
  zoomed: string | null,
  typing: string | null,
): PairView {
  const pairs = pairsOf(tab.root);
  const found = pairs.findIndex((p) => p.some((l) => l.id === activeLeafId));
  const index = found < 0 ? 0 : found;
  const leaves = pairs[index] ?? [];
  const only = (id: string | null) => (id !== null && leaves.some((l) => l.id === id) ? id : null);
  const full = leaves.length === 1 ? leaves[0]!.id : (only(zoomed) ?? only(typing));
  return { pairs, index, leaves, full };
}

/** A pair's name: its panes' short names. */
const pairName = (pair: readonly PaneLeaf[], panes: readonly StagePane[]): string =>
  pair
    .map((l) => panes.find((p) => p.leafId === l.id)?.chat?.label ?? emptyPaneWords.label)
    .join(" + ");

/** Swipes sideways, on the elements `where` picks: the step a finished swipe asks for. */
function useSwipe(
  root: RefObject<HTMLElement | null>,
  where: (target: Element) => boolean,
  onStep: (step: -1 | 1) => void,
) {
  const step = useRef(onStep);
  const picks = useRef(where);
  // the latest callbacks, read when a swipe ends (written after render, never during it)
  useEffect(() => {
    step.current = onStep;
    picks.current = where;
  });
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    let from: { id: number; x: number; y: number } | null = null;
    const down = (e: PointerEvent) => {
      const t = e.target;
      const ok =
        t instanceof Element &&
        picks.current(t) &&
        !t.closest("a, input, textarea, button:not(.phone-pair)");
      from = ok ? { id: e.pointerId, x: e.clientX, y: e.clientY } : null;
    };
    const up = (e: PointerEvent) => {
      const start = from;
      from = null;
      if (!start || start.id !== e.pointerId) return;
      const asked = swipeStep(e.clientX - start.x, e.clientY - start.y);
      if (asked === 0) return;
      step.current(asked);
      // a swipe that began on a pair tab is not a tap on it: swallow the click that may follow
      if (e.target instanceof Element && e.target.closest(".phone-pair")) {
        const eat = (c: Event) => c.stopPropagation();
        el.addEventListener("click", eat, { capture: true, once: true });
        setTimeout(() => el.removeEventListener("click", eat, true), 0);
      }
    };
    const cancel = () => void (from = null);
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", cancel);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", cancel);
    };
  }, [root]);
}

const isTextField = (el: Element): boolean =>
  el instanceof HTMLTextAreaElement ||
  (el instanceof HTMLInputElement &&
    !["button", "checkbox", "radio", "submit"].includes(el.type)) ||
  (el instanceof HTMLElement && el.isContentEditable);

/**
 * The half whose message box the owner is in (null when none): it takes the full height while it
 * is, so the keyboard leaves it room, and lets go a moment after the focus leaves (and after a press in the composer ends), so a tap on its
 * Send button is not moved from under the finger. Only the owner's own touch, press or key counts:
 * the active chat puts the focus in its message box when it opens (`autoFocus`), and that must not
 * fold the other half. Held in code, not CSS (`:focus-within` would also fold on a focused button).
 */
function useTyping(root: RefObject<HTMLElement | null>): string | null {
  const [typing, setTyping] = useState<string | null>(null);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let touched = 0;
    // a pointer is down in a composer on something but its box (Send); a release that came due meanwhile waits for it to lift
    let held = false;
    let waiting = false;
    const release = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setTyping(null), FOLD_HOLD_MS);
    };
    const lift = () => {
      if (!held) return;
      held = false;
      if (waiting) {
        waiting = false;
        release();
      }
    };
    const leafOf = (t: EventTarget | null) =>
      t instanceof Element ? (t.closest<HTMLElement>("[data-half]")?.dataset.half ?? null) : null;
    const take = (t: EventTarget | null) => {
      if (!(t instanceof Element) || !isTextField(t)) return;
      clearTimeout(timer);
      setTyping(leafOf(t));
    };
    const press = (e: Event) => {
      // only a press in a message box: a swipe or a tap on a pair mounts a chat that focuses itself
      if (
        e.type === "pointerdown" &&
        e.target instanceof Element &&
        e.target.closest(".composer") &&
        !isTextField(e.target)
      ) {
        held = true;
      }
      if (!(e.target instanceof Element) || !e.target.closest(".composer__field")) return;
      touched = Date.now();
      // a tap in a box that already has the focus fires no focus event
      take(e.target);
    };
    const focusIn = (e: FocusEvent) => {
      if (Date.now() - touched < OWN_INPUT_MS) take(e.target);
    };
    const focusOut = (e: FocusEvent) => {
      if (!(e.target instanceof Element) || !isTextField(e.target)) return;
      if (held) {
        // the Send button took the focus at pointer-down: fold nothing until the press ends
        clearTimeout(timer);
        waiting = true;
        return;
      }
      release();
    };
    el.addEventListener("pointerdown", press, true);
    window.addEventListener("pointerup", lift, true);
    window.addEventListener("pointercancel", lift, true);
    el.addEventListener("keydown", press, true);
    el.addEventListener("focusin", focusIn);
    el.addEventListener("focusout", focusOut);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointerup", lift, true);
      window.removeEventListener("pointercancel", lift, true);
      el.removeEventListener("pointerdown", press, true);
      el.removeEventListener("keydown", press, true);
      el.removeEventListener("focusin", focusIn);
      el.removeEventListener("focusout", focusOut);
    };
  }, [root]);
  return typing;
}

/**
 * The stage of a group on a phone or a tablet: the row of pairs (from two pairs on), then the
 * pair's panes. Both halves stay in the page while one has the full height (the other is only
 * hidden), so a screen never moves and a message box keeps its focus.
 */
export function PairsStage({
  tab,
  activeLeafId,
  zoomed,
  side,
  slot,
}: {
  tab: StageTab;
  activeLeafId: string | null;
  /** The pane asked to have the full height ("Full height"). */
  zoomed: string | null;
  /** Tablet: the pair side by side. Phone: upper and lower half. */
  side: boolean;
  slot: (leafId: string) => ReactNode;
}) {
  const { focusPane } = useStage();
  const root = useRef<HTMLDivElement>(null);
  const view = pairView(tab, activeLeafId, zoomed, useTyping(root));
  const go = (step: -1 | 1) => {
    const to = view.pairs[wrapPair(view.index, view.pairs.length, step)]?.[0];
    if (to) focusPane(to.id);
  };
  useSwipe(
    root,
    (t) => t.closest(".pane__head, .phone-pairs") !== null,
    (step) => view.pairs.length > 1 && go(step),
  );
  return (
    <div ref={root} className="phone-stage" data-side={side || undefined}>
      {view.pairs.length > 1 ? <PairTabs tab={tab} view={view} go={go} /> : null}
      <div className="phone-stage__halves">
        {view.leaves.map((l) => (
          <div
            key={l.id}
            className="phone-half"
            data-half={l.id}
            data-folded={view.full !== null && view.full !== l.id ? "" : undefined}
          >
            {slot(l.id)}
          </div>
        ))}
      </div>
    </div>
  );
}

/** The pairs as a row of tabs: names for one or two pairs, faces from three. */
function PairTabs({
  tab,
  view,
  go,
}: {
  tab: StageTab;
  view: PairView;
  go: (step: -1 | 1) => void;
}) {
  const { focusPane } = useStage();
  const faces = view.pairs.length >= 3;
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    go(e.key === "ArrowRight" ? 1 : -1);
  };
  return (
    <div className="phone-pairs" role="tablist" aria-label="Pairs of panes" onKeyDown={onKeyDown}>
      {view.pairs.map((pair, i) => {
        const selected = i === view.index;
        const name = pairName(pair, tab.panes);
        return (
          <button
            key={pair[0]!.id}
            type="button"
            role="tab"
            className="phone-pair"
            aria-selected={selected}
            aria-label={`Pair ${i + 1} of ${view.pairs.length}: ${name}`}
            tabIndex={selected ? 0 : -1}
            title={name}
            onClick={() => focusPane(pair[0]!.id)}
          >
            {faces ? (
              pair.map((l) => {
                const chat = tab.panes.find((p) => p.leafId === l.id)?.chat;
                return (
                  <span key={l.id} className="phone-pair__face">
                    {chat ? <TabMedia chat={chat} /> : null}
                  </span>
                );
              })
            ) : (
              <span className="phone-pair__name">{name}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** A group's glyph on a phone: the pair it shows, upper half over lower, its focus pane solid. */
export function pairRects(tab: Pick<StageTab, "root" | "focus">): {
  rects: PaneRect[];
  active: string;
} {
  const pairs = pairsOf(tab.root);
  const pair = pairs.find((p) => p.some((l) => l.id === tab.focus)) ?? pairs[0] ?? [];
  const h = 1 / Math.max(pair.length, 1);
  return {
    rects: pair.map((l, i) => ({ id: l.id, x: 0, y: i * h, w: 1, h })),
    active: tab.focus,
  };
}

/** Where Up goes from the pane on screen: the chat list (or its parent), never a pair. */
function upOf(chat: OpenChat | null): string {
  if (!chat) return "/";
  if (chat.kind === "file" || chat.kind === "space") return "/";
  return chat.thread ? parentOfThread(chat.thread, true) : "/";
}

/**
 * The phone's header on a tab address (blueprint 2.13; nothing on a wider screen): the open tabs as a strip that scrolls
 * sideways (a group is one tab, its glyph the pair on screen). A group's panes have no bar of
 * their own, so there it also holds Up and the tabs button with the count; a plain tab keeps
 * those in the screen's own bar below.
 */
export function PhoneHeader() {
  const { tabs, activeTab, activeLeafId, selectTab } = useStage();
  const { pathname } = useLocation();
  const phone = useIsPhone();
  const files = useFilesPanel();
  const strip = useRef<HTMLDivElement>(null);
  const active = activeTab?.id ?? null;
  const pane = activeTab?.panes.find((p) => p.leafId === activeLeafId) ?? null;
  const up = useGoBack(upOf(pane?.chat ?? activeTab?.chat ?? null));
  // the selected tab stays in view as the tabs change
  useEffect(() => {
    strip.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active, tabs.length]);
  if (!phone || tabs.length === 0 || contentOfPath(pathname) === null) return null;
  const group = activeTab?.group === true;
  return (
    <header className="phone-header">
      {group ? (
        <IconButton icon={<Icon icon={ArrowLeftIcon} />} aria-label="Back" onClick={up} />
      ) : null}
      <WindowTabs ref={strip} aria-label="Open chats" className="phone-header__tabs">
        {tabs.map((tab) => {
          const selected = tab.id === active;
          if (tab.group) {
            const { rects, active: focus } = pairRects(tab);
            const state = groupState(tab.panes);
            return (
              <WindowTab
                key={tab.id}
                selected={selected}
                tabStop={active === null && tabs[0]?.id === tab.id}
                media={<PaneGlyph rects={rects} active={[focus]} />}
                label={tab.name}
                count={tab.panes.length}
                mark={
                  <TabMark
                    chat={{ ...tab.chat, kind: "agent", face: state.face, unread: state.unread }}
                    selected={selected}
                  />
                }
                accessibleName={groupSpoken(tab)}
                controls="shell-stage"
                onSelect={() => selectTab(tab.id)}
              />
            );
          }
          return (
            <WindowTab
              key={tab.id}
              title={tabHint(tab.chat)}
              selected={selected}
              tabStop={active === null && tabs[0]?.id === tab.id}
              media={<TabMedia chat={tab.chat} />}
              label={tab.chat.label}
              mark={<TabMark chat={tab.chat} selected={selected} />}
              accessibleName={tab.chat.spoken}
              controls="shell-stage"
              onSelect={() => selectTab(tab.id)}
            />
          );
        })}
      </WindowTabs>
      {group ? <OpenChatsButton /> : null}
      {files ? (
        <IconButton
          icon={<Icon icon={FolderIcon} />}
          aria-label="Files"
          aria-controls={files.id}
          aria-expanded={files.isOpen}
          onClick={() => files.open()}
        />
      ) : null}
    </header>
  );
}
