import { useToast } from "@polvo/ui";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";

import { useAgents, useWorkspaces } from "../../api";
import { useAgentStatus } from "../../api/agentProfile";
import { useSpaceRoots } from "../../api/spaceFiles";
import { getTabLayout, putTabLayout } from "../../api/tabLayout";
import { useIsDesktop, useIsPhone } from "../../lib/viewport";
import { isSpaceTabId, parseSpaceTabId } from "../../routes/folders/spaceUrls";
import { isChangeContentId } from "../../routes/folders/changeUrls";
import { isFileTabId, parseFileTabId } from "../../routes/folders/urls";
import { getActiveSpaceId } from "../../state/activeSpace";
import {
  describeChangeTab,
  describeFileTab,
  describeSpaceTab,
  describeTab,
  useTabThreads,
  type OpenChat,
} from "../useTabThreads";
import {
  contentOfPath,
  paneAddress,
  paneOfAddress,
  placeOfPath,
  resolveArrival,
  tabAddressOf,
  urlOfTab,
  type Arrival,
} from "./address";
import {
  afterClose,
  closeAllTabs,
  closeOtherTabs,
  closeTab,
  openContent,
  prune,
  reorderTabs,
} from "./ops";
import { filesDrawerState } from "../filesPanel";
import { layoutStore, useLayoutStore, type DropNotice } from "./store";
import { ask } from "./guard";
import { startSync } from "./sync";
import { usePaneActions, type PaneActions } from "./usePanes";
import {
  findLeaf,
  focusLeaf,
  isGroup,
  leavesOf,
  tabOf,
  whereIs,
  type LayoutTab,
  type PaneNode,
  type TabLayout,
} from "./tree";
import { autoName, emptyPaneWords, refusalWords } from "./words";

/**
 * The stage's tabs and the ways to move between them and close them (docs/plans/multiplexing-
 * blueprint.md, section 2.4; docs/plans/chat-shell.design.md, rows 5 and 7 to 11). Plain tabs only
 * for now: a tab is one pane, so what it shows is its pane's content.
 */

/** The content on screen in this window, from the URL: a chat, a folder file or a space file. */
export function useActiveContent(): string | null {
  return contentOfPath(useLocation().pathname);
}

/** One pane of a tab, in reading order. */
export interface StagePane {
  leafId: string;
  /** Its content id, or null for an empty pane. */
  content: string | null;
  /** That content as its pane header and tab say it; null for an empty pane. */
  chat: OpenChat | null;
}

/** One tab of the strip, in strip order. */
export interface StageTab {
  /** The tab's own id (a uuid made in the browser), not its content. */
  id: string;
  /** When it was last on stage (ms). */
  at: number;
  /** The content of the pane the tab shows (its focus pane); null when that pane is empty. */
  content: string | null;
  /**
   * That content as its tab and the "Open chats" menu say it. In a group whose focus pane is
   * empty: the first pane with a content, else an empty pane's words.
   */
  chat: OpenChat;
  /** More than one pane. */
  group: boolean;
  /** A group's name: the one typed, else the automatic one ("Ayan + tabs.ts"). A plain tab's label. */
  name: string;
  /** Its panes, in reading order (one for a plain tab). */
  panes: readonly StagePane[];
  /** The tree of panes and the pane shown active when the tab is selected. */
  root: PaneNode;
  focus: string;
}

export interface Stage extends PaneActions {
  /** Strip order. A chat known to be gone is left out; an archived one too, unless on screen. */
  tabs: readonly StageTab[];
  /** The tab on stage, from the URL. */
  activeTab: StageTab | null;
  /** Its pane, from the URL. */
  activeLeafId: string | null;
  /** Row 5: switching pushes, so Back returns to what you were looking at (phone: replace). */
  selectTab: (tabId: string) => void;
  /**
   * Rows 7 to 9. A tab off stage closes at once. The tab on stage moves first, with replace so
   * Back skips it, and closes once the move commits (`useKeepStage`): a screen whose leave guard
   * keeps it keeps its tab.
   */
  closeTab: (tabId: string) => void;
  /** Row 10. */
  closeOthers: (tabId: string) => void;
  /** Row 11. */
  closeAll: () => void;
  /** A drag in the strip: the tabs named, in that order (hidden ones keep their places). */
  reorder: (tabIds: readonly string[]) => void;
}

