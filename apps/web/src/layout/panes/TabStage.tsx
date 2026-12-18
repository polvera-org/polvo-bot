import { Button, SplitView } from "@polvo/ui";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useBlocker, useLocation, useMatches, useSearchParams, type UIMatch } from "react-router";

import { LeaveDialog } from "../../components/LeaveGuard";
import { useViewport } from "../../lib/viewport";
import { ChatPane } from "../../routes/chat/ThreadScreen";
import { FilePane, NotAFolderFile } from "../../routes/folders/FileScreen";
import { NotASpaceFile, SpaceFilePane } from "../../routes/folders/SpaceFileScreen";
import { ChangePane } from "../../routes/folders/ChangePane";
import { changeContentId, parseChangeContentId, parseChangeUrl } from "../../routes/folders/changeUrls";
import { parseSpaceFileUrl, parseSpaceTabId, spaceTabId } from "../../routes/folders/spaceUrls";
import { fileTabId, parseFileTabId, parseFileUrl } from "../../routes/folders/urls";
import { paneAddress } from "./address";
import { EmptyPane } from "./EmptyPane";
import { answer, describeDirty, isPassing, reportDirty, useGuard } from "./guard";
import { PaneSlot, usePaneHosts, usePaneKeys } from "./hosts";
import {
  OpenBesideContext,
  PaneContext,
  PaneDirtyContext,
  type OpenBeside,
  type PaneInfo,
} from "./paneContext";
import { PaneFrame } from "./PaneFrame";
import { PairsStage, pairView } from "./PhoneStage";
import { setStageSize } from "./stageSize";
import { layoutStore, useLayoutStore } from "./store";
import { staysOnTab, useStageLayout } from "./usePanes";
import { useStage, type Stage, type StagePane, type StageTab } from "./useStage";
import { emptyPaneWords } from "./words";
import { useZoom } from "./zoom";
import type { PaneNode } from "./tree";

/** Ids of the stage's child routes (`./index.tsx`): which kind of content the address names. */
export const STAGE_ROUTE = {
  chat: "stage-chat",
  spaceFile: "stage-space-file",
  file: "stage-file",
  /** `/folders/chat/<threadId>/changes/<folder>/<path>`: a chat's change to one file. */
  change: "stage-change",
  /** `/tabs/<tabId>`: a tab whose active pane is empty. */
  tabs: "stage-tabs",
} as const;

/** What the address puts on stage: a pane's content and how to draw it, or a notice. */
interface Staged {
  /** The content id (the grammar of `layout/panes/address.ts`); null for a notice. */
  content: string | null;
  node: ReactNode;
}

function stagedOf(match: UIMatch | undefined, pathname: string, openChanges: boolean): Staged {
  // An empty pane is only ever drawn from the layout; until its tab is read, nothing.
  if (match?.id === STAGE_ROUTE.tabs) return { content: null, node: null };
  if (match?.id === STAGE_ROUTE.chat) {
    const threadId = match.params.threadId ?? "";
    return { content: threadId, node: <ChatPane threadId={threadId} openChanges={openChanges} /> };
  }
  if (match?.id === STAGE_ROUTE.spaceFile) {
    const path = parseSpaceFileUrl(pathname);
    if (path === null) return { content: null, node: <NotASpaceFile /> };
    return { content: spaceTabId(path), node: <SpaceFilePane path={path} /> };
  }
  if (match?.id === STAGE_ROUTE.change) {
    const change = parseChangeUrl(pathname);
    if (change === null) return { content: null, node: <NotAFolderFile /> };
    return { content: changeContentId(change), node: <ChangePane {...change} /> };
  }
  const file = parseFileUrl(pathname);
  if (file === null) return { content: null, node: <NotAFolderFile /> };
  return {
    content: fileTabId(file.workspaceId, file.path),
    node: <FilePane workspaceId={file.workspaceId} path={file.path} />,
  };
}

/** The screen of a pane's content (a content id, multiplexing blueprint 2.1). */
function screenOf(content: string, openChanges: boolean): ReactNode {
  const change = parseChangeContentId(content);
  if (change) return <ChangePane {...change} />;
  const file = parseFileTabId(content);
  if (file) return <FilePane workspaceId={file.workspaceId} path={file.path} />;
  const space = parseSpaceTabId(content);
  if (space !== null) return <SpaceFilePane path={space} />;
  return <ChatPane threadId={content} openChanges={openChanges} />;
}

