// Hard delete: a space, or the whole install. The database part is one transaction in `@polvo/db`
// (`purgeSpace`, `purgeInstance`); this file stops what is running first and removes the files on
// disk after. A file that cannot be removed does not stop the rest: it is logged (its path under
// the data folder and an error code, nothing else) and reported back as a leftover.
//
// What a space has on disk, under POLVO_DATA_DIR (`hex` is the space id without dashes, as in its
// schema name; see `enginePaths` in @polvo/engine):
//
//   repos/<hex>/          workspace mirrors (bare clones)
//   checkouts/<hex>/      session checkouts, with chat attachments under .polvo/attachments
//   scratch/<hex>/        scratch folders of chats without a workspace
//   memory/<hex>/         agents' memory
//   agent-home/<hex>/     the harness's home for the space
//   harness-state/<hex>/  what harnesses keep across runs (Cursor's chats)
//   policy/<hex>/         the legacy permission-rules file
//   runs/<run id>/        one folder per run (keyed by run id, so listed from the space's runs)
//
// A workspace that is one of the owner's own folders (not a clone polvo made) is not polvo's to
// delete and is left where it is.
//
// Users isolation: the space's run user owns what it made under checkouts, scratch, memory, its
// HOME (agent-home/<hex>, 0700) and harness state, and in run folders; the host has no DAC
// override, so it cannot empty those. Each such folder is first removed as the run user, the way
// the engine removes a checkout or a run folder (`workspaces.removeDirectory`, `removeRunDir`),
// then by the host. Before that, every process still running as the space's uid is killed, as
// that uid (a daemon an agent left with `setsid` outlives the run's process group: foundation
// review M1), and the delete stops if one is left: such a process would otherwise become the next
// space's run user, and could swap folders for links while the host removes them. Then the uid is
// held (ops/held-uids.ts) before the database releases it, and stays held while any of its folders
// is left: the next space never gets a uid that still owns files here. (ensureHarnessUser also
// kills any process of a uid before it hands the uid out.)
import { chmod, lstat, readdir, rm } from "node:fs/promises";
import path from "node:path";

import { listRunIds, listSpaces, purgeInstance, purgeSpace } from "@polvo/db";
import type { Space } from "@polvo/db";
import { killUidProcesses, removeRunDir } from "@polvo/engine";
import type { RunAs } from "@polvo/kernel";
import type { FastifyBaseLogger } from "fastify";

import type { ApiDeps } from "./deps.js";
import { holdUid } from "./ops/held-uids.js";
import { spaceRefOf } from "./spaces.js";

/** Folders under the data folder that hold one sub-folder per space, named by its hex. */
export const PER_SPACE_ROOTS = ["repos", "checkouts", "scratch", "memory", "agent-home", "harness-state", "policy", "attachments"] as const;
/** Folders whose every entry is install data (account deletion empties them, keeping the folder). */
const INSTALL_ROOTS = [...PER_SPACE_ROOTS, "runs"] as const;
/** Single files of the install. */
const INSTALL_FILES = ["known_hosts"] as const;
/** Roots whose space folder a run user writes into; `runs` is listed by the host (`removeRunDir`). */
const RUN_USER_ROOTS: readonly string[] = ["checkouts", "scratch", "memory", "agent-home", "harness-state"];

/** Removing as a space's run user: `workspaces.removeDirectory` (contents as `runAs`, then the host). */
export interface AsRunUser {
  runAs: RunAs;
  removeDirectory(o: { path: string; runAs: RunAs | null }): Promise<void>;
}

const HEX_RE = /^[0-9a-f]{32}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Log = Pick<FastifyBaseLogger, "warn" | "error">;

/** Gives the owner write access to every folder under `p` (a folder may be read-only). */
async function makeWritable(p: string): Promise<void> {
  const st = await lstat(p).catch(() => null); // ignore: gone already
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return;
  await chmod(p, (st.mode & 0o777) | 0o700).catch(() => undefined); // ignore: the rm after it reports
  const entries = await readdir(p).catch(() => [] as string[]); // ignore: the rm after it reports
  for (const e of entries) await makeWritable(path.join(p, e));
}

/**
 * What the run user made under `abs` (the checked absolute path of `rel`), removed as that user.
 * Never throws: whatever is left, the host's `rm` after it finds and reports. `removeDirectory`
 * removes a link as a link and refuses a folder outside the data folder (`realDir`).
 */