/**
 * The navigation state that closes a tab once the move off it commits. Closing the tab on stage
 * moves first and drops the tab after: a leave guard ("Leave without saving?") that keeps the
 * screen keeps its tab too, and its Leave replays the move, state and all.
 */
interface ClosesTab {
  closesTab: string;
}

const closesTabOf = (state: unknown): string | null =>
  typeof state === "object" &&
  state !== null &&
  "closesTab" in state &&
  typeof state.closesTab === "string"
    ? state.closesTab
    : null;

/** An empty pane, said as a tab: what a group shows when none of its panes has a content. */
const emptyPaneChat = (leafId: string, at: number): OpenChat => ({
  id: leafId,
  at,
  thread: undefined,
  kind: "loading",
  file: null,
  spaceRoot: null,
  agentId: null,
  seed: "",
  face: "idle",
  label: emptyPaneWords.label,
  detail: null,
  status: null,
  unread: 0,
  title: emptyPaneWords.label,
  spoken: emptyPaneWords.spoken,
});

/** History entries whose tab close was done: back onto one does not close the tab again. */
const closesDone = new Set<string>();

/** The content a plain tab shows (its focus pane's). */
const contentOfTab = (tab: LayoutTab): string | null => focusLeaf(tab)?.c ?? null;

const contentsOf = (layout: TabLayout): string[] =>
  layout.tabs.flatMap((t) => leavesOf(t.root).flatMap((l) => (l.c === null ? [] : [l.c])));

/** A tab of the layout as the strip and the stage show it. */
function stageTabOf(tab: LayoutTab, describe: (content: string, at: number) => OpenChat): StageTab {
  const group = isGroup(tab);
  const panes: StagePane[] = leavesOf(tab.root).map((l) => ({
    leafId: l.id,
    content: l.c,
    chat: l.c === null ? null : describe(l.c, tab.at),
  }));
  const shown = panes.find((p) => p.leafId === tab.focus)?.chat ?? panes.find((p) => p.chat)?.chat;
  const chat = shown ?? emptyPaneChat(tab.focus, tab.at);
  const labels = panes.flatMap((p) => (p.chat ? [p.chat.label] : []));
  return {
    id: tab.id,
    at: tab.at,
    content: contentOfTab(tab),
    chat,
    group,
    name: group ? (tab.name ?? autoName(labels)) : chat.label,
    panes,
    root: tab.root,
    focus: tab.focus,
  };
}

export function useStage(): Stage {
  const store = useLayoutStore();
  const { pathname, search } = useLocation();
  // The path, with `?pane=` when it names the pane of a chat open in several groups (#799).
  const address = paneAddress(pathname, search);
  const active = useActiveContent();
  const navigate = useNavigate();
  const phone = useIsPhone();
  const { threads, gone } = useTabThreads(contentsOf(store.layout));
  const agents = useAgents().data;
  const workspaces = useWorkspaces().data;
  const spaceRoots = useSpaceRoots().data?.roots;
  const paused = new Set(
    (useAgentStatus().data ?? []).filter((s) => s.paused).map((s) => s.agentId),
  );
  const describe = (content: string, at: number): OpenChat => {
    if (isFileTabId(content)) return describeFileTab(content, workspaces, at);
    if (isSpaceTabId(content)) return describeSpaceTab(content, spaceRoots, at);
    if (isChangeContentId(content)) return describeChangeTab(content, at);
    const thread = threads.get(content);
    const agent = agents?.find((a) => a.id === thread?.agentId);
    const isPaused = thread?.agentId ? paused.has(thread.agentId) : false;
    return describeTab(content, thread, agent, isPaused, at);
  };
  const tabs: StageTab[] = [];
  for (const tab of store.layout.tabs) {
    const content = contentOfTab(tab);
    // A plain tab of a chat known to be gone is left out, an archived one unless on screen. A
    // group always shows; a gone pane in it closes by `prune`.
    if (!isGroup(tab)) {
      if (content === null || gone.has(content)) continue;
      if (threads.get(content)?.archived === true && content !== active) continue;
    }
    tabs.push(stageTabOf(tab, describe));
  }
  // The address names the active pane: its content, or `/tabs/<id>` for an empty one.
  const place = placeOfPath(store.layout, address);
  const activeTab = tabs.find((t) => t.id === place?.tabId) ?? null;

  const focusNewChat = () =>
    // The bar's "+" (`data-shell-new-chat`), once the menu that asked has handed focus back.
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>("[data-shell-new-chat]")?.focus(),
    );

  const tabById = (tabId: string) => store.layout.tabs.find((t) => t.id === tabId) ?? null;

  const selectTab = (tabId: string) => {
    const tab = tabById(tabId);
    if (!tab) return;
    const url = urlOfTab(tab, store.layout);
    if (address !== url) void navigate(url, { replace: phone });
  };

  const close = (tabId: string) => {
    if (tabId !== activeTab?.id) {
      store.change((l) => closeTab(l, tabId));
      return;
    }
    // The tab that takes over is the one beside it in the strip as shown (a hidden tab is skipped).
    const shown = { v: 2 as const, tabs: tabs.flatMap((t) => tabById(t.id) ?? []) };
    const next = afterClose(shown, tabId);
    const nextTab = next === null ? null : tabById(next);
    const state: ClosesTab = { closesTab: tabId };
    if (nextTab) void navigate(urlOfTab(nextTab, store.layout), { replace: true, state });
    else {
      void navigate("/", { replace: true, state });
      focusNewChat();
    }
  };

  const activeLeafId = activeTab ? (place?.leafId ?? null) : null;
  const panes = usePaneActions(activeTab?.id ?? null, activeLeafId, close);

  return {
    ...panes,
    tabs,
    activeTab,
    activeLeafId,
    selectTab,
    closeTab: close,
    closeOthers: (tabId) => store.change((l) => closeOtherTabs(l, tabId)),
    closeAll: () =>
      // The panes on stage go too: their unsaved text is asked about first, once.
      ask(activeTab?.panes.map((p) => p.leafId) ?? [], activeLeafId, () => {
        store.change(closeAllTabs);
        if (activeTab) void navigate("/", { replace: true });
        focusNewChat();
      }),
    reorder: (tabIds) => store.change((l) => reorderTabs(l, tabIds)),
  };
}

