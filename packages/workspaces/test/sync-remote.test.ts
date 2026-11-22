// Commits that landed on a pushed branch's remote copy (a fix merged into it, or one Polvo landed):
// `syncToRemote` brings them into the local branch, so the next push is a fast-forward and not a
// refused one (github-autofix design 2.2). Conflicts and unsaved changes change nothing.
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { isWorkspaceError, type CheckoutRef } from "../src/index.js";
import { makeFixture, newCheckout, onFirstMove, OWNER, sh, type Fixture } from "./helpers.js";

let f: Fixture;
beforeAll(() => {
  f = makeFixture();
});
const clones: string[] = [];
afterAll(() => {
  f.cleanup();
  for (const d of clones) rmSync(d, { recursive: true, force: true });
});

let n = 0;

/** A copy with one committed change to `file`, pushed to `polvo/<name>`. */
async function pushedCopy(file: string): Promise<{ c: CheckoutRef; tip: string; branch: string }> {
  const c = await newCheckout(f);
  writeFileSync(path.join(c.checkoutPath, file), `${file}\n`);
  const tip = (await f.ws.commit(c, { message: `change ${file}`, author: OWNER })).sha!;
  const branch = `polvo/remote-${++n}`;
  await f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: branch });
  return { c, tip, branch };
}

/** A commit lands on the remote branch from elsewhere (GitHub merging a fix into it). */
function landOnRemote(branch: string, file: string, body: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "land-"));
  clones.push(dir);
  sh(dir, "clone", "-q", "-b", branch, f.remote, "w");
  const w = path.join(dir, "w");
  writeFileSync(path.join(w, file), body);
  sh(w, "add", "-A");
  sh(w, "-c", "user.name=Fixer", "-c", "user.email=fixer@example.com", "commit", "-q", "-m", `land ${file}`);
  sh(w, "push", "-q", "origin", branch);
  return sh(w, "rev-parse", "HEAD");
}