async function removeAsRunUser(abs: string, rel: string, as: AsRunUser): Promise<void> {
  const top = rel.split("/")[0] ?? "";
  if (top === "runs") await removeRunDir(abs, as.runAs, true, { removeDirectory: (o) => as.removeDirectory(o), rm: () => Promise.resolve() });
  else if (RUN_USER_ROOTS.includes(top))
    await as.removeDirectory({ path: abs, runAs: as.runAs }).catch(() => undefined); // ignore: the host's rm after it reports what is left
}

/**
 * Removes `rel` (relative to `root`) and everything under it. True when it is gone. Never follows
 * a symbolic link out of the folder (rm removes the link itself). With `as` (users isolation) a
 * folder the run user writes into is removed as that user first.
 */
export async function removeUnder(root: string, rel: string, log?: Log, as?: AsRunUser | null): Promise<boolean> {
  const abs = path.resolve(root, rel);
  const inside = path.relative(path.resolve(root), abs);
  if (!inside || inside.startsWith("..") || path.isAbsolute(inside)) throw new Error(`refusing to remove outside the data folder: ${rel}`);
  if (as) await removeAsRunUser(abs, rel, as);
  try {
    await rm(abs, { recursive: true, force: true });
    return true;
  } catch {
    // ignore: a read-only folder: made writable and tried once more below
  }
  try {
    await makeWritable(abs);
    await rm(abs, { recursive: true, force: true });
    return true;
  } catch (err) {
    log?.error({ path: rel, err }, "delete: a folder could not be removed");
    return false;
  }
}

/** What the removed Pages feature kept under the data folder: every page version, and unfinished uploads. */
const PAGES_LEFT = ["pages/spaces", "pages/staging"] as const;

/**
 * Pages were removed (#620): at start, the published page versions and unfinished uploads an
 * earlier version left under the data folder are deleted, nothing exported, and the log says so
 * once (the database upgrade dropped their rows). True when there was something to delete. The
 * `pages` folder itself is left: the workspace container's entrypoint makes it.
 */
export async function removePagesLeftovers(dataDir: string, log: Log): Promise<boolean> {
  const found: string[] = [];
  for (const rel of PAGES_LEFT) if (await lstat(path.join(dataDir, rel)).catch(() => null)) found.push(rel); // ignore: absent is nothing to do
  if (found.length === 0) return false;
  const left: string[] = [];
  for (const rel of found) if (!(await removeUnder(dataDir, rel, log))) left.push(rel);
  log.warn(
    { removed: found.filter((r) => !left.includes(r)), left },
    "Pages were removed in this version: the published pages and their versions were deleted from the data folder, and the database upgrade dropped their records. Nothing was exported.",
  );
  return true;
}

/** The runs a space has had, for their `runs/<id>` folders. Empty when it cannot say. */
async function runIdsOf(space: Space, log: Log): Promise<string[]> {
  try {
    return (await listRunIds(space)).filter((id) => UUID_RE.test(id));
  } catch (err) {
    log.warn({ err, spaceId: space.id }, "delete: the space's runs could not be listed; their folders stay");
    return [];
  }
}

/** Every folder of one space, relative to the data folder. */
export function spaceFolders(space: Pick<Space, "schemaName">, runIds: string[]): string[] {
  const hex = space.schemaName.slice("space_".length);
  if (!HEX_RE.test(hex)) throw new Error(`invalid space schema name: ${space.schemaName}`);
  return [...PER_SPACE_ROOTS.map((r) => `${r}/${hex}`), ...runIds.map((id) => `runs/${id}`)];
}

async function removeAll(dataDir: string, rels: string[], log: Log, as?: AsRunUser | null): Promise<string[]> {
  const leftovers: string[] = [];
  for (const rel of rels) if (!(await removeUnder(dataDir, rel, log, as))) leftovers.push(rel);
  return leftovers;
}

/** The space's run user, in users isolation with a uid assigned. Null: the host removes alone. */
export function runUserOf(deps: Pick<ApiDeps, "config" | "workspaces">, space: Pick<Space, "harnessUid" | "harnessGid">): AsRunUser | null {
  if (deps.config.isolation !== "users" || space.harnessUid === null || space.harnessGid === null) return null;
  const ws = deps.workspaces;
  if (!ws) return null;
  return { runAs: { uid: space.harnessUid, gid: space.harnessGid }, removeDirectory: (o) => ws.removeDirectory(o) };
}

/** The kill `stopRunUser` uses: true when no process of the uid is left. */
export interface StopOptions {
  kill?: (uid: number) => Promise<boolean>;
}

/**
 * Kills every process of the space's run user, as that uid (the sandbox's `killUidProcesses`:
 * never uid 0 or the API's own), and throws when one is left, so nothing is released or removed
 * while it runs. No run user (isolation none): nothing to do.
 */