/** What the shell says when tabs could not be kept (a damaged cache or document). */
export function dropNoticeWords(n: Pick<DropNotice, "lost" | "unreadable">): string {
  if (n.lost === 0) return "Your open tabs saved in this browser couldn't be read.";
  return n.lost === 1
    ? "1 open tab couldn't be restored."
    : `${n.lost} open tabs couldn't be restored.`;
}

/** What the shell says when a device that never synced took the server's tabs over its own. */
export const notCarriedWords = (n: number): string =>
  n === 1
    ? "1 open tab from this browser wasn't carried over."
    : `${n} open tabs from this browser weren't carried over.`;

/** Refused hashes per space as this page knows them (kept even when session storage fails). */
const refusedInMemory = new Map<string, readonly string[]>();
/** One memory per space for the page: it also stands for the page (one retry per page). */
const refusedMemories = new Map<string, ReturnType<typeof makeRefusedMemory>>();

function makeRefusedMemory(spaceId: string) {
  const key = `polvo.tabs.refused.${spaceId}`;
  return {
    get: (): readonly string[] => {
      const mine = refusedInMemory.get(spaceId) ?? [];
      try {
        const raw = sessionStorage.getItem(key);
        const list: unknown = raw ? JSON.parse(raw) : [];
        if (Array.isArray(list)) {
          const stored = list.filter((x): x is string => typeof x === "string");
          return [...new Set([...stored, ...mine])];
        }
      } catch {
        // No session storage, or a value it cannot read: what this page kept.
      }
      return mine;
    },
    set: (hashes: readonly string[]): void => {
      refusedInMemory.set(spaceId, hashes);
      try {
        if (hashes.length === 0) sessionStorage.removeItem(key);
        else sessionStorage.setItem(key, JSON.stringify(hashes));
      } catch {
        // Session storage full or off: the page still knows.
      }
    },
  };
}

/**
 * Hashes of documents refused for what they hold, kept for the tab's session (`sessionStorage`,
 * merged with what this page knows, so a full or broken session storage forgets nothing on the
 * page): a reload does not say so again, and gives a refused document one more try.
 */
export function refusedMemoryOf(spaceId: string): {
  get(): readonly string[];
  set(hashes: readonly string[]): void;
} {
  let memory = refusedMemories.get(spaceId);
  if (!memory) refusedMemories.set(spaceId, (memory = makeRefusedMemory(spaceId)));
  return memory;
}

/** What the shell says when the server refused the tabs (a 4xx): they stay on this device. */
export const REFUSED_WORDS =
  "Your open tabs couldn't be saved for your other devices. This browser keeps them.";

