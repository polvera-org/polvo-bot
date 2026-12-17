import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useBlocker, useLocation, useMatches, useSearchParams, type UIMatch } from "react-router";

import { LeaveDialog } from "../../components/LeaveGuard";
import { ChatPane } from "../../routes/chat/ThreadScreen";
import { FilePane, NotAFolderFile } from "../../routes/folders/FileScreen";
import { NotASpaceFile, SpaceFilePane } from "../../routes/folders/SpaceFileScreen";
import { parseSpaceFileUrl, spaceTabId } from "../../routes/folders/spaceUrls";
import { fileTabId, parseFileUrl } from "../../routes/folders/urls";
import { PaneContext, PaneDirtyContext, type PaneInfo } from "./paneContext";

/** Ids of the stage's child routes (`./index.tsx`): which kind of content the address names. */
export const STAGE_ROUTE = {
  chat: "stage-chat",
  spaceFile: "stage-space-file",
  file: "stage-file",
} as const;

/** What the address puts on stage: a pane's content and how to draw it, or a notice. */
interface Staged {
  /** The content id (the grammar of `layout/panes/address.ts`); null for a notice. */
  content: string | null;
  node: ReactNode;
}

function stagedOf(match: UIMatch | undefined, pathname: string, openChanges: boolean): Staged {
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

/**
 * The stage for every address that is a pane's content (a chat, a folder file, a space file): the
 * tab on stage, drawn as its one pane. A layout route, so it stays mounted while the address moves
 * between those screens. It reads the address for the pane screens (they take props), passes
 * `?prs=open` to the chat and drops it from the address, and holds the page's one guard on unsaved
 * text: leaving the tab asks while a pane reports some (`usePaneDirty`).
 *
 * Today a tab is one pane, so the pane is always active, shown and alone, and its tab and leaf are
 * its content id. The multiplexing blueprint, sections 2.5 and 2.6.
 */
export function TabStage() {
  const match = useMatches().at(-1);
  const { pathname } = useLocation();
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

  const staged = stagedOf(match, pathname, openChanges);
  const content = staged.content;
  const pane = useMemo<PaneInfo | null>(
    () =>
      content === null
        ? null
        : { tabId: content, leafId: content, active: true, grouped: false, shown: true },
    [content],
  );

  // Unsaved text, by pane: the one question on the page.
  const [dirty, setDirty] = useState<ReadonlyMap<string, string>>(new Map());
  const report = useCallback((leafId: string, description: string | null) => {
    setDirty((before) => {
      if ((before.get(leafId) ?? null) === description) return before;
      const next = new Map(before);
      if (description === null) next.delete(leafId);
      else next.set(leafId, description);
      return next;
    });
  }, []);
  const asking = dirty.values().next().value ?? null;
  // what the question says stays while it closes, after the pane that asked has gone
  const [said, setSaid] = useState("");
  if (asking !== null && asking !== said) setSaid(asking);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      asking !== null && currentLocation.pathname !== nextLocation.pathname,
  );

  return (
    <PaneDirtyContext.Provider value={report}>
      <PaneContext.Provider value={pane}>{staged.node}</PaneContext.Provider>
      <LeaveDialog
        open={blocker.state === "blocked"}
        description={asking ?? said}
        onStay={() => blocker.reset?.()}
        onLeave={() => blocker.proceed?.()}
      />
    </PaneDirtyContext.Provider>
  );
}
