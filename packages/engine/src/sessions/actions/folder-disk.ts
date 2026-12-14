// The Folders tab's live disk reads (docs/plans/folders-tab.plan.mdx, "Live disk"): the owner's
// folder as it is on disk, with git status marks, or polvo's copy when the folder is not
// reachable. Read-only; every call checks the folder in the caller's space first. No answer or
// error carries a host path: git's own messages are never passed on, only fixed words.
import { createHash } from "node:crypto";

import type { SpaceRef } from "@polvo/kernel";
import { getWorkspace } from "@polvo/db";
import type { Workspace } from "@polvo/db";
import { isSensitivePath, isWorkspaceError, sniffImage } from "@polvo/workspaces";
import type { DiskGitResult, DiskGitStatus, DiskGitSummary } from "@polvo/workspaces";

import { EngineError } from "../../core/errors.js";
import type { SessionActionsCtx } from "./ctx.js";
import type { FolderFileContent } from "./folder-files.js";

// The engine does not depend on @polvo/shared, so the wire shapes of `folder-disk.ts` there are
// restated here (structurally equal; the API validates every answer with the shared schemas).
const FOLDER_LIST_MAX = 500;
const FOLDER_TEXT_MAX_BYTES = 1024 * 1024;
const FOLDER_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
/** The most one read pulls into memory, so a big picture can be told from a big text. */
const READ_MAX_BYTES = 16 * 1024 * 1024;

const STATUS_TTL_MS = 3000;
const STATUS_CACHE_MAX = 64;
/** A refresh is honoured at most this often per folder; sooner, the last status answers. */
const REFRESH_MIN_MS = 1000;
/** `git status` runs at once, across all folders. */
const STATUS_CONCURRENCY = 3;

export type FolderGitStatusDto = DiskGitStatus | "ignored";
export type FolderGitSummaryDto = DiskGitSummary;

export interface FolderSourceDto {
  workspaceId: string;
  source: "disk" | "copy";
  reason: string | null;
  git: FolderGitSummaryDto | null;
  checkedAt: string;
}
export interface FolderDiskEntryDto {
  name: string;
  path: string;
  kind: "folder" | "file" | "link" | "submodule" | "other";
  bytes: number | null;
  sensitive: boolean;
  status: FolderGitStatusDto | null;
  changesInside: number;
  onDisk: boolean;
}
export interface FolderDiskTreeDto {
  workspaceId: string;
  path: string;
  entries: FolderDiskEntryDto[];
  total: number;
  truncated: boolean;
  git: FolderGitSummaryDto | null;
}
export interface FolderDiskFileDto {
  workspaceId: string;
  path: string;
  bytes: number;
  content: FolderFileContent;
  status: FolderGitStatusDto | null;
  fromHead: boolean;
}

/**
 * What the caller (the API) passes in: `sourcePath` is the folder's saved path with `~` expanded
 * the way the settings routes do with the host's HOME. `refresh` skips the short status cache.
 */
export interface FolderDiskOpts {
  sourcePath?: string | null;
  refresh?: boolean;
}

const COPY_UNREACHABLE = "polvo can't open this folder on disk right now.";
const COPY_CLONE = "This folder comes from a git address.";

interface Cached {
  at: number;
  root: string;
  git: DiskGitResult | null;
}
/** workspace id → the last status read. Bounded: the oldest entry goes first. */
const statusCache = new Map<string, Cached>();

function remember(id: string, v: Cached): void {
  statusCache.delete(id);
  statusCache.set(id, v);
  while (statusCache.size > STATUS_CACHE_MAX) {
    const oldest = statusCache.keys().next().value;
    if (oldest === undefined) break;
    statusCache.delete(oldest);
  }
}

async function folderOf(space: SpaceRef, workspaceId: string): Promise<Workspace> {
  const workspace = await getWorkspace(space, workspaceId);
  if (!workspace || workspace.archivedAt) throw new EngineError("not_found", "That workspace does not exist.");
  return workspace;
}

type Reach = { ok: true; root: string } | { ok: false; reason: string };

async function reach(c: SessionActionsCtx, w: Workspace, o: FolderDiskOpts): Promise<Reach> {
  if (w.sourceKind !== "path") return { ok: false, reason: COPY_CLONE };
  if (w.status !== "ready") return { ok: false, reason: COPY_UNREACHABLE };
  const p = o.sourcePath ?? w.sourcePath;
  if (!p) return { ok: false, reason: COPY_UNREACHABLE };
  try {
    return { ok: true, root: await c.workspaces.diskRoot(p) };
  } catch {
    // ignore: any failure (missing, not readable, not a directory) is "unreachable", never an error page.
    return { ok: false, reason: COPY_UNREACHABLE };
  }
}