/**
 * Starts syncing the active space's layout with the server, and says what a read had to drop.
 * `active` is the content on screen: a tab that did not come over is not counted when it is the
 * one on screen, which comes back as a tab.
 */
function useSyncLayout(spaceId: string | null, active: { current: string | null }): void {
  const { toast } = useToast();
  // The sync starts once per space; it reaches the toasts through a ref and never restarts for them.
  const toastRef = useRef(toast);
  useLayoutEffect(() => {
    toastRef.current = toast;
  });
  useEffect(() => {
    if (!spaceId) return;
    return startSync({
      spaceId,
      store: layoutStore,
      get: getTabLayout,
      put: (layout, opts) => putTabLayout({ layout }, opts),
      isCurrent: () => getActiveSpaceId() === spaceId,
      refusedMemory: refusedMemoryOf(spaceId),
      onRefused: (err) => {
        console.warn("The server refused the open tabs; they stay in this browser.", err);
        toastRef.current({ id: "tabs-refused", title: REFUSED_WORDS, variant: "info" });
      },
    });
  }, [spaceId]);

  useEffect(
    () =>
      layoutStore.onDropNotice((n) => {
        if (n.notCarried) {
          const count = n.notCarried.filter((c) => c !== active.current).length;
          if (count > 0)
            toast({ id: "tabs-not-carried", title: notCarriedWords(count), variant: "info" });
          return;
        }
        toast({ id: "tabs-dropped", title: dropNoticeWords(n), variant: "info" });
      }),
    [toast, active],
  );
}

/** The state an arrival at an old `/tabs/<id>/files` carries on a drawer layout. */
const FILES_ARRIVAL = filesDrawerState();
const filesArrival = (pathname: string, desktop: boolean) =>
  !desktop && tabAddressOf(pathname)?.files === true ? FILES_ARRIVAL : undefined;

/**
 * Keeps the invariants of the open tabs (docs/plans/chat-shell.design.md, section 4), and their
 * sync with the server. Mounted once, by the shell, on every width: the phone has no strip but
 * still keeps the tabs.
 *
 * - Arrive: the chat or file on screen has a tab (a file only in a folder that is listed, a space
 *   file only under a root that exists).
 * - Prune: a chat that answers 404 loses its tab, and an archived one once it is off screen; a file
 *   tab goes when its folder is no longer listed, a space file tab when its root is gone.
 * - Close: the tab a close moved off (`useStage().closeTab`) goes once that move commits.
 * - Sync: see `sync.ts`. A document from the server (or another window) that does not hold the
 *   content on screen gets it back as a tab at the end; that never navigates.
 */
