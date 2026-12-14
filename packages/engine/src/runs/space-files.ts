// The space's own files root (folders tab plan, "The space's own root"): a read-only view of the
// shared knowledge folder and each agent's memory folder, both direct children of
// `memory/<hex>/`. A caller names a root by a handle (`shared`, an agent's slug, or
// `former-<12 hex>` for a folder no live agent owns) and never a folder; no uuid, space hex or
// host path is in an answer. Every path rule is `@polvo/workspaces`' memory reader (links never
// followed, dot-names and sensitive paths refused, binary refused, read as the run user); nothing
// else under the data folder is ever touched.
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";

import { sha256Hex } from "@polvo/base/node";
import { listAgents } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { MEMORY_FILE_MAX_BYTES, SHARED_DIR } from "@polvo/workspaces";
import type { MemoryFilesInput, Workspaces } from "@polvo/workspaces";

import type { Spaces } from "../core/context.js";
import { EngineError } from "../core/errors.js";
import type { SecretRedactor } from "../redact/index.js";
import { asEngineError } from "../sessions/errors.js";

// Shapes of `@polvo/shared`'s space-files contract (the engine does not depend on that package;
// the API's routes parse these answers with its schemas, which also drop any stray field).
export interface SpaceFilesRoot {
  handle: string;
  kind: "shared" | "agent" | "former";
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
}

/** `<handle>[/<rest>]`: a handle (`shared`, a slug, `former-<12 hex>`), then a path without dot-names. */
const HANDLE_RE = /^(shared|[a-z][a-z0-9-]{0,38}[a-z0-9]|former-[0-9a-f]{12})$/;
export function pathAllowed(p: string): boolean {
  if (p.length === 0 || p.length > 4096 || p.includes("\0") || p.includes("\\")) return false;
  const [handle, ...rest] = p.split("/");
  if (!HANDLE_RE.test(handle ?? "")) return false;
  return rest.every((s) => s !== "" && !s.startsWith(".") && !s.startsWith("-"));
}

export interface EngineSpaceFiles {
  /** Shared first, then live agents by name, then former ones. */
  roots(space: SpaceRef): Promise<SpaceFilesRoot[]>;
  /** `path` is `<handle>[/<rest>]`. */
  tree(space: SpaceRef, path: string): Promise<SpaceFilesTreeDto>;
  file(space: SpaceRef, path: string): Promise<SpaceFilesFileDto>;
}

interface Found {
  root: SpaceFilesRoot;
  /** The folder's name under the memory root. */
  folder: string;
}

export function createSpaceFiles(d: {
  spaces: Spaces;
  workspaces: Pick<Workspaces, "listMemoryFiles" | "readMemoryFile">;
  redactor: SecretRedactor;
}): EngineSpaceFiles {
  const { spaces, workspaces, redactor } = d;

  /** Real top-level folders of the memory root: no links, no files, no dot-names. */
  async function folders(memoryRoot: string): Promise<string[]> {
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

  const formerHandle = (space: SpaceRef, folder: string) =>
    `former-${sha256Hex(`${space.id}:${folder}`).slice(0, 12)}`;

  async function found(space: SpaceRef): Promise<{ list: Found[]; memoryRoot: string; runAs: MemoryFilesInput["runAs"] }> {
    const rt = await spaces.resolve(space);
    const memoryRoot = spaces.paths(rt).memoryRoot;
    const names = await folders(memoryRoot);
    const agents = (await listAgents(space)).filter((a) => !a.deletedAt);
    const bySlug = new Map(agents.map((a) => [a.slug, a]));
    const shared: Found = {
      folder: SHARED_DIR,
      root: { handle: "shared", kind: "shared", label: "Shared knowledge", avatarSeed: null },
    };
    const live: Found[] = [];
    const former: Found[] = [];
    for (const n of names) {
      if (n === SHARED_DIR) continue;
      const a = bySlug.get(n);
      if (a) {
        live.push({
          folder: n,
          root: { handle: a.slug, kind: "agent", label: a.name, avatarSeed: a.avatarSeed ?? a.slug },
        });
      } else {
        former.push({
          folder: n,
          root: { handle: formerHandle(space, n), kind: "former", label: "Former agent", avatarSeed: null },
        });
      }
    }
    live.sort((x, y) => (x.root.label < y.root.label ? -1 : x.root.label > y.root.label ? 1 : 0));
    former.forEach((f, i) => {
      if (former.length > 1 && i > 0) f.root.label = `Former agent ${i + 1}`;
    });
    return { list: [shared, ...live, ...former], memoryRoot, runAs: rt.runAs };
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

  const notFound = () => new EngineError("not_found", "That path does not exist.");
  const invalid = () => new EngineError("invalid", "That path is not allowed.");

  return {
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
        if (r.reason === "binary") return { path: p, root: hit.root, bytes: 0, content: { kind: "binary" } };
        throw r.reason === "not_found" || r.reason === "unreadable" ? notFound() : invalid();
      }
      if (r.truncated || r.bytes > MEMORY_FILE_MAX_BYTES) {
        return {
          path: p,
          root: hit.root,
          bytes: r.bytes,
          content: { kind: "too_large", limit: MEMORY_FILE_MAX_BYTES },
        };
      }
      return { path: p, root: hit.root, bytes: r.bytes, content: { kind: "text", text: redactor.redact(r.text) } };
    },
  };
}
