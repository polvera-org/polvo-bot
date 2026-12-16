import {
  FOLDER_IMAGE_MAX_BYTES,
  FOLDER_LIST_MAX,
  FOLDER_TEXT_MAX_BYTES,
  type FolderDiskEntryDto,
  type FolderFileContent,
  type FolderGitStatus,
  type FolderGitSummary,
} from "@polvo/shared";

import { fid } from "../ids";
import { K, WORKSPACE } from "./ids";
import { PREVIEW_HTML, PREVIEW_PDF, isPdfBytes } from "./previews";

/*
 * The demo's live disk folders (`docs/plans/folders-tab.plan.mdx`, "Live disk"): what the owner's
 * folder holds on disk and what git says about it. In memory, read only. The book's tree is its
 * own small one, not the copy's tree in `fixtures/folders.ts`, so the two lanes do not depend on
 * each other. No file holds a secret-looking value; `.env` is listed and never read.
 */

interface DiskNode {
  bytes: number;
  /** Working copy; absent for a deleted file and for a picture. */
  text?: string;
  data?: Uint8Array;
  status?: FolderGitStatus;
  /** HEAD's version of a file deleted on disk. */
  headText?: string;
  sensitive?: boolean;
}

const enc = new TextEncoder();
const text = (body: string, status?: FolderGitStatus): DiskNode => ({
  bytes: enc.encode(body).length,
  text: body,
  ...(status ? { status } : {}),
});

/** A 1 x 1 PNG. */
const PNG_BYTES = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  ),
  (c) => c.charCodeAt(0),
);

function bookFiles(): Record<string, DiskNode> {
  const oldGuide = "# Old guide\n\nReplaced by guide.md.\n";
  return {
    "README.md": text("# Polvera book\n\nNow with a chapter on tools.\n", "modified"),
    "package.json": text('{\n  "name": "polvera-book",\n  "private": true\n}\n'),
    ".env": { bytes: 24, sensitive: true, status: "ignored" },
    "assets/logo.png": { bytes: PNG_BYTES.length, data: PNG_BYTES },
    "docs/guide.md": text("# Guide\n\nStart here.\n"),
    "docs/old.md": { bytes: 0, status: "deleted", headText: oldGuide },
    "notes/merge.md": text(
      "# Merge\n\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> topic\n",
      "conflicted",
    ),
    "src/index.ts": text("export const book = true;\n"),
    "docs/index.html": text(PREVIEW_HTML),
    "docs/handbook.pdf": { bytes: PREVIEW_PDF.length, data: PREVIEW_PDF },
    "src/new.ts": text("export const added = 1;\n", "untracked"),
    "node_modules/left-pad/index.js": {
      ...text("module.exports = () => '';\n"),
      status: "ignored",
    },
  };
}

function smallFiles(): Record<string, DiskNode> {
  return {
    "README.md": text("# mavu-app\n\nA small project.\n"),
    "src/app.ts": text('export const name = "mavu";\n'),
  };
}

const TREES: Record<string, () => Record<string, DiskNode>> = {
  [WORKSPACE.polBook]: bookFiles,
  [WORKSPACE.mavuApp]: smallFiles,
};

/** Git as the owner's last fetch left it. */
const GIT: Record<string, FolderGitSummary> = {
  [WORKSPACE.polBook]: {
    branch: "main",
    head: "3f9c2ab71d0e4c5586b0a4d1c7e29f03a8b6d5e1",
    upstream: "origin/main",
    ahead: 2,
    behind: 1,
    changed: 2,
    untracked: 1,
    conflicted: 1,
    partial: false,
  },
  [WORKSPACE.mavuApp]: {
    branch: "main",
    head: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
    upstream: null,
    ahead: null,
    behind: null,
    changed: 0,
    untracked: 0,
    conflicted: 0,
    partial: false,
  },
};

/** The folder that is a path but not on disk right now ("zine-notes"). */
const MISSING = new Set([fid(K.workspace, 202)]);

export const COPY_REASON_CLONE = "This folder comes from a git address.";
export const COPY_REASON_UNREACHABLE = "polvo can't open this folder on disk right now.";

export type SourceAnswer =
  | { source: "disk"; reason: null; git: FolderGitSummary | null }
  | { source: "copy"; reason: string; git: null };

/** Disk or copy for one folder, as `GET /source` decides. */
export function diskSource(ws: {
  id: string;
  source: { kind: string };
  status: string;
}): SourceAnswer {
  if (ws.source.kind === "clone") return { source: "copy", reason: COPY_REASON_CLONE, git: null };
  if (ws.status !== "ready" || MISSING.has(ws.id)) {
    return { source: "copy", reason: COPY_REASON_UNREACHABLE, git: null };
  }
  return { source: "disk", reason: null, git: GIT[ws.id] ?? null };
}

interface Index {
  files: Map<string, DiskNode>;
  dirs: Set<string>;
}
const indexes = new Map<string, Index>();

