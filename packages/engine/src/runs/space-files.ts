// The space's own files root (folders tab plan, "The space's own root"): the shared knowledge
// folder and each live agent's memory folder, both direct children of `memory/<hex>/`. Read, save
// over a text file, delete a file or a folder inside a root. A caller names a root by a handle
// (`shared` or an agent's slug) and never a folder; a folder no live agent owns is not a root and
// its name answers not found. No uuid, space hex or host path is in an answer. Every path rule is
// `@polvo/workspaces`' memory files (links never followed, dot-names and sensitive paths refused,
// binary refused, read and written as the run user); nothing else under the data folder is ever
// touched.
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";

import { listAgents } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import {
  MEMORY_FILE_MAX_BYTES,
  MEMORY_INDEX_FILE,
  MEMORY_INDEX_MAX_BYTES,
  MEMORY_INDEX_MAX_LINES,
  memoryIndexCut,
  SHARED_DIR,
} from "@polvo/workspaces";
import type { MemoryFilesChangeRefusal, MemoryFilesInput, Workspaces } from "@polvo/workspaces";

import type { Spaces } from "../core/context.js";
import { EngineError } from "../core/errors.js";
import type { SecretRedactor } from "../redact/index.js";
import { asEngineError } from "../sessions/errors.js";

// Shapes of `@polvo/shared`'s space-files contract (the engine does not depend on that package;
// the API's routes parse these answers with its schemas, which also drop any stray field).
export interface SpaceFilesRoot {
  handle: string;
  kind: "shared" | "agent";
  label: string;
  avatarSeed: string | null;
}
export interface FolderEntryDto {
  name: string;
  path: string;
  kind: "folder" | "file";
  bytes: number | null;
  sensitive: boolean;
}
export interface SpaceFilesTreeDto {
  path: string;
  root: SpaceFilesRoot;
  entries: FolderEntryDto[];
  total: number;
  truncated: boolean;
}
export interface SpaceFilesFileDto {
  path: string;
  root: SpaceFilesRoot;
  bytes: number;
  content: { kind: "text"; text: string } | { kind: "binary" } | { kind: "too_large"; limit: number };
  /** A whole text file shown exactly as on disk (nothing redacted): the owner may save over it. */
  editable: boolean;
  /** sha256 hex of the file's bytes when editable, else null. */
  version: string | null;
  /** Why it is not editable; absent when it is. */
  readOnlyReason?: "redacted" | "encoding" | "line_endings" | "binary" | "too_large";
  /** An agent's own `MEMORY.md` that goes on past what loads into a conversation; absent otherwise. */
  memoryCut?: SpaceFilesMemoryCut;
}
export interface SpaceFilesMemoryCut {
  maxLines: number;
  maxBytes: number;
  by: "lines" | "bytes";
  loadedLines: number;
  totalLines: number | null;
  totalBytes: number;
}
export interface SpaceFilesDeleteDto {
  path: string;
  kind: "file" | "folder";
}

/** `<handle>[/<rest>]`: a handle (`shared` or a slug), then a path without dot-names. */
const HANDLE_RE = /^(shared|[a-z][a-z0-9-]{0,38}[a-z0-9])$/;
export function pathAllowed(p: string): boolean {
  if (p.length === 0 || p.length > 4096 || p.includes("\0") || p.includes("\\")) return false;
  const [handle, ...rest] = p.split("/");
  if (!HANDLE_RE.test(handle ?? "")) return false;
  return rest.every((s) => s !== "" && !s.startsWith(".") && !s.startsWith("-"));
}

export interface EngineSpaceFiles {
  /** Shared first, then live agents by name. */
  roots(space: SpaceRef): Promise<SpaceFilesRoot[]>;
  /** `path` is `<handle>[/<rest>]`. */
  tree(space: SpaceRef, path: string): Promise<SpaceFilesTreeDto>;
  file(space: SpaceRef, path: string): Promise<SpaceFilesFileDto>;
  /**
   * Saves `text` over an editable file whose bytes are still `version`; answers the file as now.
   * A file changed since is `conflict`; a root, a folder, a missing, binary, too large or redacted
   * file is `invalid` or `not_found`. Never makes a file.
   */
  write(space: SpaceRef, path: string, text: string, version: string): Promise<SpaceFilesFileDto>;
  /** Deletes a file, or a folder and everything in it, inside a root; a root itself is `invalid`. */
  remove(space: SpaceRef, path: string): Promise<SpaceFilesDeleteDto>;
}

interface Found {
  root: SpaceFilesRoot;
  /** The folder's name under the memory root. */
  folder: string;
}

const notFound = () => new EngineError("not_found", "That path does not exist.");
const invalid = () => new EngineError("invalid", "That path is not allowed.");