/** A pane to draw: its id, what it shows, and how its header names it. */
interface Drawn {
  leafId: string;
  node: ReactNode;
  pane: StagePane | null;
}

/** The React key of a node of the tree: a pane's id, a split's first pane's. */
function nodeKey(node: PaneNode): string {
  let n = node;
  while (n.t === "split") n = n.kids[0]!;
  return node.t === "leaf" ? `leaf:${n.id}` : `split:${n.id}`;
}

/** The tree of a group as nested `SplitView`s, each pane an empty slot its host moves into. */
function PaneTree({
  node,
  path,
  nameOf,
  slot,
}: {
  node: PaneNode;
  path: readonly number[];
  /** A pane's short name (its header's), for the borders' names. */
  nameOf: (leafId: string) => string;
  slot: (leafId: string) => ReactNode;
}) {
  const { resize } = useStage();
  if (node.t === "leaf") return slot(node.id);
  return (
    <SplitView
      dir={node.dir}
      sizes={node.sizes}
      label={splitLabel(node, nameOf)}
      minPx={{ row: 200, col: 120 }}
      onResize={(index, share) => resize(path, index, share)}
    >
      {node.kids.map((kid, i) => (
        <PaneTree key={nodeKey(kid)} node={kid} path={[...path, i]} nameOf={nameOf} slot={slot} />
      ))}
    </SplitView>
  );
}

/** A pane's short name in `tab`: its header's. */
const nameOf =
  (tab: StageTab) =>
  (leafId: string): string => {
    const pane = tab.panes.find((p) => p.leafId === leafId);
    return pane?.chat?.label ?? emptyPaneWords.label;
  };

/** The first pane of a node, in reading order. */
const firstLeaf = (node: PaneNode): string =>
  node.t === "leaf" ? node.id : firstLeaf(node.kids[0]!);

/**
 * What a split's borders are called: the panes they lie between, each side by its first pane
 * ("between Lesson Writer and Researcher"; the kit says "Resize …", and "border 2 of 3" when there
 * are more), so nested borders never share one name.
 */
