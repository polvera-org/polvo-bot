// Folder guards: a checkout's files before a run that must change nothing (an ask on a harness that
// cannot run read-only, which writes in its folder without asking), the check after it, and the
// way back when it did change something. Split from workspaces.ts.
//
// The state is a tree of the working tree's bytes as they are: tracked and untracked files, minus
// ignored ones and polvo's own (`.polvo/`), staged by the host into an index and an object store
// of the guard's own (a bare repository in the mirror's `polvo/guard/`, host-only, that borrows the
// mirror's objects for the tip). Its `info/attributes` switches every conversion off (line ends,
// filters, `ident`, encodings), so a blob holds the file's exact bytes whatever the repository's
// `.gitattributes` says. The checkout's own `.git` is never read or written.
import { randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type { WsCore } from "./core.js";
import { WorkspaceError } from "./errors.js";
import { POLVO_EXCLUDES, POLVO_EXCLUDE_PATHSPECS, realDir, safeRepoRel } from "./paths.js";
import { util } from "./proc.js";
import type { SnapshotOps } from "./snapshot.js";
import type { CheckoutRef, SkippedFile } from "./types.js";

/** Every conversion between a file and its blob, off: a blob is the file's bytes. */
const RAW_ATTRIBUTES = "* -text -crlf -eol -filter -ident -working-tree-encoding\n";
/** More changed paths than this are not put back: an ask that changes that much is not guessed at. */
const MAX_RESTORE_PATHS = 500;
/** What `restore` writes: a file, an executable file, a link. */
const PUT_BACK_MODES = new Set(["100644", "100755", "120000"]);

/** A checkout's files at one moment: the branch tip and a tree of the working tree's bytes. */
export interface FolderState {
  tip: string;
  tree: string;
  /** Files the state could not take (too large, another owner's, a nested repository). */
  skipped: SkippedFile[];
}

/** One changed path between two trees, from `diff-tree --raw`. */
interface Change {
  path: string;
  /** The mode and blob before; null when the path did not exist. */
  before: { mode: string; sha: string } | null;
}

export interface FolderGuard {
  /** The guard's own repository: it holds the state before, until `close`. */
  dir: string;
  before: FolderState;
  /** The paths that differ from `before` now; empty when the folder is as it was. */
  changed(): Promise<string[]>;
  /**
   * Puts back every path that differs from `before`, then checks the folder against it again.
   * Only those paths are touched; a file the run did not change is never rewritten. Throws when it
   * cannot be done or proven (`refused`: the branch moved, a file it cannot read such as a nested
   * repository, too many paths, a path whose folder resolves outside the checkout, a folder that
   * still differs after; `git`: a write that failed):
   * the folder is then not put back any further, and `dir` still holds the files from before.
   */
  restore(): Promise<void>;
  /** Removes the guard's repository, and with it the state before. */
  close(): Promise<void>;
}

export function createGuardOps(core: WsCore, snap: SnapshotOps) {
  const { launcher, hostGit, mirrorOf, checkRef, dataDir } = core;

  /**
   * The checkout's files now, as a guard state. `before` is refused when it cannot hold every file
   * (a file it skipped could change unseen): a guard is then not given.
   */
  async function guardFolder(c: CheckoutRef): Promise<FolderGuard> {
    checkRef(c);
    const mirror = await mirrorOf(c.mirrorPath);
    const checkout = await realDir(c.checkoutPath, await dataDir(), "checkout");
    const dir = path.join(mirror, "polvo", "guard", randomBytes(8).toString("hex"));
    const close = () => rm(dir, { recursive: true, force: true });
    let n = 0;
    const stateNow = async (): Promise<FolderState> => {
      const tip = await snap.tipOf(mirror, c);
      const index = path.join(dir, `index-${(n += 1)}`);
      try {
        const { G, skipped } = await snap.snapshotWith(dir, checkout, index, tip, c.runAs, POLVO_EXCLUDE_PATHSPECS);
        const tree = (await G(["write-tree"])).stdout.trim();
        return { tip, tree, skipped };
      } finally {
        await rm(index, { force: true });
      }
    };
    let before: FolderState;
    try {
      await mkdir(path.dirname(dir), { recursive: true, mode: 0o700 });
      await hostGit(dir, ["init", "--bare", "-q", "--template="]);
      await mkdir(path.join(dir, "info"), { recursive: true });
      await mkdir(path.join(dir, "objects", "info"), { recursive: true });
      await writeFile(path.join(dir, "info", "attributes"), RAW_ATTRIBUTES);
      // The mirror's excludes (polvo's files), as the snapshot reads them.
      // ignore: a mirror without the file gets polvo's own lines
      const excludes = await readFile(path.join(mirror, "info", "exclude"), "utf8").catch(
        () => `${POLVO_EXCLUDES.join("\n")}\n`,
      );
      await writeFile(path.join(dir, "info", "exclude"), excludes);
      // The tip's objects come from the mirror; what the guard stages stays in its own store.
      await writeFile(path.join(dir, "objects", "info", "alternates"), `${path.join(mirror, "objects")}\n`);
      before = await stateNow();
      if (before.skipped.length)
        throw new WorkspaceError(
          "refused",
          `the folder has files polvo cannot read for a check (${before.skipped[0]!.path}${before.skipped.length > 1 ? ` and ${before.skipped.length - 1} more` : ""})`,
        );
    } catch (err) {
      await close();
      throw err;
    }

    async function changesSince(now: FolderState): Promise<Change[]> {
      const out = (
        await hostGit(dir, ["diff-tree", "-r", "-z", "--no-renames", "--raw", before.tree, now.tree])
      ).stdout;
      const parts = out.split("\0");
      const changes: Change[] = [];
      for (let i = 0; i + 1 < parts.length; i += 2) {
        const meta = parts[i]!;
        const rel = parts[i + 1]!;
        if (!meta.startsWith(":")) continue;
        const [oldMode, , oldSha] = meta.slice(1).split(" ");
        changes.push({
          path: rel,
          before: oldMode && oldSha && !/^0+$/.test(oldMode) ? { mode: oldMode, sha: oldSha } : null,
        });
      }
      return changes;
    }

    const differs = (now: FolderState) => now.tip !== before.tip || now.tree !== before.tree || now.skipped.length > 0;

    async function changed(): Promise<string[]> {
      const now = await stateNow();
      if (!differs(now)) return [];
      const paths = (await changesSince(now)).map((x) => x.path);
      for (const s of now.skipped) if (!paths.includes(s.path)) paths.push(s.path);
      if (now.tip !== before.tip) paths.push("(the branch tip)");
      return paths;
    }

    /** Runs a fixed utility as the harness user (the files are its own). */
    const asUser = (bin: string, args: string[], input?: Buffer) =>
      util(bin, args, { runAs: c.runAs, launcher, ...(input ? { input } : {}) });

    /**
     * Refuses a path whose folder, resolved, is not inside the checkout: a folder swapped for a link
     * would make the writes below land outside it. The nearest folder that exists is resolved;
     * `mkdir -p` makes the rest under it.
     */
    async function parentInside(rel: string, abs: string): Promise<void> {
      for (let at = path.dirname(abs); ; at = path.dirname(at)) {
        let real: string;
        try {
          real = await realpath(at);
        } catch (err) {
          const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
          if (missing && at !== checkout && at !== path.dirname(at)) continue;
          throw new WorkspaceError("refused", `the folder of ${rel} cannot be checked`, { cause: err });
        }
        if (real !== checkout && !real.startsWith(checkout + path.sep))
          throw new WorkspaceError("refused", `the folder of ${rel} is outside the checkout now`);
        return;
      }
    }

    /** One path back to its state before: written through a new file beside it, then renamed over it. */
    async function putBack(x: Change): Promise<void> {
      const rel = safeRepoRel(x.path);
      const abs = path.join(checkout, rel);
      await parentInside(rel, abs);
      // ignore: not there is fine for every case below
      const st = await lstat(abs).catch(() => null);
      if (!x.before) {
        if (st?.isDirectory()) throw new WorkspaceError("refused", `${rel} is a folder now`);
        if (st) await asUser("/bin/rm", ["-f", "--", abs]);
        return;
      }
      const { mode, sha } = x.before;
      // A folder where the file was (empty, else this fails) or a link: gone first, so the rename
      // below replaces the path itself and never follows it.
      if (st?.isDirectory()) await asUser("/bin/rmdir", ["--", abs]);
      else if (st?.isSymbolicLink()) await asUser("/bin/rm", ["-f", "--", abs]);
      const parent = path.dirname(abs);
      await asUser("/bin/mkdir", ["-p", "--", parent]);
      const bytes = (await hostGit(dir, ["cat-file", "blob", sha])).raw;
      const tmp = path.join(parent, `.polvo-restore-${randomBytes(6).toString("hex")}`);
      try {
        if (mode === "120000") await asUser("/bin/ln", ["-s", "--", bytes.toString("utf8"), tmp]);
        else {
          await asUser("/usr/bin/tee", ["--", tmp], bytes);
          if (mode === "100755") await asUser("/bin/chmod", ["+x", "--", tmp]);
        }
        await asUser("/bin/mv", ["-f", "--", tmp, abs]);
      } catch (err) {
        // ignore: best effort; the check after the restore sees a file left behind
        await asUser("/bin/rm", ["-f", "--", tmp]).catch(() => undefined);
        throw err;
      }
    }

    async function restore(): Promise<void> {
      const now = await stateNow();
      if (!differs(now)) return;
      if (now.tip !== before.tip) throw new WorkspaceError("refused", "the branch moved meanwhile");
      if (now.skipped.length)
        throw new WorkspaceError("refused", `a changed file cannot be read for the check (${now.skipped[0]!.path})`);
      const changes = await changesSince(now);
      if (changes.length > MAX_RESTORE_PATHS)
        throw new WorkspaceError("refused", `too many changed files to put back (${changes.length})`);
      // Checked before anything is written: a path git would refuse, or a submodule.
      for (const x of changes) {
        const rel = safeRepoRel(x.path);
        if (x.before && !PUT_BACK_MODES.has(x.before.mode))
          throw new WorkspaceError("refused", `${x.path} is not a file or a link (${x.before.mode})`);
        await parentInside(rel, path.join(checkout, rel));
      }
      // What was not there goes first: a file can then take the place of a folder made meanwhile.
      for (const x of changes.filter((y) => !y.before)) await putBack(x);
      for (const x of changes.filter((y) => y.before)) await putBack(x);
      const after = await stateNow();
      if (differs(after)) throw new WorkspaceError("refused", "the folder still differs after putting it back");
    }

    return { dir, before, changed, restore, close };
  }

  return { guardFolder };
}