/** A save's or a delete's refusal as the engine's error, with the reason in `detail`. */
function refusal(reason: MemoryFilesChangeRefusal): EngineError {
  switch (reason) {
    case "not_found":
    case "unreadable":
      return notFound();
    case "conflict":
      return new EngineError("conflict", "The file changed since you opened it. Reload it and try again.", { reason });
    case "too_large":
      return new EngineError("invalid", "That file is too large to edit here.", { reason });
    case "binary":
      return new EngineError("invalid", "That file is not text, so it cannot be edited here.", { reason });
    case "encoding":
      return new EngineError("invalid", "That file is not plain UTF-8 text, so saving it here could change it.", { reason });
    case "line_endings":
      return new EngineError("invalid", "That file has Windows line endings, so saving it here would change every line.", {
        reason,
      });
    case "is_root":
      return new EngineError("invalid", "A root folder cannot be changed or deleted.", { reason });
    case "not_a_file":
      return new EngineError("invalid", "That is not a file.", { reason });
    case "has_hidden":
      return new EngineError("invalid", "This folder holds hidden or protected files, so it cannot be deleted here.", { reason });
    case "too_many":
      return new EngineError("invalid", "This folder holds too many files to delete here.", { reason });
    case "unwritable":
      return new EngineError("refused", "The space's user could not change that path.", { reason });
    default:
      return new EngineError("invalid", "That path is not allowed.", { reason: "not_allowed" });
  }
}

/** A file shown but not editable, and why. */
const readOnlyFile = (
  p: string,
  root: SpaceFilesRoot,
  bytes: number,
  content: SpaceFilesFileDto["content"],
  readOnlyReason: NonNullable<SpaceFilesFileDto["readOnlyReason"]>,
): SpaceFilesFileDto => ({ path: p, root, bytes, content, editable: false, version: null, readOnlyReason });

/**
 * How an agent's own `MEMORY.md` (its folder's root, never shared or nested) is cut where it
 * loads into a conversation, by `readMemoryIndex`'s rule; null for any other file or one that
 * loads whole. `raw` is the file's head as read, its bytes (up to 256 KB and one): never its text
 * encoded again, which differs from the bytes for a file that is not valid UTF-8. `bytes` is its size.
 */
function memoryCutOf(root: SpaceFilesRoot, p: string, raw: Buffer, bytes: number): SpaceFilesMemoryCut | null {
  if (root.kind !== "agent" || p !== `${root.handle}/${MEMORY_INDEX_FILE}`) return null;
  const cut = memoryIndexCut(raw, bytes);
  if (!cut) return null;
  return {
    maxLines: MEMORY_INDEX_MAX_LINES,
    maxBytes: MEMORY_INDEX_MAX_BYTES,
    by: cut.by,
    loadedLines: cut.loadedLines,
    totalLines: cut.totalLines,
    totalBytes: cut.totalBytes,
  };
}

/** Real top-level folders of the memory root: no links, no files, no dot-names. */
async function folders(memoryRoot: string, redactor: SecretRedactor): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(memoryRoot);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw asEngineError(err, redactor);
  }
  const out: string[] = [];
  for (const n of names.sort()) {
    if (n.startsWith(".")) continue;
    try {
      if ((await lstat(path.join(memoryRoot, n))).isDirectory()) out.push(n);
    } catch {
      // ignore: the folder went between the listing and the stat
    }
  }
  return out;
}