describe("sync with the remote branch", () => {
  test("fast-forwards to what landed, and the next push goes out", async () => {
    const { c, branch } = await pushedCopy("own.md");
    const landed = landOnRemote(branch, "fix.md", "fixed\n");
    expect(await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER })).toEqual({
      status: "synced",
      tipSha: landed,
      remoteSha: landed,
    });
    expect(readFileSync(path.join(c.checkoutPath, "fix.md"), "utf8")).toBe("fixed\n");
    expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(landed);
    // Its own refs are untouched by the fetch: only refs/polvo/remote/*.
    expect(sh(c.mirrorPath, "rev-parse", `refs/polvo/remote/${branch}`)).toBe(landed);
    writeFileSync(path.join(c.checkoutPath, "more.md"), "more\n");
    const next = (await f.ws.commit(c, { message: "more", author: OWNER })).sha!;
    await f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: branch });
    expect(sh(f.remote, "rev-parse", `refs/heads/${branch}`)).toBe(next);
    // Nothing more on the remote: current.
    expect(await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER })).toEqual({
      status: "current",
      tipSha: next,
      remoteSha: next,
    });
  });

  test("a file the copy holds that the remote changed moves too, whatever its stat data says", async () => {
    // Live run: GitHub merged a fix into the chat's branch, and "Sync with GitHub" failed with
    // "Entry '<file>' not uptodate. Cannot merge." on a clean copy. After the host's commit the
    // copy's index has no stat data for the committed files, and a chown, chmod or rewrite of a
    // file changes its ctime: either way read-tree refused until the index was refreshed.
    const { c, branch } = await pushedCopy("kept.md");
    const first = landOnRemote(branch, "kept.md", "fixed on the remote\n");
    expect(await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER })).toEqual({
      status: "synced",
      tipSha: first,
      remoteSha: first,
    });
    expect(readFileSync(path.join(c.checkoutPath, "kept.md"), "utf8")).toBe("fixed on the remote\n");

    // Same content, new stat data: mode changed and back (ctime), an older mtime.
    const file = path.join(c.checkoutPath, "kept.md");
    const mode = statSync(file).mode & 0o777;
    chmodSync(file, 0o600);
    chmodSync(file, mode);
    utimesSync(file, new Date("2020-01-01T00:00:00Z"), new Date("2020-01-01T00:00:00Z"));
    writeFileSync(path.join(c.checkoutPath, "README.md"), readFileSync(path.join(c.checkoutPath, "README.md")));
    expect(await f.ws.isClean(c)).toBe(true);
    const second = landOnRemote(branch, "kept.md", "fixed again\n");
    landOnRemote(branch, "README.md", "readme from the remote\n");
    const res = await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER });
    expect(res).toMatchObject({ status: "synced" });
    expect(sh(c.mirrorPath, "merge-base", "--is-ancestor", second, (res as { tipSha: string }).tipSha)).toBe("");
    expect(readFileSync(file, "utf8")).toBe("fixed again\n");
    expect(readFileSync(path.join(c.checkoutPath, "README.md"), "utf8")).toBe("readme from the remote\n");
    expect(await f.ws.isClean(c)).toBe(true);
  });

  test("both moved: a merge commit, and the next push is a fast-forward", async () => {
    const { c, branch } = await pushedCopy("mine.md");
    const landed = landOnRemote(branch, "theirs.md", "theirs\n");
    writeFileSync(path.join(c.checkoutPath, "later.md"), "later\n");
    const local = (await f.ws.commit(c, { message: "later", author: OWNER })).sha!;
    // Without the sync, the push is refused: not a fast-forward.
    await expect(f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: branch })).rejects.toThrow();
    const res = await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER });
    expect(res).toEqual({ status: "synced", tipSha: expect.any(String), remoteSha: landed, merged: true });
    const sha = (res as { tipSha: string }).tipSha;
    expect(sh(c.mirrorPath, "rev-list", "--parents", "-n", "1", sha).split(" ").slice(1)).toEqual([local, landed]);
    expect(readFileSync(path.join(c.checkoutPath, "theirs.md"), "utf8")).toBe("theirs\n");
    expect(await f.ws.isClean(c)).toBe(true);
    await f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: branch });
    expect(sh(f.remote, "rev-parse", `refs/heads/${branch}`)).toBe(sha);
  });

  test("a conflict, unsaved changes or a branch gone from the remote change nothing", async () => {
    const { c, tip, branch } = await pushedCopy("same.md");
    landOnRemote(branch, "same.md", "theirs\n");
    writeFileSync(path.join(c.checkoutPath, "same.md"), "mine again\n");
    const local = (await f.ws.commit(c, { message: "mine again", author: OWNER })).sha!;
    expect(local).not.toBe(tip);
    const res = await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER });
    expect(res).toMatchObject({ status: "conflicts", conflicts: ["same.md"] });
    expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(local);

    writeFileSync(path.join(c.checkoutPath, "draft.md"), "draft\n");
    expect(await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER })).toEqual({
      status: "unsaved",
    });
    expect(
      await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: "polvo/never-pushed", author: OWNER }),
    ).toEqual({ status: "unsaved" });
  });

  test.skipIf(process.platform === "win32")(
    "files that cannot move leave the branch where it was, and the next sync goes through",
    async () => {
      // Live run: the branch moved first, the files did not, and every later sync said "unsaved"
      // although nothing was.
      const { c, tip, branch } = await pushedCopy("block.md");
      const landed = landOnRemote(branch, "block-fix.md", "fixed\n");
      const { ws, ref, cleanup } = onFirstMove(f, c, "fail");
      try {
        await expect(
          ws.syncToRemote(ref, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER }),
        ).rejects.toThrow();
      } finally {
        cleanup();
      }
      expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(tip);
      expect(sh(c.checkoutPath, "rev-parse", "HEAD")).toBe(tip);
      expect(existsSync(path.join(c.checkoutPath, "block-fix.md"))).toBe(false);
      expect(await f.ws.isClean(c)).toBe(true);
      expect(await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER })).toEqual({
        status: "synced",
        tipSha: landed,
        remoteSha: landed,
      });
      expect(readFileSync(path.join(c.checkoutPath, "block-fix.md"), "utf8")).toBe("fixed\n");
      expect(await f.ws.isClean(c)).toBe(true);
    },
  );

  test.skipIf(process.platform === "win32")(
    "a fast-forward whose branch moved meanwhile puts the files back: retry, not unsaved",
    async () => {
      const { c, tip, branch } = await pushedCopy("race.md");
      const landed = landOnRemote(branch, "race-fix.md", "fixed\n");
      const { ws, ref, cleanup } = onFirstMove(f, c, { moveBranchTo: c.baseSha });
      const err = await ws
        .syncToRemote(ref, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER })
        .then(() => null, (e: unknown) => e)
        .finally(cleanup);
      expect(isWorkspaceError(err) && err.code).toBe("conflict");
      expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(c.baseSha);
      expect(existsSync(path.join(c.checkoutPath, "race-fix.md"))).toBe(false);
      expect(readFileSync(path.join(c.checkoutPath, "race.md"), "utf8")).toBe("race.md\n");

      // Whoever moved the branch puts it back: the copy is clean and the sync goes through.
      sh(c.mirrorPath, "update-ref", `refs/heads/${c.branch}`, tip);
      expect(await f.ws.isClean(c)).toBe(true);
      expect(await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER })).toEqual({
        status: "synced",
        tipSha: landed,
        remoteSha: landed,
      });
      expect(readFileSync(path.join(c.checkoutPath, "race-fix.md"), "utf8")).toBe("fixed\n");
    },
  );

  test.skipIf(process.platform === "win32")(
    "a merge whose branch moved meanwhile puts the files back: retry, not unsaved",
    async () => {
      const { c, branch } = await pushedCopy("mergerace.md");
      landOnRemote(branch, "theirs-race.md", "theirs\n");
      writeFileSync(path.join(c.checkoutPath, "local-race.md"), "local\n");
      const local = (await f.ws.commit(c, { message: "local", author: OWNER })).sha!;
      const { ws, ref, cleanup } = onFirstMove(f, c, { moveBranchTo: c.baseSha });
      const err = await ws
        .syncToRemote(ref, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER })
        .then(() => null, (e: unknown) => e)
        .finally(cleanup);
      expect(isWorkspaceError(err) && err.code).toBe("conflict");
      expect(existsSync(path.join(c.checkoutPath, "theirs-race.md"))).toBe(false);
      expect(readFileSync(path.join(c.checkoutPath, "local-race.md"), "utf8")).toBe("local\n");

      sh(c.mirrorPath, "update-ref", `refs/heads/${c.branch}`, local);
      expect(await f.ws.isClean(c)).toBe(true);
      const res = await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER });
      expect(res).toMatchObject({ status: "synced", merged: true });
      expect(readFileSync(path.join(c.checkoutPath, "theirs-race.md"), "utf8")).toBe("theirs\n");
    },
  );

  /**
   * The state a sync left before files moved first: the mirror's branch at what landed, the copy's
   * HEAD and files still at its old tip.
   */
  async function behindItsTip(file: string) {
    const { c, tip, branch } = await pushedCopy(file);
    const landed = landOnRemote(branch, `${file}.fix`, "fixed\n");
    sh(c.mirrorPath, "fetch", "-q", f.remote, `refs/heads/${branch}:refs/polvo/test/${branch}`);
    sh(c.mirrorPath, "update-ref", `refs/heads/${c.branch}`, landed, tip);
    return { c, tip, branch, landed };
  }

  test("a copy left behind its own tip is brought up to it, and the sync goes on", async () => {
    const { c, tip, branch, landed } = await behindItsTip("behind.md");
    // What the owner saw: the fix shows as a change that removes it.
    expect(await f.ws.isClean(c)).toBe(false);
    expect(sh(c.checkoutPath, "rev-parse", "HEAD")).toBe(tip);
    expect(await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER })).toEqual({
      status: "current",
      tipSha: landed,
      remoteSha: landed,
    });
    expect(readFileSync(path.join(c.checkoutPath, "behind.md.fix"), "utf8")).toBe("fixed\n");
    expect(sh(c.checkoutPath, "rev-parse", "HEAD")).toBe(landed);
    expect(sh(c.checkoutPath, "symbolic-ref", "HEAD")).toBe(`refs/heads/${c.branch}`);
    expect(sh(c.checkoutPath, "status", "--porcelain")).toBe("");
    expect(await f.ws.isClean(c)).toBe(true);

    // More lands later: an ordinary fast-forward from there.
    const more = landOnRemote(branch, "more.md", "more\n");
    expect(await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER })).toEqual({
      status: "synced",
      tipSha: more,
      remoteSha: more,
    });
    expect(readFileSync(path.join(c.checkoutPath, "more.md"), "utf8")).toBe("more\n");
  });

  test("a copy behind its tip with an unsaved edit: unsaved, and nothing is touched", async () => {
    const { c, tip, branch, landed } = await behindItsTip("edited.md");
    writeFileSync(path.join(c.checkoutPath, "edited.md"), "an unsaved edit\n");
    expect(await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER })).toEqual({
      status: "unsaved",
    });
    expect(readFileSync(path.join(c.checkoutPath, "edited.md"), "utf8")).toBe("an unsaved edit\n");
    expect(existsSync(path.join(c.checkoutPath, "edited.md.fix"))).toBe(false);
    expect(sh(c.checkoutPath, "rev-parse", "HEAD")).toBe(tip);
    expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(landed);

    // A new file counts as unsaved too.
    writeFileSync(path.join(c.checkoutPath, "edited.md"), "edited.md\n");
    writeFileSync(path.join(c.checkoutPath, "new.md"), "new\n");
    expect(await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER })).toEqual({
      status: "unsaved",
    });
    expect(existsSync(path.join(c.checkoutPath, "edited.md.fix"))).toBe(false);
    expect(sh(c.checkoutPath, "rev-parse", "HEAD")).toBe(tip);
  });

  test("a clean copy at its tip: nothing to bring up, the sync is as before", async () => {
    const { c, tip, branch } = await pushedCopy("attip.md");
    expect(await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER })).toEqual({
      status: "current",
      tipSha: tip,
      remoteSha: tip,
    });
    expect(sh(c.checkoutPath, "rev-parse", "HEAD")).toBe(tip);
    expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(tip);
  });

  test("a branch that is not on the remote is gone", async () => {
    const c = await newCheckout(f);
    expect(
      await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: "polvo/never-pushed", author: OWNER }),
    ).toEqual({ status: "gone" });
  });
});
