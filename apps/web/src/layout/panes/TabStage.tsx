import { SplitView } from "@polvo/ui";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useBlocker, useLocation, useMatches, useSearchParams, type UIMatch } from "react-router";

import { LeaveDialog } from "../../components/LeaveGuard";
import { useIsPhone } from "../../lib/viewport";
import { ChatPane } from "../../routes/chat/ThreadScreen";
import { FilePane, NotAFolderFile } from "../../routes/folders/FileScreen";
import { NotASpaceFile, SpaceFilePane } from "../../routes/folders/SpaceFileScreen";
import { parseSpaceFileUrl, parseSpaceTabId, spaceTabId } from "../../routes/folders/spaceUrls";
import { fileTabId, parseFileTabId, parseFileUrl } from "../../routes/folders/urls";
import { EmptyPane } from "./EmptyPane";
import { answer, describeDirty, isPassing, reportDirty, useGuard } from "./guard";
import { PaneSlot, usePaneHosts, usePaneKeys } from "./hosts";
import { PaneContext, PaneDirtyContext, type PaneInfo } from "./paneContext";
import { PaneFrame } from "./PaneFrame";
import { setStageSize } from "./stageSize";
import { staysOnTab, useStageLayout } from "./usePanes";
import { useStage, type StagePane, type StageTab } from "./useStage";
import { emptyPaneWords } from "./words";
import type { PaneNode } from "./tree";

/** Ids of the stage's child routes (`./index.tsx`): which kind of content the address names. */
export const STAGE_ROUTE = {
  chat: "stage-chat",
  spaceFile: "stage-space-file",
  file: "stage-file",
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
  const file = parseFileUrl(pathname);
  if (file === null) return { content: null, node: <NotAFolderFile /> };
  return {
    content: fileTabId(file.workspaceId, file.path),
    node: <FilePane workspaceId={file.workspaceId} path={file.path} />,
  };
}

/** The screen of a pane's content (a content id, multiplexing blueprint 2.1). */
function screenOf(content: string, openChanges: boolean): ReactNode {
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
 *   On a phone only the active pane shows, alone (the phone's pairs come later).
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
  const phone = useIsPhone();
  const [params, setParams] = useSearchParams();
  // A child's chat links to its lead's with `?prs=open`: the pull requests are in the Changes
  // sheet, so it opens where it was pointed to. The address is read once and then dropped, so a
  // `/clear` (which mounts the frame afresh), a reload or a way back does not open it again.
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

  const { activeTab: tab, activeLeafId } = useStage();
  const layout = useStageLayout();
  const staged = stagedOf(match, pathname, openChanges);
  const grouped = tab !== null && tab.group && !phone;

  // The panes to draw: the address alone until it is a pane of the layout, else the tab's panes
  // (on a phone only the active one).
  const drawn: Drawn[] = tabPanes(tab, activeLeafId, phone, staged, openChanges);
  const keys = usePaneKeys(drawn.map((d) => d.leafId));
  const hostOf = usePaneHosts(keys);
  const host = (leafId: string) => hostOf(keys.byLeaf[leafId]!);

  // Unsaved text, by pane: the one question on the page.
  const guard = useGuard();
  const order = drawn.map((d) => d.leafId);
  const asking = describeDirty(guard.dirty, order, activeLeafId);
  const question = guard.question?.description ?? null;
  // what the question says stays while it closes, after the pane that asked has gone
  const [said, setSaid] = useState("");
  const shown = question ?? asking;
  if (shown !== null && shown !== said) setSaid(shown);
  const stageTabId = tab?.id ?? null;
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      asking !== null &&
      !isPassing() &&
      currentLocation.pathname !== nextLocation.pathname &&
      !staysOnTab(layout, nextLocation.pathname, stageTabId),
  );

  // The stage's size, for the readable-size guard on splitting.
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

  const slot = (leafId: string) => <PaneSlot key={`slot:${leafId}`} host={host(leafId)} />;

  return (
    <PaneDirtyContext.Provider value={reportDirty}>
      {/* The tree first: its slots take the hosts in before the screens' own effects run. */}
      <div ref={box} className={grouped ? "panes panes--group" : "panes"}>
        {grouped && tab ? (
          <PaneTree node={tab.root} path={[]} nameOf={nameOf(tab)} slot={slot} />
        ) : (
          slot(drawn[0]!.leafId)
        )}
      </div>
      {drawn.map((d) =>
        createPortal(
          <PaneScreen
            tab={tab}
            leafId={d.leafId}
            active={!grouped || d.leafId === activeLeafId}
            grouped={grouped}
            pane={d.pane}
          >
            {d.node}
          </PaneScreen>,
          host(d.leafId),
          keys.byLeaf[d.leafId],
        ),
      )}
      <LeaveDialog
        open={blocker.state === "blocked" || question !== null}
        description={shown ?? said}
        onStay={() => (question !== null ? answer(false) : blocker.reset?.())}
        onLeave={() => (question !== null ? answer(true) : blocker.proceed?.())}
      />
    </PaneDirtyContext.Provider>
  );
}

/** The panes the stage draws, in reading order. */
function tabPanes(
  tab: StageTab | null,
  activeLeafId: string | null,
  phone: boolean,
  staged: Staged,
  openChanges: boolean,
): Drawn[] {
  if (!tab) {
    // The address alone: its tab and pane are its content until the layout holds it.
    return [{ leafId: staged.content ?? "", node: staged.node, pane: null }];
  }
  const panes = phone && tab.group ? tab.panes.filter((p) => p.leafId === activeLeafId) : tab.panes;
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
  pane,
  children,
}: {
  tab: StageTab | null;
  leafId: string;
  active: boolean;
  grouped: boolean;
  pane: StagePane | null;
  children: ReactNode;
}) {
  const tabId = tab?.id ?? leafId;
  const info = useMemo<PaneInfo>(
    () => ({ tabId, leafId, active, grouped, shown: true }),
    [tabId, leafId, active, grouped],
  );
  return (
    <PaneContext.Provider value={info}>
      <PaneFrame tab={tab} pane={pane} info={info}>
        {children}
      </PaneFrame>
    </PaneContext.Provider>
  );
}