/** git status of the folder, cached for 3 s per folder. A git that cannot run reads as no git. */
async function gitOf(c: SessionActionsCtx, w: Workspace, root: string, refresh: boolean): Promise<Cached> {
  const hit = statusCache.get(w.id);
  if (hit && hit.root === root) {
    const age = Date.now() - hit.at;
    if (age < (refresh ? REFRESH_MIN_MS : STATUS_TTL_MS)) return hit;
  }
  // One status per folder at a time: callers that arrive meanwhile share it.
  const key = `${w.id}\0${root}`;
  const running = inflight.get(key);
  if (running) return running;
  const p = (async (): Promise<Cached> => {
    await slot();
    let git: DiskGitResult | null = null;
    try {
      git = await c.workspaces.gitStatus({ root });
    } catch {
      // ignore: a git that cannot run reads as no git; its message may name the folder's path.
      git = null;
    } finally {
      release();
    }
    const fresh = { at: Date.now(), root, git };
    remember(w.id, fresh);
    return fresh;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

const inflight = new Map<string, Promise<Cached>>();
let active = 0;
const waiting: Array<() => void> = [];

/** Waits for one of the global status slots. */
function slot(): Promise<void> {
  if (active < STATUS_CONCURRENCY) {
    active++;
    return Promise.resolve();
  }
  return new Promise((resolve) => waiting.push(resolve));
}

function release(): void {
  const next = waiting.shift();
  if (next) next();
  else active--;
}

/** Whether the folder is the owner's disk or polvo's copy, and its git state when on disk. */
export async function folderSource(
  c: SessionActionsCtx,
  space: SpaceRef,
  workspaceId: string,
  o: FolderDiskOpts = {},
): Promise<FolderSourceDto> {
  const w = await folderOf(space, workspaceId);
  const r = await reach(c, w, o);
  if (!r.ok) {
    statusCache.delete(w.id);
    return {
      workspaceId: w.id,
      source: "copy",
      reason: r.reason,
      git: null,
      checkedAt: new Date().toISOString(),
    };
  }
  const g = await gitOf(c, w, r.root, o.refresh === true);
  return {
    workspaceId: w.id,
    source: "disk",
    reason: null,
    git: g.git?.summary ?? null,
    checkedAt: new Date(g.at).toISOString(),
  };
}

/** The folder on disk, or the 409 the web answers by falling back to the copy. */
async function onDisk(c: SessionActionsCtx, space: SpaceRef, workspaceId: string, o: FolderDiskOpts) {
  const w = await folderOf(space, workspaceId);
  const r = await reach(c, w, o);
  if (!r.ok)
    throw new EngineError("conflict", "That folder is not on disk here.", { reason: "not_on_disk" });
  const g = await gitOf(c, w, r.root, o.refresh === true);
  return { w, root: r.root, g };
}

/** A refusal of the workspaces package as the engine's error, in fixed words (no path). */
function mapError(err: unknown): never {
  if (isWorkspaceError(err)) {
    if (err.code === "notfound") throw new EngineError("not_found", "That path does not exist.");
    if (err.code === "refused" && (err.message === "not_a_folder" || err.message === "not_a_file"))
      throw new EngineError(
        "conflict",
        err.message === "not_a_folder" ? "That is not a folder." : "That is not a file.",
        { reason: err.message },
      );
    if (err.code === "confinement" || err.code === "refused")
      throw new EngineError("invalid", "That path is not allowed.", { reason: "not_allowed" });
  }
  throw err;
}

const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const nameOf = (p: string) => (p.includes("/") ? p.slice(p.lastIndexOf("/") + 1) : p);

/** One level of the folder on disk with statuses, the rollup and the files deleted from it. */
export async function diskTree(
  c: SessionActionsCtx,
  space: SpaceRef,
  workspaceId: string,
  path: string,
  o: FolderDiskOpts = {},
): Promise<FolderDiskTreeDto> {
  const { w, root, g } = await onDisk(c, space, workspaceId, o);
  let listing;
  try {
    listing = await c.workspaces.listDisk({ root, path, max: FOLDER_LIST_MAX });
  } catch (err) {
    return mapError(err);
  }
  const byPath = g.git?.byPath ?? new Map<string, DiskGitStatus>();
  const here = listing.path;
  const prefix = here === "" ? "" : `${here}/`;

  const ignored = g.git
    ? await c.workspaces
        .checkIgnored({ root, paths: listing.entries.map((e) => e.path) })
        .catch(() => new Set<string>() /* ignore: no ignore marks beats a failed listing */)
    : new Set<string>();

  // One pass over the changed paths: how many sit under each folder of this level.
  const inside = new Map<string, number>();
  if (byPath.size > 0)
    for (const p of byPath.keys()) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      const cut = rest.indexOf("/");
      if (cut > 0) inside.set(rest.slice(0, cut), (inside.get(rest.slice(0, cut)) ?? 0) + 1);
    }

  const entries: FolderDiskEntryDto[] = listing.entries.map((e) => {
    const changesInside = e.kind === "folder" ? (inside.get(e.name) ?? 0) : 0;
    const own = byPath.get(e.path) ?? null;
    return {
      name: e.name,
      path: e.path,
      kind: e.kind,
      bytes: e.bytes,
      sensitive: e.sensitive,
      status: own ?? (ignored.has(e.path) ? "ignored" : null),
      changesInside,
      onDisk: true,
    };
  });

  // Tracked files deleted on disk are not in the listing: add the ones that sat in this folder.
  const listed = new Set(listing.entries.map((e) => e.name));
  let extra = 0;
  for (const [p, status] of byPath) {
    if (status !== "deleted" || dirOf(p) !== here || !p.startsWith(prefix)) continue;
    const name = nameOf(p);
    if (listed.has(name)) continue;
    extra++;
    entries.push({
      name,
      path: p,
      kind: "file",
      bytes: null,
      sensitive: isSensitivePath(p),
      status: "deleted",
      changesInside: 0,
      onDisk: false,
    });
  }
  entries.sort((a, b) => {
    const fa = a.kind === "folder" ? 0 : 1;
    const fb = b.kind === "folder" ? 0 : 1;
    if (fa !== fb) return fa - fb;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  const total = listing.total + extra;
  const cut = entries.slice(0, FOLDER_LIST_MAX);
  return {
    workspaceId: w.id,
    path: here,
    entries: cut,
    total,
    truncated: total > cut.length,
    git: g.git?.summary ?? null,
  };
}

type Classified = { content: FolderFileContent; image?: { mime: ImageMime; data: Buffer } };
type ImageMime = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

/** A text or binary read (working copy or HEAD) as the content the tab shows. */
function classify(c: SessionActionsCtx, kind: "text" | "binary", data: Buffer, bytes: number): Classified {
  const type = sniffImage(data);
  if (type) {
    if (bytes <= FOLDER_IMAGE_MAX_BYTES)
      return { content: { kind: "image", mime: type.mime }, image: { mime: type.mime, data } };
    return { content: { kind: "binary" } };
  }
  if (kind === "binary") return { content: { kind: "binary" } };
  if (bytes > FOLDER_TEXT_MAX_BYTES) return { content: { kind: "too_large", limit: FOLDER_TEXT_MAX_BYTES } };
  return { content: { kind: "text", text: c.redactor.redact(data.toString("utf8")) } };
}

interface FileRead {
  w: Workspace;
  bytes: number;
  status: FolderGitStatusDto | null;
  fromHead: boolean;
  classified: Classified;
}

async function readOne(
  c: SessionActionsCtx,
  space: SpaceRef,
  workspaceId: string,
  path: string,
  o: FolderDiskOpts,
): Promise<FileRead> {
  const { w, root, g } = await onDisk(c, space, workspaceId, o);
  const status = g.git?.byPath.get(path) ?? null;
  const deleted = status === "deleted";
  try {
    const r = await c.workspaces.readDisk({ root, path, maxBytes: READ_MAX_BYTES });
    const classified: Classified =
      r.kind === "text" || r.kind === "binary"
        ? classify(c, r.kind, r.data ?? Buffer.alloc(0), r.bytes)
        : r.kind === "too_large"
          ? { content: { kind: "too_large", limit: FOLDER_TEXT_MAX_BYTES } }
          : r.kind === "other"
            ? { content: { kind: "binary" } }
            : { content: { kind: r.kind } };
    return { w, bytes: r.bytes, status, fromHead: false, classified };
  } catch (err) {
    if (!(deleted && isWorkspaceError(err) && err.code === "notfound")) return mapError(err);
  }
  // Deleted on disk: HEAD's last version.
  let head;
  try {
    head = await c.workspaces.headBlob({ root, path, maxBytes: READ_MAX_BYTES });
  } catch {
    // ignore: no readable HEAD version is answered as not found, in fixed words.
    head = null;
  }
  if (!head) throw new EngineError("not_found", "That path does not exist.");
  const classified: Classified =
    head.kind === "text" || head.kind === "binary"
      ? classify(c, head.kind, head.data ?? Buffer.alloc(0), head.bytes)
      : head.kind === "too_large"
        ? { content: { kind: "too_large", limit: FOLDER_TEXT_MAX_BYTES } }
        : { content: { kind: head.kind } };
  return { w, bytes: head.bytes, status, fromHead: true, classified };
}

/** One file as the tab shows it: the working copy (masked), or HEAD's version when deleted. */
export async function diskFile(
  c: SessionActionsCtx,
  space: SpaceRef,
  workspaceId: string,
  path: string,
  o: FolderDiskOpts = {},
): Promise<FolderDiskFileDto> {
  const r = await readOne(c, space, workspaceId, path, o);
  return {
    workspaceId: r.w.id,
    path,
    bytes: r.bytes,
    content: r.classified.content,
    status: r.status,
    fromHead: r.fromHead,
  };
}

/** A raster image's bytes for `<img src>`; null when the file is anything else. */
export async function diskImage(
  c: SessionActionsCtx,
  space: SpaceRef,
  workspaceId: string,
  path: string,
  o: FolderDiskOpts = {},
): Promise<{ mime: ImageMime; bytes: number; sha: string; data: Buffer } | null> {
  const r = await readOne(c, space, workspaceId, path, o);
  const img = r.classified.image;
  if (!img) return null;
  return {
    mime: img.mime,
    bytes: r.bytes,
    sha: createHash("sha1").update(img.data).digest("hex"),
    data: img.data,
  };
}
