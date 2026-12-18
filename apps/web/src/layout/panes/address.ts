import {
  changeContentId,
  changeUrl,
  parseChangeContentId,
  parseChangeUrl,
} from "../../routes/folders/changeUrls";
import { isChatFilesPath } from "../../routes/folders/chatFileUrls";
import {
  parseSpaceFileUrl,
  parseSpaceTabId,
  spaceFileUrl,
  spaceTabId,
} from "../../routes/folders/spaceUrls";
import { fileTabId, fileUrl, parseFileTabId, parseFileUrl } from "../../routes/folders/urls";
import { openContent, touch, type Refusal } from "./ops";
import {
  findLeaf,
  focusLeaf,
  placesOf,
  randomIds,
  tabOf,
  type IdSource,
  type LayoutTab,
  type Place,
  type TabLayout,
} from "./tree";

/**
 * Addresses (docs/plans/multiplexing-blueprint.md, sections 2.1 and 2.5): the only place that turns
 * a content id into a URL and back. The URL names the content of the active pane; an empty pane has
 * no content, so it is named by its tab, `/tabs/<tabId>`. A content is open once per tab; most are
 * open in one place, so their URL also names their tab and pane. A chat open in several groups
 * (#799) gets its pane named too, `/chat/<id>?pane=<leafId>`; a plain link to it goes to the tab on
 * stage's own, else the first. Pure: no React, no router.
 *
 * Dotted file names (#719): the server serves the app for a path with a file extension only under
 * `/folders/`. Every URL built here that can end in a file name is a Folders URL, and `/tabs/<uuid>`
 * has no dot.
 */

const TABS = "tabs";
/** The query key naming the pane of a content open in several tabs. */
const PANE = "pane";

/** Where a content lives: `/chat/<threadId>`, a folder file's URL, a space file's, or a chat's change. */
export function urlOfContent(content: string): string {
  const change = parseChangeContentId(content);
  if (change) return changeUrl(change);
  const space = parseSpaceTabId(content);
  if (space) return spaceFileUrl(space);
  const file = parseFileTabId(content);
  if (file) return fileUrl(file.workspaceId, file.path);
  return `/chat/${encodeURIComponent(content)}`;
}