export function createSpaceFiles(d: {
  spaces: Spaces;
  workspaces: Pick<Workspaces, "listMemoryFiles" | "readMemoryFile" | "writeMemoryFile" | "deleteMemoryPath">;
  redactor: SecretRedactor;
}): EngineSpaceFiles {
  const { spaces, workspaces, redactor } = d;

  async function found(space: SpaceRef): Promise<{ list: Found[]; memoryRoot: string; runAs: MemoryFilesInput["runAs"] }> {
    const rt = await spaces.resolve(space);
    const memoryRoot = spaces.paths(rt).memoryRoot;
    const names = await folders(memoryRoot, redactor);
    const agents = (await listAgents(space)).filter((a) => !a.deletedAt);
    const bySlug = new Map(agents.map((a) => [a.slug, a]));
    const shared: Found = {
      folder: SHARED_DIR,
      root: { handle: "shared", kind: "shared", label: "Shared knowledge", avatarSeed: null },
    };
    const live: Found[] = [];
    // A folder no live agent owns (a deleted agent's leftovers) is not listed: it stays on disk.
    for (const n of names) {
      if (n === SHARED_DIR) continue;
      const a = bySlug.get(n);
      if (!a) continue;
      live.push({
        folder: n,
        root: { handle: a.slug, kind: "agent", label: a.name, avatarSeed: a.avatarSeed ?? a.slug },
      });
    }
    live.sort((x, y) => (x.root.label < y.root.label ? -1 : x.root.label > y.root.label ? 1 : 0));
    return { list: [shared, ...live], memoryRoot, runAs: rt.runAs };
  }

  async function resolveRoot(space: SpaceRef, p: string) {
    if (typeof p !== "string" || !pathAllowed(p)) {
      throw new EngineError("invalid", "That path is not allowed.");
    }
    const handle = p.split("/")[0]!;
    const all = await found(space);
    const hit = all.list.find((f) => f.root.handle === handle);
    if (!hit) throw new EngineError("not_found", "That folder does not exist.");
    const input: MemoryFilesInput = {
      roots: [{ name: handle, dir: path.join(all.memoryRoot, hit.folder) }],
      runAs: all.runAs,
    };
    return { hit, input, handle };
  }

  const api: EngineSpaceFiles = {
    async roots(space) {
      return (await found(space)).list.map((f) => f.root);
    },

    async tree(space, p) {
      const { hit, input, handle } = await resolveRoot(space, p);
      let r;
      try {
        r = await workspaces.listMemoryFiles(input, p);
      } catch (err) {
        throw asEngineError(err, redactor);
      }
      if (!r.ok) {
        // A shared folder nobody wrote to yet is an empty one.
        if (r.reason === "not_found" && p === handle && hit.root.kind === "shared") {
          return { path: p, root: hit.root, entries: [], total: 0, truncated: false };
        }
        throw r.reason === "not_found" || r.reason === "unreadable" ? notFound() : invalid();
      }
      const entries: FolderEntryDto[] = r.entries.map((e) => ({
        name: e.path.slice(e.path.lastIndexOf("/") + 1),
        path: redactor.redact(e.path),
        kind: e.kind,
        bytes: e.bytes,
        sensitive: false,
      }));
      return { path: p, root: hit.root, entries, total: r.total, truncated: r.truncated };
    },

    async file(space, p) {
      const { hit, input, handle } = await resolveRoot(space, p);
      if (p === handle) throw invalid();
      let r;
      try {
        r = await workspaces.readMemoryFile(input, p);
      } catch (err) {
        throw asEngineError(err, redactor);
      }
      if (!r.ok) {
        if (r.reason === "binary")
          return readOnlyFile(p, hit.root, 0, { kind: "binary" }, "binary");
        throw r.reason === "not_found" || r.reason === "unreadable" ? notFound() : invalid();
      }
      const memoryCut = memoryCutOf(hit.root, p, r.raw, r.bytes);
      const cutField = memoryCut ? { memoryCut } : {};
      if (r.truncated || r.bytes > MEMORY_FILE_MAX_BYTES) {
        return {
          ...readOnlyFile(p, hit.root, r.bytes, { kind: "too_large", limit: MEMORY_FILE_MAX_BYTES }, "too_large"),
          ...cutField,
        };
      }
      const text = redactor.redact(r.text);
      // Shown text that was redacted is never editable: a save would write the marks over the
      // real values.
      const readOnlyReason = text !== r.text ? "redacted" : r.readOnly;
      const editable = readOnlyReason === null && r.version !== null;
      return {
        path: p,
        root: hit.root,
        bytes: r.bytes,
        content: { kind: "text", text },
        editable,
        version: editable ? r.version : null,
        ...(readOnlyReason ? { readOnlyReason } : {}),
        ...cutField,
      };
    },

    async write(space, p, text, version) {
      const { input, handle } = await resolveRoot(space, p);
      if (p === handle) throw refusal("is_root");
      if (typeof text !== "string" || typeof version !== "string") throw invalid();
      if (text.includes("\u0000")) throw refusal("binary");
      // The file as it is now must be editable: whole, text, and nothing in it redacted.
      let now;
      try {
        now = await workspaces.readMemoryFile(input, p);
      } catch (err) {
        throw asEngineError(err, redactor);
      }
      if (!now.ok) throw refusal(now.reason);
      if (now.version === null) throw refusal(now.readOnly ?? "too_large");
      if (redactor.redact(now.text) !== now.text)
        throw new EngineError("invalid", "That file holds a hidden value, so it cannot be edited here.", {
          reason: "redacted",
        });
      if (now.version !== version) throw refusal("conflict");
      let r;
      try {
        r = await workspaces.writeMemoryFile(input, p, text, version);
      } catch (err) {
        throw asEngineError(err, redactor);
      }
      if (!r.ok) throw refusal(r.reason);
      return api.file(space, p);
    },

    async remove(space, p) {
      const { input, handle } = await resolveRoot(space, p);
      if (p === handle) throw refusal("is_root");
      let r;
      try {
        r = await workspaces.deleteMemoryPath(input, p);
      } catch (err) {
        throw asEngineError(err, redactor);
      }
      if (!r.ok) throw refusal(r.reason);
      // `p` passed pathAllowed and names what went: answered as given, never masked.
      return { path: p, kind: r.kind };
    },
  };
  return api;
}
