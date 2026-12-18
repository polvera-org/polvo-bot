import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { FolderIcon } from "@phosphor-icons/react/dist/csr/Folder";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { Fab, Icon, IconButton } from "@polvo/ui";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Outlet, useLocation, useMatches, useNavigate } from "react-router";

import { useKeepThreadsFresh, usePushPresence } from "../api";
import { useRecordNav } from "../lib/navLedger";
import { useNotificationClicks } from "../lib/push";
import { useViewport, type Viewport } from "../lib/viewport";
import { FoldersPane } from "../routes/folders/FoldersSidebar";
import { BarSlot } from "./barSlot";
import { CallBar, useCallBarShown } from "./CallBar";
import { FilesDrawer, useFilesDrawerControl } from "./FilesDrawer";
import { FilesPanelContext } from "./filesPanel";
import { JumpSheet } from "./JumpSheet";
import { LiveCallProvider } from "./LiveCall";
import { PlaceStrip } from "./MainDock";
import { MenuButton } from "./MenuButton";
import { tabAddressOf } from "./panes/address";
import { DropPreview } from "./panes/DropPreview";
import { PhoneHeader } from "./panes/PhoneStage";
import { useKeepStage } from "./panes/useStage";
import { NavDrawer, NavDrawerProvider, useNavDrawerControl } from "./NavDrawer";
import { Roster } from "./Roster";
import { ScreenReport } from "./ScreenReport";
import { SidebarHandle } from "./SidebarHandle";
import { SidebarRoot } from "./sidebarRoot";
import { placeOf } from "./places";
import { sidebarOf } from "./sidebars";
import { defaultWidth, FILES_DEFAULT, RIGHT_FILES_SIDEBAR, useSidebarWidths } from "./sidebarWidth";
import { SpaceSwitcher } from "./SpaceSwitcher";
import { TopBar } from "./TopBar";
import { useFilesPanelControl } from "./useFilesPanelControl";

/**
 * A route can ask for the whole width on a tablet by setting `handle: { focus: true }` in its
 * route object (a canvas, an editor with a side panel). On a phone every deep screen already has
 * it; on a desktop there is room for both.
 */
export interface RouteHandle {
  focus?: boolean;
}

const wantsFocus = (handle: unknown): boolean =>
  typeof handle === "object" && handle !== null && (handle as RouteHandle).focus === true;

/**
 * The app frame: a strip of the places on the far left, the chat list, and whatever you opened
 * (docs/design/ux.md, "Roster + stage"), under a bar with the open chats as tabs
 * (docs/plans/chat-shell.design.md). On a phone the strip and the place's sidebar are a drawer the
 * hamburger opens (`NavDrawer`), and there is no tab bar: a chat's own header lists the open chats.
 *
 * Which pane shows at which width is CSS only (`layout.css`): both are always rendered, so the
 * list keeps its scroll position and its live states while you are somewhere else.
 *
 * The sidebar belongs to the place you are in (`sidebars.tsx`): on tablet and desktop a place with
 * a sidebar of its own (Settings) shows it under the band instead of the agents; every other
 * place, and the phone, shows the agents. The agents stay mounted, hidden, so coming back to them
 * finds them as they were. Its right edge can be dragged to make it narrower or wider
 * (`SidebarHandle`); the width is kept per device.
 *
 * A voice call lives here too (`LiveCallProvider`), above the routes, so it goes on wherever the
 * owner goes; away from its screen the call bar shows at the top of the chat list, or at the top
 * of the window where the list is not shown. While it is live, `ScreenReport` tells its agent
 * what the owner sees.
 */
export function Shell() {
  return (
    <LiveCallProvider>
      <ScreenReport />
      <Frame />
    </LiveCallProvider>
  );
}

/**
 * The sidebars' side of the frame: the place's own sidebar where there is room for one beside the
 * page (null for the agents), the list it shows for `PageScaffold` (null where it is not beside
 * the page), their resizable edges, and the files sidebar's (`docked`, desktop in the Workspace).
 * A drag shows its width on the frame element directly (no render per move, `SidebarHandle`); its
 * end commits it to `useSidebarWidths`, which also keeps the two from squeezing the stage.
 */
function useSidebar(pathname: string, viewport: Viewport, focus: boolean, docked: boolean) {
  const phone = viewport === "phone";
  const sidebar = phone ? null : sidebarOf(pathname);
  const sidebarRoot = sidebar && !(viewport === "tablet" && focus) ? sidebar.root : null;
  const sized = viewport === "tablet" ? "tablet" : "desktop";
  const { left, right } = useSidebarWidths(sized, docked);
  const [resizing, setResizing] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const previewLeft = useCallback(
    (w: number) => frameRef.current?.style.setProperty("--shell-side-w", `${w}px`),
    [],
  );
  const previewRight = useCallback(
    (w: number) => frameRef.current?.style.setProperty("--shell-files-w", `${w}px`),
    [],
  );
  // A picked or clamped width only; without one the frame's own widths apply (layout.css). A
  // width the window forced narrower than the default is written too, so the CSS never wins.
  const frameStyle: CSSProperties | undefined = phone
    ? undefined
    : {
        ...(left.picked !== null || left.shown !== defaultWidth(sized)
          ? { "--shell-side-w": `${left.shown}px` }
          : {}),
        ...(docked && (right.picked !== null || right.shown !== FILES_DEFAULT)
          ? { "--shell-files-w": `${right.shown}px` }
          : {}),
      } as CSSProperties;
  const handle = phone ? null : (
    <SidebarHandle
      width={left}
      otherWidth={docked ? right.shown : 0}
      onDragging={setResizing}
      onPreview={previewLeft}
    />
  );
  const filesHandle = (
    <SidebarHandle
      width={right}
      side="right"
      spec={RIGHT_FILES_SIDEBAR}
      otherWidth={left.shown}
      label="Resize the files sidebar"
      onDragging={setResizing}
      onPreview={previewRight}
    />
  );
  return {
    sidebar,
    sidebarRoot,
    // The aside's name: the place's sidebar's, or the agents'.
    label: sidebar?.label ?? "Agents",
    body: sidebar ? <sidebar.Body /> : null,
    frameRef,
    frameStyle,
    resizing,
    handle,
    filesHandle,
  };
}