export function splitLabel(
  node: Extract<PaneNode, { t: "split" }>,
  nameOf: (leafId: string) => string,
): string {
  const names = node.kids.map((k) => nameOf(firstLeaf(k)));
  return `between ${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * The stage for every address that is a pane's content (a chat, a folder file, a space file): the
 * tab on stage, drawn as its tree of panes (multiplexing blueprint 2.5 and 2.6). A layout route,
 * so it stays mounted while the address moves between those screens.
 *
 * - A plain tab is its one pane, with no header: as a tab always looked. An address that is not
 *   (yet) a pane of the layout draws its screen alone the same way.
 * - A group is its tree through `SplitView`, each pane in a `PaneFrame` (header, active styling).
 *   On a phone or a tablet its panes are drawn two at a time (`PhoneStage`, blueprint 2.13).
 * - Every pane screen renders through a portal into a host of its own (`hosts.tsx`), so a split,
 *   a close or a zoom never remounts one.
 *
 * It reads the address for the pane screens (they take props), passes `?prs=open` to the active
 * chat and drops it from the address, and holds the page's one guard on unsaved text: leaving the
 * tab asks while a pane reports some (`usePaneDirty`); moving between its panes does not.
 */
export function TabStage() {
  const match = useMatches().at(-1);
  const { pathname } = useLocation();
  const viewport = useViewport();
  const phone = viewport === "phone";
  const openChanges = useOpenChanges(match);
  const stage = useStage();
  const staged = stagedOf(match, pathname, openChanges);
  const { tab, activeLeafId } = useHeldTab(stage, staged.content);
  // A group on a phone or a tablet is drawn in pairs, never as its tree.
  const paired = tab !== null && tab.group && viewport !== "desktop";
  const grouped = tab !== null && tab.group && !paired;
  const zoomAsked = useZoom(tab?.id ?? null);
  const pair = paired ? pairView(tab, activeLeafId, zoomAsked, null) : null;

  // The panes to draw: the address alone until it is a pane of the layout, else the tab's panes
  // (in pairs: the two on screen).
  const drawn: Drawn[] = tabPanes(
    tab,
    activeLeafId,
    pair ? new Set(pair.leaves.map((l) => l.id)) : null,
    staged,
    openChanges,
  );
  const keys = usePaneKeys(drawn.map((d) => d.leafId));
  const hostOf = usePaneHosts(keys);
  const host = (leafId: string) => hostOf(keys.byLeaf[leafId]!);
  const box = useStageBox();

  const slot = (leafId: string) => <PaneSlot key={`slot:${leafId}`} host={host(leafId)} />;
  // A zoomed pane shows alone; the others stay mounted, off the page (their hosts in no slot).
  const zoomed = grouped && tab?.panes.some((p) => p.leafId === zoomAsked) ? zoomAsked : null;
  let tree: ReactNode = slot(drawn[0]!.leafId);
  if (grouped && zoomed !== null) {
    tree = (
      <>
        {slot(zoomed)}
        <ZoomLine tab={tab} zoomed={zoomed} />
      </>
    );
  } else if (grouped) {
    tree = <PaneTree node={tab.root} path={[]} nameOf={nameOf(tab)} slot={slot} />;
  } else if (paired) {
    tree = (
      <PairsStage
        tab={tab}
        activeLeafId={activeLeafId}
        zoomed={zoomAsked}
        side={viewport === "tablet"}
        slot={slot}
      />
    );
  }

  return (
    <PaneDirtyContext.Provider value={reportDirty}>
      {/* The tree first: its slots take the hosts in before the screens' own effects run. */}
      <div ref={box} className={grouped || paired ? "panes panes--group" : "panes"}>
        {tree}
      </div>
      {drawn.map((d) =>
        createPortal(
          <PaneScreen
            tab={tab}
            leafId={d.leafId}
            active={!(grouped || paired) || d.leafId === activeLeafId}
            grouped={grouped || paired}
            shown={zoomed === null || d.leafId === zoomed}
            pairs={paired ? { alone: pair?.leaves.length === 1 } : undefined}
            pane={d.pane}
            open={stage.open}
            phone={phone}
          >
            {d.node}
          </PaneScreen>,
          host(d.leafId),
          keys.byLeaf[d.leafId],
        ),
      )}
      <StageGuard
        order={drawn.map((d) => d.leafId)}
        activeLeafId={activeLeafId}
        stageTabId={tab?.id ?? null}
      />
    </PaneDirtyContext.Provider>
  );
}

/**
 * A child's chat links to its lead's with `?prs=open`: the pull requests are in the Changes sheet,
 * so it opens where it was pointed to. The address is read once and then dropped, so a `/clear`
 * (which mounts the frame afresh), a reload or a way back does not open it again.
 */
function useOpenChanges(match: UIMatch | undefined): boolean {
  const [params, setParams] = useSearchParams();
  const openChanges = match?.id === STAGE_ROUTE.chat && params.get("prs") === "open";
  useEffect(() => {
    if (!openChanges) return;
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.delete("prs");
        return next;
      },
      { replace: true },
    );
  }, [openChanges, setParams]);
  return openChanges;
}

/** The stage's box, measured on each resize for the readable-size guard on splitting. */
function useStageBox() {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setStageSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return () => setStageSize(null);
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => {
      watch.disconnect();
      setStageSize(null);
    };
  }, []);
  return box;
}

/**
 * Unsaved text in the panes on stage: the one question on the page. The address leaving the tab
 * asks (a move between its panes, or a content that fills its empty active pane, does not); a
 * close action asks through `guard.ask`. Both show here.
 */
function StageGuard({
  order,
  activeLeafId,
  stageTabId,
}: {
  order: readonly string[];
  activeLeafId: string | null;
  stageTabId: string | null;
}) {
  const layout = useStageLayout();
  const guard = useGuard();
  const { spaceId } = useLayoutStore();
  const asking = describeDirty(guard.dirty, order, activeLeafId);
  const question = guard.question?.description ?? null;
  // what the question says stays while it closes, after the pane that asked has gone
  const [said, setSaid] = useState("");
  const shown = question ?? asking;
  if (shown !== null && shown !== said) setSaid(shown);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      asking !== null &&
      !isPassing() &&
      paneAddress(currentLocation.pathname, currentLocation.search) !==
        paneAddress(nextLocation.pathname, nextLocation.search) &&
      !staysOnTab(
        // read now: a split or a fill writes the layout and moves the address in one go, before
        // this component has drawn the new layout
        spaceId ? layoutStore.read(spaceId).layout : layout,
        paneAddress(nextLocation.pathname, nextLocation.search),
        stageTabId,
      ),
  );
  return (
    <LeaveDialog
      open={blocker.state === "blocked" || question !== null}
      description={shown ?? said}
      onStay={() => (question !== null ? answer(false) : blocker.reset?.())}
      onLeave={() => (question !== null ? answer(true) : blocker.proceed?.())}
    />
  );
}

/** Over a zoomed pane: which pane of how many it is, and the way back to all of them. */
function ZoomLine({ tab, zoomed }: { tab: StageTab; zoomed: string }) {
  const { toggleZoom } = useStage();
  const at = tab.panes.findIndex((p) => p.leafId === zoomed);
  return (
    <div className="pane-zoomed">
      <span>
        Zoomed · pane {at + 1} of {tab.panes.length}
      </span>
      <Button size="sm" variant="ghost" onClick={() => toggleZoom(zoomed)}>
        Show all
      </Button>
    </div>
  );
}

/** The tab on stage as the last render saw it: its id and the contents of its panes. */
interface Held {
  tabId: string;
  contents: readonly string[];
}

/**
 * The tab on stage, from the address; and while the address still names a pane that a close just
 * took out of that tab (the layout changes a moment before the address follows), still that tab,
 * so its other panes never unmount in between. A content new to the layout is drawn alone until
 * its tab exists, as before.
 */
function useHeldTab(
  stage: Pick<Stage, "activeTab" | "activeLeafId" | "tabs">,
  content: string | null,
): { tab: StageTab | null; activeLeafId: string | null } {
  const [held, setHeld] = useState<Held | null>(null);
  const now = stage.activeTab;
  if (now) {
    const contents = now.panes.flatMap((p) => (p.content === null ? [] : [p.content]));
    if (held?.tabId !== now.id || held.contents.join("\n") !== contents.join("\n")) {
      setHeld({ tabId: now.id, contents });
    }
    return { tab: now, activeLeafId: stage.activeLeafId };
  }
  const still =
    held && content !== null && held.contents.includes(content)
      ? (stage.tabs.find((t) => t.id === held.tabId) ?? null)
      : null;
  return { tab: still, activeLeafId: still?.focus ?? null };
}

/** The panes the stage draws, in reading order. */
function tabPanes(
  tab: StageTab | null,
  activeLeafId: string | null,
  only: ReadonlySet<string> | null,
  staged: Staged,
  openChanges: boolean,
): Drawn[] {
  if (!tab) {
    // The address alone: its tab and pane are its content until the layout holds it.
    return [{ leafId: staged.content ?? "", node: staged.node, pane: null }];
  }
  const panes = only ? tab.panes.filter((p) => only.has(p.leafId)) : tab.panes;
  return panes.map((p) => ({
    leafId: p.leafId,
    pane: p,
    node:
      p.content === null ? (
        <EmptyPane leafId={p.leafId} />
      ) : (
        screenOf(p.content, openChanges && p.leafId === activeLeafId)
      ),
  }));
}

/** One pane's screen, told where it is drawn (`PaneContext`), in its frame. */
function PaneScreen({
  tab,
  leafId,
  active,
  grouped,
  shown,
  pane,
  pairs,
  open,
  phone,
  children,
}: {
  tab: StageTab | null;
  leafId: string;
  active: boolean;
  grouped: boolean;
  shown: boolean;
  pane: StagePane | null;
  pairs: PaneInfo["pairs"];
  open: Stage["open"];
  phone: boolean;
  children: ReactNode;
}) {
  const tabId = tab?.id ?? leafId;
  const alone = pairs?.alone;
  const info = useMemo<PaneInfo>(
    () => ({ tabId, leafId, active, grouped, shown, ...(alone === undefined ? {} : { pairs: { alone } }) }),
    [tabId, leafId, active, grouped, shown, alone],
  );
  // A phone does not split: a plain tab. A screen drawn alone, before its tab exists, has no pane
  // to split from (its `leafId` is its content).
  const latest = useRef({ open, phone, tab, leafId });
  useLayoutEffect(() => {
    latest.current = { open, phone, tab, leafId };
  });
  const beside = useCallback<OpenBeside>((content) => {
    const now = latest.current;
    if (now.phone || now.tab === null) now.open(content, "tab");
    else now.open(content, "right", now.leafId);
  }, []);
  return (
    <PaneContext.Provider value={info}>
      <OpenBesideContext.Provider value={beside}>
        <PaneFrame tab={tab} pane={pane} info={info}>
          {children}
        </PaneFrame>
      </OpenBesideContext.Provider>
    </PaneContext.Provider>
  );
}