export async function stopRunUser(
  as: Pick<AsRunUser, "runAs"> | null,
  kill: (uid: number) => Promise<boolean> = killUidProcesses,
): Promise<void> {
  if (!as) return;
  const uid = as.runAs.uid;
  if (!(await kill(uid).catch(() => false))) // ignore: a kill that fails counts as not cleared, which throws
    throw new Error(
      `Processes of the space's run user (uid ${uid}) could not be stopped, so nothing was deleted. Try again; if it repeats, stop that user's processes by hand.`,
    );
}

/**
 * Before the database lets go of the space's uid: hold it while its folders exist (ops/held-uids.ts).
 * Throws when it cannot, so nothing is released that could hand its files to the next space.
 */
async function holdSpaceUid(dataDir: string, space: Space, rels: string[]): Promise<void> {
  if (space.harnessUid !== null) await holdUid(dataDir, space.harnessUid, rels);
}

/**
 * Hard-deletes one space: stops its runs and automations, drops its schema and rows (one
 * transaction), then removes its folders. Resolves with the folders that could not be removed.
 * When the database part fails the space is opened again and the error rethrown: nothing is lost.
 * `o.kill` replaces `stopRunUser`'s kill (tests).
 */
export async function deleteSpace(deps: ApiDeps, space: Space, log: Log, o: StopOptions = {}): Promise<string[]> {
  const runIds = await runIdsOf(space, log);
  const folders = spaceFolders(space, runIds);
  const as = runUserOf(deps, space);
  await deps.spaces.close(space.id).catch((err: unknown) => {
    log.warn({ spaceId: space.id, err }, "delete: closing the space failed; deleting anyway");
  });
  try {
    await stopRunUser(as, o.kill);
    await holdSpaceUid(deps.config.dataDir, space, folders);
    await purgeSpace(space.id);
  } catch (err) {
    // ignore: rollback, the delete's own error is rethrown (a space that does not open is retried later)
    if (!space.archivedAt) await deps.spaces.open(spaceRefOf(space)).catch(() => undefined);
    throw err;
  }
  return removeAll(deps.config.dataDir, folders, log, as);
}

/** Every entry of the install roots, relative to the data folder. */
async function installEntries(dataDir: string): Promise<string[]> {
  const out: string[] = [];
  for (const root of INSTALL_ROOTS) {
    const names = await readdir(path.join(dataDir, root)).catch(() => [] as string[]); // ignore: absence probe
    for (const n of names) out.push(`${root}/${n}`);
  }
  for (const f of INSTALL_FILES) {
    if (await lstat(path.join(dataDir, f)).catch(() => null)) out.push(f); // ignore: absence probe
  }
  return out;
}

/**
 * Hard-deletes the whole install: every space as above, the owner, every session and sign-in, the
 * bootstrap claim (so first-run setup opens again), then every space's folders, every run folder,
 * unfinished page uploads and the known SSH hosts. Resolves with what could not be removed.
 * `o.kill` replaces `stopRunUser`'s kill (tests).
 */
export async function deleteInstall(deps: ApiDeps, log: Log, o: StopOptions = {}): Promise<string[]> {
  const all = await listSpaces({ includeArchived: true });
  const folders = new Map<string, string[]>();
  for (const s of all) folders.set(s.id, HEX_RE.test(s.schemaName.slice("space_".length)) ? spaceFolders(s, await runIdsOf(s, log)) : []);
  for (const s of all) {
    await deps.spaces.close(s.id).catch((err: unknown) => {
      log.warn({ spaceId: s.id, err }, "delete: closing a space failed; deleting anyway");
    });
  }
  try {
    for (const s of all) {
      await stopRunUser(runUserOf(deps, s), o.kill);
      await holdSpaceUid(deps.config.dataDir, s, folders.get(s.id) ?? []);
    }
    await purgeInstance();
  } catch (err) {
    // ignore: rollback, the delete's own error is rethrown (a space that does not open is retried later)
    for (const s of all) if (!s.archivedAt) await deps.spaces.open(spaceRefOf(s)).catch(() => undefined);
    throw err;
  }
  // Each space's folders first, as its run user; then every install entry (what is left of those
  // too, and anything without a space) by the host.
  const leftovers = new Set<string>();
  for (const s of all) for (const rel of await removeAll(deps.config.dataDir, folders.get(s.id) ?? [], log, runUserOf(deps, s))) leftovers.add(rel);
  for (const rel of await removeAll(deps.config.dataDir, await installEntries(deps.config.dataDir), log)) leftovers.add(rel);
  return [...leftovers];
}