function decode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** The path alone: a query or hash dropped (callers pass `location.pathname`), no trailing slash. */
const clean = (pathname: string) => pathname.replace(/[?#][\s\S]*$/, "").replace(/\/+$/, "") || "/";

/** A `.` or `..` segment, written plainly or encoded (`%2e%2e`): such a path names no content. */
const hasDotSegment = (path: string) =>
  path.split("/").some((seg) => {
    const d = decode(seg);
    return d === "." || d === "..";
  });

/**
 * The content an address shows or belongs to, or null: a chat from `/chat/<id>` and anything under
 * it (its work screen keeps its tab), a folder file from `/folders/<workspaceId>/<path>`, a space
 * file from `/folders/space/<handle>/<path>`, a chat's change to a file from
 * `/folders/chat/<threadId>/changes/<folder>/<path>`. Not a content: a bare `/folders/space`, the files sent
 * to a chat (`/folders/chat/…`, #717), a folder file whose folder id is not a uuid, `/tabs/…`, a
 * path with a `.` or `..` segment.
 *
 * Pass `location.pathname`. A query or hash after it (`?prs=open`, `#h`) is ignored.
 */
export function contentOfPath(pathname: string): string | null {
  const path = clean(pathname);
  if (hasDotSegment(path)) return null;
  const [, first, second] = path.split("/");
  if (first === "chat") return second && second !== "new" ? decode(second) || null : null;
  if (first !== "folders") return null;
  const change = parseChangeUrl(path);
  if (change) return changeContentId(change);
  const space = parseSpaceFileUrl(path);
  if (space) return spaceTabId(space);
  if (second === "space" || isChatFilesPath(path)) return null;
  const file = parseFileUrl(path);
  if (!file) return null;
  const id = fileTabId(file.workspaceId, file.path);
  // Only an id that leads back to the same URL: a folder id must be a uuid.
  return parseFileTabId(id) ? id : null;
}

/** The address of a tab whose active pane is empty. */
export function tabsUrl(tabId: string): string {
  return `/${TABS}/${encodeURIComponent(tabId)}`;
}

/**
 * `/tabs/<tabId>` and `/tabs/<tabId>/files`, read; null for any other path. The `/files` suffix is
 * only a legacy bookmark (the Files sidebar is no longer a route): it opens Files and is replaced
 * by the tab's own address.
 */
export function tabAddressOf(pathname: string): { tabId: string; files: boolean } | null {
  const parts = clean(pathname).split("/");
  if (parts[1] !== TABS || !parts[2] || parts.length > 4) return null;
  if (parts.length === 4 && parts[3] !== "files") return null;
  const tabId = decode(parts[2]);
  return tabId ? { tabId, files: parts.length === 4 } : null;
}

/** The pane an address names with `?pane=<leafId>`, or null. Takes a path with its query. */
export function paneOfAddress(address: string): string | null {
  const q = address.indexOf("?");
  if (q < 0) return null;
  const query = address.slice(q + 1).replace(/#[\s\S]*$/, "");
  return new URLSearchParams(query).get(PANE) || null;
}

/**
 * The address as the panes read it: the path, with `?pane=` kept when it names one. Pass the
 * location's `pathname` and `search`; compare a URL built here against this.
 */
export const paneAddress = (pathname: string, search: string): string => {
  const pane = paneOfAddress(search.startsWith("?") ? search : `?${search}`);
  return pane === null ? pathname : `${pathname}?${PANE}=${encodeURIComponent(pane)}`;
};

/**
 * The address of a pane: its content's URL (`?pane=<leafId>` added when the content is open in
 * another tab too), or `/tabs/<tabId>` for an empty pane or one that is not there.
 */
export function urlOfPlace(layout: TabLayout, place: Place): string {
  const tab = tabOf(layout, place.tabId);
  const content = (tab && findLeaf(tab.root, place.leafId)?.c) ?? null;
  if (content === null) return tabsUrl(place.tabId);
  const url = urlOfContent(content);
  return placesOf(layout, content).length > 1
    ? `${url}?${PANE}=${encodeURIComponent(place.leafId)}`
    : url;
}

/**
 * Where selecting a tab goes: its focus pane's content, or `/tabs/<id>` when that pane is empty.
 * With the layout, a content open in another tab too gets its pane named (`urlOfPlace`).
 */
export function urlOfTab(tab: LayoutTab, layout?: TabLayout): string {
  if (layout) return urlOfPlace(layout, { tabId: tab.id, leafId: tab.focus });
  const content = focusLeaf(tab)?.c ?? null;
  return content === null ? tabsUrl(tab.id) : urlOfContent(content);
}

/**
 * Which place of `content` an address means: the pane `?pane=` names when it holds it, else the
 * one in `preferTabId` (the tab on stage), else the first. Null when it is not open.
 */
function placeOfContent(
  layout: TabLayout,
  content: string,
  pane: string | null,
  preferTabId: string | null,
): Place | null {
  const places = placesOf(layout, content);
  return (
    places.find((p) => pane !== null && p.leafId === pane) ??
    places.find((p) => p.tabId === preferTabId) ??
    places[0] ??
    null
  );
}

/**
 * The tab and pane an address shows, or null (a routed screen, or a content that is not open).
 * Pass the path with its query (`paneAddress`) so a `?pane=` is read.
 */
export function placeOfPath(layout: TabLayout, pathname: string): Place | null {
  const address = tabAddressOf(pathname);
  if (address) {
    const tab = tabOf(layout, address.tabId);
    return tab ? { tabId: tab.id, leafId: tab.focus } : null;
  }
  const content = contentOfPath(pathname);
  return content === null ? null : placeOfContent(layout, content, paneOfAddress(pathname), null);
}

/** What arriving at an address means for the layout. */
export type Arrival =
  /** Not a pane's address (Home, a list, settings): the strip shows no selected tab. */
  | { kind: "elsewhere" }
  /** Put this tab on stage with this pane active. `layout` is the document to keep (touched). */
  | { kind: "stage"; layout: TabLayout; place: Place }
  /** Navigate there, replacing this history entry. */
  | { kind: "replace"; to: string }
  /** The content cannot get a tab (`nothing-to-evict`, `bad-content`); the layout is unchanged. */
  | { kind: "refused"; refused: Refusal };

/**
 * The arrival rules (section 2.5), run on each location. `stageTabId` is the tab that was on stage
 * just before this navigation (a ref the keeper holds), not the tab used most recently.
 *
 * - A content open in a pane: its tab on stage, that pane active (`touch` sets `focus` and `at`).
 *   Open in several tabs: the pane `?pane=` names, else the tab on stage's, else the first.
 * - A content not open, while the tab on stage has an empty active pane: it fills that pane.
 * - A content not open, otherwise: a new plain tab at the end (evicting as `openContent` does).
 * - `/tabs/<id>`: that tab on stage when its focus pane is empty; else replace with that pane's
 *   content URL; no such tab: replace with `/`. A legacy `/tabs/<id>/files` is replaced by
 *   `/tabs/<id>` (the shell opens Files for it) when the focus pane is empty.
 */
export function resolveArrival(
  layout: TabLayout,
  pathname: string,
  stageTabId: string | null,
  at: number,
  ids: IdSource = randomIds,
): Arrival {
  const address = tabAddressOf(pathname);
  if (address) {
    const tab = tabOf(layout, address.tabId);
    const leaf = tab && focusLeaf(tab);
    if (!tab || !leaf) return { kind: "replace", to: "/" };
    if (leaf.c !== null) return { kind: "replace", to: urlOfTab(tab, layout) };
    if (address.files) return { kind: "replace", to: tabsUrl(tab.id) };
    const place = { tabId: tab.id, leafId: leaf.id };
    return { kind: "stage", layout: touch(layout, tab.id, leaf.id, at), place };
  }
  const content = contentOfPath(pathname);
  if (content === null) return { kind: "elsewhere" };
  const place = placeOfContent(layout, content, paneOfAddress(pathname), stageTabId);
  if (place) {
    return { kind: "stage", layout: touch(layout, place.tabId, place.leafId, at), place };
  }
  const stageTab = stageTabId === null ? null : tabOf(layout, stageTabId);
  const hole = stageTab && focusLeaf(stageTab);
  const r =
    stageTab && hole?.c === null
      ? openContent(layout, content, "here", at, {
          ids,
          target: { tabId: stageTab.id, leafId: hole.id },
        })
      : openContent(layout, content, "tab", at, { ids });
  if (r.refused) return { kind: "refused", refused: r.refused };
  return {
    kind: "stage",
    layout: r.layout,
    place: placeOfContent(r.layout, content, null, null)!,
  };
}