function indexOf(workspaceId: string): Index {
  const hit = indexes.get(workspaceId);
  if (hit) return hit;
  const files = new Map(Object.entries((TREES[workspaceId] ?? smallFiles)()));
  const dirs = new Set([""]);
  for (const path of files.keys()) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  }
  const made = { files, dirs };
  indexes.set(workspaceId, made);
  return made;
}

/** Git's summary of a folder's disk, or null when it is not a repository. */
export const diskGit = (workspaceId: string): FolderGitSummary | null => GIT[workspaceId] ?? null;

const isSensitive = (name: string, node: DiskNode) =>
  node.sensitive === true || name === ".env" || name.startsWith(".env.");

const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export type DiskTreeAnswer =
  | { ok: true; entries: FolderDiskEntryDto[]; total: number; truncated: boolean }
  | { ok: false; reason: "not_found" | "not_a_folder" };

/** One folder's entries with git marks: folders first, then each by name. */
export function diskTree(workspaceId: string, path: string): DiskTreeAnswer {
  const { files, dirs } = indexOf(workspaceId);
  if (!dirs.has(path)) return { ok: false, reason: files.has(path) ? "not_a_folder" : "not_found" };
  const prefix = path === "" ? "" : `${path}/`;
  const all = new Map<string, FolderDiskEntryDto>();
  for (const [full, node] of files) {
    if (!full.startsWith(prefix)) continue;
    const rest = full.slice(prefix.length);
    const slash = rest.indexOf("/");
    const name = slash === -1 ? rest : rest.slice(0, slash);
    const here = all.get(name);
    if (slash === -1) {
      all.set(name, {
        name,
        path: full,
        kind: "file",
        bytes: node.status === "deleted" ? null : node.bytes,
        sensitive: isSensitive(name, node),
        status: node.status ?? null,
        changesInside: 0,
        onDisk: node.status !== "deleted",
      });
      continue;
    }
    const dir: FolderDiskEntryDto = here ?? {
      name,
      path: `${prefix}${name}`,
      kind: "folder",
      bytes: null,
      sensitive: false,
      // a folder is ignored when everything in it is
      status: null,
      changesInside: 0,
      onDisk: true,
    };
    if (node.status && node.status !== "ignored") dir.changesInside += 1;
    all.set(name, dir);
  }
  for (const entry of all.values()) {
    if (entry.kind !== "folder") continue;
    const below = [...files].filter(([p]) => p.startsWith(`${entry.path}/`));
    if (below.length > 0 && below.every(([, n]) => n.status === "ignored"))
      entry.status = "ignored";
  }
  const sorted = [...all.values()].sort((a, b) => {
    const fa = a.kind === "folder" ? 0 : 1;
    const fb = b.kind === "folder" ? 0 : 1;
    return fa - fb || byCodePoint(a.name, b.name);
  });
  return {
    ok: true,
    entries: sorted.slice(0, FOLDER_LIST_MAX),
    total: sorted.length,
    truncated: sorted.length > FOLDER_LIST_MAX,
  };
}

const isPng = (b: Uint8Array) =>
  b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v);

export type DiskFileAnswer =
  | {
      ok: true;
      bytes: number;
      content: FolderFileContent;
      status: FolderGitStatus | null;
      fromHead: boolean;
      raw: Uint8Array | null;
    }
  | { ok: false; reason: "not_found" | "not_a_file" };

/** One file: the working copy, or HEAD's version of a deleted one. */
export function diskFile(workspaceId: string, path: string): DiskFileAnswer {
  const { files, dirs } = indexOf(workspaceId);
  const node = files.get(path);
  if (!node) return { ok: false, reason: dirs.has(path) ? "not_a_file" : "not_found" };
  const name = path.slice(path.lastIndexOf("/") + 1);
  const status = node.status ?? null;
  const done = (
    bytes: number,
    content: FolderFileContent,
    fromHead = false,
    raw: Uint8Array | null = null,
  ) => ({ ok: true, bytes, content, status, fromHead, raw }) as const;
  if (isSensitive(name, node)) return done(node.bytes, { kind: "hidden" });
  if (node.status === "deleted") {
    const body = node.headText ?? "";
    return done(enc.encode(body).length, { kind: "text", text: body }, true);
  }
  if (node.data && isPng(node.data)) {
    return node.bytes <= FOLDER_IMAGE_MAX_BYTES
      ? done(node.bytes, { kind: "image", mime: "image/png" }, false, node.data)
      : done(node.bytes, { kind: "binary" });
  }
  if (node.data && isPdfBytes(node.data)) return done(node.bytes, { kind: "pdf" }, false, node.data);
  if (node.bytes > FOLDER_TEXT_MAX_BYTES) {
    return done(node.bytes, { kind: "too_large", limit: FOLDER_TEXT_MAX_BYTES });
  }
  if (node.data) return done(node.bytes, { kind: "binary" });
  return done(node.bytes, { kind: "text", text: node.text ?? "" });
}

/** For the fixtures' own tests. */
export const DISK_FIXTURE_IDS = {
  book: WORKSPACE.polBook,
  zine: fid(K.workspace, 202),
  shop: WORKSPACE.cobuSite,
  mavu: WORKSPACE.mavuApp,
};