function Frame() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const viewport = useViewport();
  const phone = viewport === "phone";
  const focus = useMatches().some((m) => wantsFocus(m.handle));
  // The call bar: in the chat list, or over everything where the list is hidden.
  const calling = useCallBarShown();
  const callOnTop = calling && (phone || (viewport === "tablet" && focus));
  // The jump sheet is open "at" a path: arriving anywhere else closes it without an effect.
  const [jumpAt, setJumpAt] = useState<string | null>(null);
  const jumping = jumpAt === pathname;
  // The end of the top bar, where the screen on stage portals its controls.
  const [barSlot, setBarSlot] = useState<HTMLElement | null>(null);
  const desktop = viewport === "desktop";
  const inWorkspace = placeOf(pathname) === "chats";
  // Files: a docked right sidebar on desktop, a right drawer on phone and tablet, in the Workspace.
  const filesDrawer = useFilesDrawerControl(!desktop, inWorkspace);
  const files = useFilesPanelControl({ desktop, inWorkspace, drawer: filesDrawer });
  const { sidebar, sidebarRoot, label, body, frameRef, frameStyle, resizing, handle, filesHandle } =
    useSidebar(pathname, viewport, focus, files.docked);
  // An old `/tabs/<id>/files` bookmark: the arrival replaces it by the tab's address, and Files
  // opens (the drawer's own entry comes with that replace, `useKeepStage`).
  const legacyFiles = tabAddressOf(pathname)?.files === true;
  const openFiles = files.control.open;
  useEffect(() => {
    if (legacyFiles && desktop) openFiles();
  }, [legacyFiles, desktop, openFiles]);
  useRecordNav();
  const nav = useNavDrawerControl(phone);
  useKeepThreadsFresh();
  usePushPresence();
  useNotificationClicks();
  useKeepStage();

  // Ctrl/Cmd+K anywhere opens the jump sheet.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setJumpAt((at) => (at === pathname ? null : pathname));
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [pathname]);

  const cls = [
    "shell",
    pathname === "/" && "shell--home",
    files.docked && "shell--files",
    focus && "shell--focus",
    callOnTop && "shell--call-top",
    resizing && "shell--resizing",
  ]
    .filter(Boolean)
    .join(" ");
  const newAgent = () => void navigate("/agents/new");

  return (
    <FilesPanelContext.Provider value={files.control}>
      <NavDrawerProvider control={nav.control}>
        <div ref={frameRef} className={cls} style={frameStyle}>
          {callOnTop ? <CallBar place="top" /> : null}
          <aside className="shell__roster" aria-label={label}>
            <header className="roster__bar">
              {phone ? <MenuButton /> : null}
              <SpaceSwitcher />
              <IconButton
                className="on-band"
                icon={<Icon icon={MagnifyingGlassIcon} />}
                aria-label="Search"
                onClick={() => setJumpAt(pathname)}
              />
              {phone || sidebar ? null : (
                <IconButton
                  className="on-band"
                  icon={<Icon icon={PlusIcon} />}
                  aria-label="New agent"
                  onClick={newAgent}
                />
              )}
              {phone ? (
                <IconButton
                  className="on-band"
                  icon={<Icon icon={FolderIcon} />}
                  aria-label="Files"
                  aria-controls={filesDrawer.id}
                  aria-expanded={filesDrawer.isOpen}
                  onClick={filesDrawer.open}
                />
              ) : null}
            </header>
            {calling && !callOnTop ? <CallBar place="side" /> : null}
            {body}
            <div className="roster__scroll polvo-scroll" hidden={sidebar !== null}>
              <Roster />
            </div>
            {phone ? (
              <div className="roster__fab">
                <Fab icon={<Icon icon={PlusIcon} />} label="New agent" onClick={newAgent} />
              </div>
            ) : null}
            {handle}
          </aside>
          {phone ? null : <PlaceStrip className="shell__strip" />}
          {phone ? null : <TopBar contextRef={setBarSlot} />}
          <PhoneHeader />
          {/* Focusable from code only: where focus goes when what held it is gone (the call bar). */}
          <main className="shell__stage" id="shell-stage" tabIndex={-1}>
            <BarSlot.Provider value={phone ? null : barSlot}>
              <SidebarRoot.Provider value={sidebarRoot}>
                <Outlet />
              </SidebarRoot.Provider>
            </BarSlot.Provider>
            {/* The empty stage has no pane to preview on: a sidebar item opens as a tab (#824). */}
            <DropPreview leafId={null} />
          </main>
          {desktop && files.sidebarOpen ? (
            <aside
              id={files.control.id}
              className="shell__files"
              aria-label="Files"
              hidden={!inWorkspace}
            >
              <FoldersPane variant="sidebar" />
              {filesHandle}
            </aside>
          ) : null}
          <JumpSheet open={jumping} onClose={() => setJumpAt(null)} />
          {nav.control?.isOpen ? (
            <NavDrawer control={nav.control} onClose={nav.close} onGo={nav.go} />
          ) : null}
          {filesDrawer.isOpen ? (
            <FilesDrawer control={filesDrawer} onClose={filesDrawer.close} onGo={filesDrawer.go} />
          ) : null}
        </div>
      </NavDrawerProvider>
    </FilesPanelContext.Provider>
  );
}
