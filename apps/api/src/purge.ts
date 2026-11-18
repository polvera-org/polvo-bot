// Hard delete: a space, or the whole install. The database part is one transaction in `@polvo/db`
// (`purgeSpace`, `purgeInstance`); this file stops what is running first and removes the files on
// disk after. A file that cannot be removed does not stop the rest: it is logged (its path under
// the data folder and an error code, nothing else) and reported back as a leftover.
//
// What a space has on disk, under POLVO_DATA_DIR (`hex` is the space id without dashes, as in its
// schema name; see `enginePaths` in @polvo/engine and `pageRel` in @polvo/pages):
//
//   repos/<hex>/          workspace mirrors (bare clones)
//   checkouts/<hex>/      session checkouts, with chat attachments under .polvo/attachments
//   scratch/<hex>/        scratch folders of chats without a workspace
//   memory/<hex>/         agents' memory
//   agent-home/<hex>/     the harness's home for the space
//   harness-state/<hex>/  what harnesses keep across runs (Cursor's chats)
//   policy/<hex>/         the legacy permission-rules file
//   pages/spaces/<hex>/   published pages, every version (stored read-only)
//   runs/<run id>/        one folder per run (keyed by run id, so listed from the space's runs)
//
// A workspace that is one of the owner's own folders (not a clone polvo made) is not polvo's to
// delete and is left where it is.
import { chmod, lstat, readdir, rm } from "node:fs/promises";
import path from "node:path";

import { listSpaces, purgeInstance, purgeSpace, runs, withLandlordDb, withSpaceDb } from "@polvo/db";
import type { Space } from "@polvo/db";
import type { FastifyBaseLogger } from "fastify";

import type { ApiDeps } from "./deps.js";
import { spaceRefOf } from "./routes/instance.js";

/** Folders under the data folder that hold one sub-folder per space, named by its hex. */
export const PER_SPACE_ROOTS = ["repos", "checkouts", "scratch", "memory", "agent-home", "harness-state", "policy", "pages/spaces"] as const;
/** Folders whose every entry is install data (account deletion empties them, keeping the folder). */
const INSTALL_ROOTS = [...PER_SPACE_ROOTS, "runs", "pages/staging"] as const;
/** Single files of the install. */
const INSTALL_FILES = ["known_hosts"] as const;

const HEX_RE = /^[0-9a-f]{32}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Log = Pick<FastifyBaseLogger, "warn" | "error">;

const errCode = (err: unknown): string =>
  typeof err === "object" && err !== null && typeof (err as { code?: unknown }).code === "string"
    ? (err as { code: string }).code
    : err instanceof Error
      ? err.name
      : "error";

/** Gives the owner write access to every folder under `p` (published pages are read-only). */
async function makeWritable(p: string): Promise<void> {
  const st = await lstat(p).catch(() => null);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return;
  await chmod(p, (st.mode & 0o777) | 0o700).catch(() => undefined);
  const entries = await readdir(p).catch(() => [] as string[]);
  for (const e of entries) await makeWritable(path.join(p, e));
}

/**
 * Removes `rel` (relative to `root`) and everything under it. True when it is gone. Never follows
 * a symbolic link out of the folder (rm removes the link itself).
 */
export async function removeUnder(root: string, rel: string, log?: Log): Promise<boolean> {
  const abs = path.resolve(root, rel);
  const inside = path.relative(path.resolve(root), abs);
  if (!inside || inside.startsWith("..") || path.isAbsolute(inside)) throw new Error(`refusing to remove outside the data folder: ${rel}`);
  try {
    await rm(abs, { recursive: true, force: true });
    return true;
  } catch {
    // A read-only folder (a published page version): make it writable and try once more.
  }
  try {
    await makeWritable(abs);
    await rm(abs, { recursive: true, force: true });
    return true;
  } catch (err) {
    log?.error({ path: rel, err: errCode(err) }, "delete: a folder could not be removed");
    return false;
  }
}

/** The runs a space has had, for their `runs/<id>` folders. Empty when it cannot say. */
async function runIdsOf(space: Space): Promise<string[]> {
  try {
    const rows = await withSpaceDb({ spaceId: space.id, schemaName: space.schemaName }, (db) => db.select({ id: runs.id }).from(runs));
    return rows.map((r) => r.id).filter((id) => UUID_RE.test(id));
  } catch {
    return [];
  }
}

/** Every folder of one space, relative to the data folder. */
export function spaceFolders(space: Pick<Space, "schemaName">, runIds: string[]): string[] {
  const hex = space.schemaName.slice("space_".length);
  if (!HEX_RE.test(hex)) throw new Error(`invalid space schema name: ${space.schemaName}`);
  return [...PER_SPACE_ROOTS.map((r) => `${r}/${hex}`), ...runIds.map((id) => `runs/${id}`)];
}

async function removeAll(dataDir: string, rels: string[], log: Log): Promise<string[]> {
  const leftovers: string[] = [];
  for (const rel of rels) if (!(await removeUnder(dataDir, rel, log))) leftovers.push(rel);
  return leftovers;
}

/**
 * Hard-deletes one space: stops its runs and automations, drops its schema and rows (one
 * transaction), then removes its folders. Resolves with the folders that could not be removed.
 * When the database part fails the space is opened again and the error rethrown: nothing is lost.
 */
export async function deleteSpace(deps: ApiDeps, space: Space, log: Log): Promise<string[]> {
  const runIds = await runIdsOf(space);
  await deps.spaces.close(space.id).catch((err: unknown) => {
    log.warn({ spaceId: space.id, err: errCode(err) }, "delete: closing the space failed; deleting anyway");
  });
  try {
    await purgeSpace(space.id);
  } catch (err) {
    if (!space.archivedAt) await deps.spaces.open(spaceRefOf(space)).catch(() => undefined);
    throw err;
  }
  return removeAll(deps.config.dataDir, spaceFolders(space, runIds), log);
}

/** Every entry of the install roots, relative to the data folder. */
async function installEntries(dataDir: string): Promise<string[]> {
  const out: string[] = [];
  for (const root of INSTALL_ROOTS) {
    const names = await readdir(path.join(dataDir, root)).catch(() => [] as string[]);
    for (const n of names) out.push(`${root}/${n}`);
  }
  for (const f of INSTALL_FILES) {
    if (await lstat(path.join(dataDir, f)).catch(() => null)) out.push(f);
  }
  return out;
}

/**
 * Hard-deletes the whole install: every space as above, the owner, every session and sign-in, the
 * bootstrap claim (so first-run setup opens again), then every space's folders, every run folder,
 * unfinished page uploads and the known SSH hosts. Resolves with what could not be removed.
 */
export async function deleteInstall(deps: ApiDeps, log: Log): Promise<string[]> {
  const all = await withLandlordDb((db) => listSpaces(db, { includeArchived: true }));
  for (const s of all) {
    await deps.spaces.close(s.id).catch((err: unknown) => {
      log.warn({ spaceId: s.id, err: errCode(err) }, "delete: closing a space failed; deleting anyway");
    });
  }
  try {
    await purgeInstance();
  } catch (err) {
    for (const s of all) if (!s.archivedAt) await deps.spaces.open(spaceRefOf(s)).catch(() => undefined);
    throw err;
  }
  return removeAll(deps.config.dataDir, await installEntries(deps.config.dataDir), log);
}