export function useKeepStage(): void {
  const { spaceId, layout, remoteRev, change } = useLayoutStore();
  const location = useLocation();
  const { pathname } = location;
  const address = paneAddress(pathname, location.search);
  const navigate = useNavigate();
  const { toast } = useToast();
  const closing = closesTabOf(location.state);
  const active = contentOfPath(pathname);
  const activeRef = useRef(active);
  useLayoutEffect(() => {
    activeRef.current = active;
  });
  useSyncLayout(spaceId, activeRef);
  // An empty pane's address, `/tabs/<id>`: the tab it names, as a string the effect can key on.
  const tabAddress = tabAddressOf(pathname)?.tabId ?? null;
  // An old `/tabs/<id>/files` bookmark asks for Files: the drawer's entry rides on the replace
  // (the docked sidebar opens from the shell).
  const filesState = filesArrival(pathname, useIsDesktop());
  const contents = contentsOf(layout);
  const { threads, gone } = useTabThreads(contents);
  const workspaces = useWorkspaces().data;
  const listed = workspaces ? new Set(workspaces.map((w) => w.id)) : null;
  const roots = useSpaceRoots().data?.roots;
  const rootHandles = roots ? new Set(roots.map((r) => r.handle)) : null;
  const rootOf = (id: string) => parseSpaceTabId(id)?.split("/")[0] ?? null;
  const activeFile = active ? parseFileTabId(active) : null;
  const activeRoot = active ? rootOf(active) : null;
  // A file opens a tab once its folder is known to exist, a space file once its root is; until
  // the list is read it waits.
  const canOpen =
    (!activeFile || (listed?.has(activeFile.workspaceId) ?? false)) &&
    (activeRoot === null || (rootHandles?.has(activeRoot) ?? false));
  /** Chats known to be gone, per space: arriving at one again does not bring its tab back. */
  const goneSeen = useRef(new Set<string>());
  /** The arrival last counted, so a change from elsewhere only adds a missing tab back. */
  const arrived = useRef<string | null>(null);
  /**
   * The tab on stage before this navigation (not the one used most recently): a content arriving
   * fills its active pane when that is empty, so an empty pane left in another tab is never filled.
   */
  const onStage = useRef<string | null>(null);

  // A close's move committed: its tab goes now, once per history entry.
  useLayoutEffect(() => {
    if (!closing || closesDone.has(location.key)) return;
    closesDone.add(location.key);
    change((l) => closeTab(l, closing));
  }, [closing, location.key, change]);

  // Keyed on the URL and on changes from elsewhere, never on the layout itself: closing the tab on
  // stage changes the layout one render before the URL moves, and an effect on the layout would
  // put the tab straight back.
  useLayoutEffect(() => {
    if (!spaceId || (!active && !tabAddress)) {
      arrived.current = null;
      onStage.current = null;
      return;
    }
    if (!canOpen) {
      arrived.current = null;
      return;
    }
    if (active && goneSeen.current.has(`${spaceId}/${active}`)) return;
    const pane = paneOfAddress(address);
    const key = `${spaceId}/${active === null ? pathname : `${active}?${pane ?? ""}`}`;
    if (arrived.current === key) {
      // A change from elsewhere only adds the tab back when it is missing (a write here would be
      // echoed by the other window, or pushed against the device that wrote it). An empty pane's
      // address whose tab or pane went elsewhere follows it, without a write.
      if (active) {
        change((l) => (whereIs(l, active) ? l : openContent(l, active, "tab", Date.now()).layout));
      } else {
        const now = resolveArrival(layoutStore.read(spaceId).layout, address, onStage.current, 0);
        if (now.kind === "replace") void navigate(now.to, { replace: true, state: filesState });
      }
      return;
    }
    arrived.current = key;
    // A new arrival (multiplexing blueprint 2.5): its tab on stage with its pane active, filling
    // the empty active pane of the tab on stage before it, or a new tab.
    let arrival = null as Arrival | null;
    change((l) => {
      arrival = resolveArrival(l, address, onStage.current, Date.now());
      return arrival.kind === "stage" ? arrival.layout : l;
    });
    if (!arrival) return;
    if (arrival.kind === "stage") onStage.current = arrival.place.tabId;
    else if (arrival.kind === "replace") {
      void navigate(arrival.to, { replace: true, state: filesState });
    }
    else if (arrival.kind === "refused") {
      toast({ id: "panes-refused", title: refusalWords(arrival.refused), variant: "info" });
    }
  }, [spaceId, active, tabAddress, pathname, address, canOpen, remoteRev, change, navigate, toast, filesState]);

  const goneKey = [...gone].join(" ");
  // On screen: every pane of the tab on stage, a pane hidden by zoom too (it is mounted, and the
  // zoom ends at a click), never only the focused one. An archived chat on screen keeps its pane.
  const stagePlace = placeOfPath(layout, address);
  const stageTab = stagePlace ? tabOf(layout, stagePlace.tabId) : null;
  const onScreen = new Set(
    stageTab ? leavesOf(stageTab.root).flatMap((l) => (l.c ? [l.c] : [])) : [],
  );
  if (active) onScreen.add(active);
  const dropKey = contents
    .filter((c) => {
      const file = parseFileTabId(c);
      if (file) return listed !== null && !listed.has(file.workspaceId);
      const root = rootOf(c);
      if (root !== null) return rootHandles !== null && !rootHandles.has(root);
      return gone.has(c) || (!onScreen.has(c) && threads.get(c)?.archived === true);
    })
    .join(" ");
  useEffect(() => {
    for (const id of goneKey.split(" ")) if (id) goneSeen.current.add(`${spaceId}/${id}`);
    if (!dropKey || !spaceId) return;
    const before = layoutStore.read(spaceId).layout;
    const place = placeOfPath(before, address);
    change((l) => prune(l, dropKey.split(" ")));
    // The pane the address names went (a deleted chat in a group): the address follows the tab's
    // new focus pane, replaced, so a reload never lands on the dead chat.
    const after = layoutStore.read(spaceId).layout;
    const tab = place ? tabOf(after, place.tabId) : null;
    if (tab && !findLeaf(tab.root, place!.leafId)) {
      void navigate(urlOfTab(tab, after), { replace: true });
    }
  }, [spaceId, goneKey, dropKey, change, address, navigate]);
}
