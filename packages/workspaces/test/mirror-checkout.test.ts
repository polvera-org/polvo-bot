import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { isWorkspaceError } from "../src/index.js";
import { makeFixture, mirrorOf, newCheckout, onFirstMove, sh, type Fixture } from "./helpers.js";

let f: Fixture;
beforeAll(() => {
  f = makeFixture();
});
afterAll(() => f.cleanup());

describe("mirrors", () => {
  test("a path workspace is mirrored without touching the owner's repository", async () => {
    const refsBefore = sh(f.owner, "for-each-ref");
    const mirrorPath = path.join(f.data, "repos", "space1", "path.git");
    mkdirSync(path.dirname(mirrorPath), { recursive: true });
    const lines: string[] = [];
    const r = await f.ws.createMirror({
      source: { kind: "path", path: f.owner },
      mirrorPath,
      gid: null,
      onProgress: (l) => lines.push(l),
    });
    expect(r.defaultBranch).toBe("main");
    // the owner's origin had a token in it: stripped, never copied
    expect(r.remoteUrl).toBe("https://github.com/acme/app.git");
    expect(readFileSync(path.join(mirrorPath, "config"), "utf8")).not.toContain("secret-token");
    expect(sh(f.owner, "for-each-ref")).toBe(refsBefore);
    expect(sh(f.owner, "status", "--porcelain")).toBe("");
    expect(existsSync(path.join(mirrorPath, "hooks"))).toBe(false);
    expect(readFileSync(path.join(mirrorPath, "info", "exclude"), "utf8")).toContain(".polvo/");
    expect(sh(mirrorPath, "config", "--get", "gc.auto")).toBe("0");
    // git's progress goes to stderr; each line reaches the caller as it comes, trimmed.
    expect(lines.some((l) => l.startsWith("Cloning into bare repository"))).toBe(true);
    expect(lines.every((l) => l === l.trim() && l !== "")).toBe(true);
  });

  test("a clone URL workspace (a local bare repo standing in for the remote)", async () => {
    const mirrorPath = path.join(f.data, "repos", "space2", "clone.git");
    mkdirSync(path.dirname(mirrorPath), { recursive: true });
    const lines: string[] = [];
    const r = await f.ws.createMirror({
      source: { kind: "clone", url: f.remote },
      mirrorPath,
      gid: null,
      onProgress: (l) => lines.push(l),
    });
    expect(r).toEqual({ defaultBranch: "main", remoteUrl: f.remote });
    expect(lines.some((l) => l.startsWith("Cloning into bare repository"))).toBe(true);
  });

  test("an empty remote (no commits yet) is refused as such, and nothing is left behind", async () => {
    const empty = path.join(f.tmp, "empty-remote.git");
    sh(f.tmp, "init", "-q", "--bare", "-b", "main", empty);
    const mirrorPath = path.join(f.data, "repos", "space2", "empty.git");
    mkdirSync(path.dirname(mirrorPath), { recursive: true });
    await expect(
      f.ws.createMirror({ source: { kind: "clone", url: empty }, mirrorPath, gid: null }),
    ).rejects.toMatchObject({ code: "base", message: "the repository has no commits yet" });
    expect(existsSync(mirrorPath)).toBe(false);
  });

  test("a non-repository path is refused with a plain reason, and nothing is left behind", async () => {
    const notRepo = path.join(f.tmp, "plain");
    mkdirSync(notRepo);
    const mirrorPath = path.join(f.data, "repos", "space1", "bad.git");
    await expect(
      f.ws.createMirror({ source: { kind: "path", path: notRepo }, mirrorPath, gid: null }),
    ).rejects.toMatchObject({ code: "notfound", message: "the path is not a git repository" });
    expect(existsSync(mirrorPath)).toBe(false);
  });

  test("credentials in a clone URL are refused", async () => {
    const mirrorPath = path.join(f.data, "repos", "space1", "cred.git");
    await expect(
      f.ws.createMirror({
        source: { kind: "clone", url: "https://x:tok@github.com/a/b.git" },
        mirrorPath,
        gid: null,
      }),
    ).rejects.toMatchObject({ code: "config" });
  });

  test("a mirror outside the data directory is refused", async () => {
    await expect(
      f.ws.createMirror({
        source: { kind: "path", path: f.owner },
        mirrorPath: path.join(f.tmp, "out.git"),
        gid: null,
      }),
    ).rejects.toMatchObject({ code: "confinement" });
  });

  test("mirror files are group-readable and never group-writable when a gid is given", async () => {
    const gid = process.getgid!();
    const mirrorPath = path.join(f.data, "repos", "space3", "g.git");
    mkdirSync(path.dirname(mirrorPath), { recursive: true });
    await f.ws.createMirror({ source: { kind: "path", path: f.owner }, mirrorPath, gid });
    const walk = (p: string): string[] => {
      const st = lstatSync(p);
      const bad = st.mode & 0o020 ? [p] : [];
      if (!st.isDirectory()) return bad;
      return [...bad, ...readdirSync(p).flatMap((e: string) => walk(path.join(p, e)))];
    };
    expect(walk(mirrorPath)).toEqual([]);
    expect(statSync(path.join(mirrorPath, "polvo", "index")).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(mirrorPath, "HEAD")).mode & 0o040).toBe(0o040);
  });

  test("update base fetches new commits and never touches agent/* branches", async () => {
    const c = await newCheckout(f);
    const tipBefore = sh(c.mirrorPath, "rev-parse", c.branch);
    writeFileSync(path.join(f.owner, "NEW.md"), "new\n");
    sh(f.owner, "add", "-A");
    sh(f.owner, "commit", "-q", "-m", "new");
    // an upstream branch with the same agent name must not overwrite ours
    sh(f.owner, "branch", "-f", c.branch, "HEAD");
    await f.ws.updateBase({ mirrorPath: c.mirrorPath });
    expect(sh(c.mirrorPath, "rev-parse", "main")).toBe(sh(f.owner, "rev-parse", "main"));
    expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(tipBefore);
    sh(f.owner, "branch", "-D", c.branch);
  });
});

describe("fetch and sync", () => {
  test("counts what the base gained, moves a clean checkout to it, refuses unsaved work", async () => {
    const c = await newCheckout(f);
    const ref = { ...c };
    writeFileSync(path.join(f.owner, "SYNC.md"), "one\n");
    sh(f.owner, "add", "-A");
    sh(f.owner, "commit", "-q", "-m", "sync one");
    await f.ws.updateBase({ mirrorPath: c.mirrorPath });
    expect(await f.ws.behind({ mirrorPath: c.mirrorPath, baseBranch: "main", baseSha: c.baseSha })).toBe(1);

    // Unsaved work: nothing moves.
    writeFileSync(path.join(c.checkoutPath, "draft.md"), "mine\n");
    expect(await f.ws.syncToBase(ref, "main")).toMatchObject({ status: "unsaved", baseSha: c.baseSha });
    expect(existsSync(path.join(c.checkoutPath, "SYNC.md"))).toBe(false);

    // Clean: the files and the branch move to the base's tip.
    await f.ws.discard(ref, { force: false }).catch(() => undefined);
    const fresh = await newCheckout(f);
    const tip = sh(fresh.mirrorPath, "rev-parse", "main");
    writeFileSync(path.join(f.owner, "SYNC2.md"), "two\n");
    sh(f.owner, "add", "-A");
    sh(f.owner, "commit", "-q", "-m", "sync two");
    await f.ws.updateBase({ mirrorPath: fresh.mirrorPath });
    const next = sh(f.owner, "rev-parse", "main");
    expect(await f.ws.behind({ mirrorPath: fresh.mirrorPath, baseBranch: "main", baseSha: tip })).toBe(1);
    const synced = await f.ws.syncToBase({ ...fresh }, "main");
    expect(synced).toEqual({ status: "synced", baseSha: next });
    expect(readFileSync(path.join(fresh.checkoutPath, "SYNC2.md"), "utf8")).toBe("two\n");
    expect(sh(fresh.mirrorPath, "rev-parse", fresh.branch)).toBe(next);
    const after = { ...fresh, baseSha: next };
    expect(await f.ws.isClean(after)).toBe(true);
    expect(await f.ws.syncToBase(after, "main")).toEqual({ status: "current", baseSha: next });
  });

  test("moves a clean copy whose files have new stat data (a chmod, a touch) to the base's tip", async () => {
    writeFileSync(path.join(f.owner, "STAT.md"), "one\n");
    sh(f.owner, "add", "-A");
    sh(f.owner, "commit", "-q", "-m", "stat one");
    await f.ws.updateBase({ mirrorPath: await mirrorOf(f) });
    const c = await newCheckout(f);
    const file = path.join(c.checkoutPath, "STAT.md");
    const mode = statSync(file).mode & 0o777;
    chmodSync(file, 0o600);
    chmodSync(file, mode);
    utimesSync(file, new Date("2020-01-01T00:00:00Z"), new Date("2020-01-01T00:00:00Z"));
    writeFileSync(path.join(f.owner, "STAT.md"), "two\n");
    sh(f.owner, "commit", "-q", "-am", "stat two");
    await f.ws.updateBase({ mirrorPath: c.mirrorPath });
    const next = sh(f.owner, "rev-parse", "main");
    expect(await f.ws.syncToBase({ ...c }, "main")).toEqual({ status: "synced", baseSha: next });
    expect(readFileSync(file, "utf8")).toBe("two\n");
  });

  test.skipIf(process.platform === "win32")(
    "files that cannot move leave the branch where it was, and the next sync goes through",
    async () => {
      const c = await newCheckout(f);
      const tip = sh(c.mirrorPath, "rev-parse", c.branch);
      writeFileSync(path.join(f.owner, "BLOCK.md"), "base\n");
      sh(f.owner, "add", "-A");
      sh(f.owner, "commit", "-q", "-m", "block");
      await f.ws.updateBase({ mirrorPath: c.mirrorPath });
      const next = sh(f.owner, "rev-parse", "main");
      const { ws, ref, cleanup } = onFirstMove(f, c, "fail");
      try {
        await expect(ws.syncToBase(ref, "main")).rejects.toThrow();
      } finally {
        cleanup();
      }
      expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(tip);
      expect(existsSync(path.join(c.checkoutPath, "BLOCK.md"))).toBe(false);
      expect(await f.ws.isClean(c)).toBe(true);
      expect(await f.ws.syncToBase({ ...c }, "main")).toEqual({ status: "synced", baseSha: next });
      expect(readFileSync(path.join(c.checkoutPath, "BLOCK.md"), "utf8")).toBe("base\n");
      expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(next);
    },
  );
});

describe("checkouts", () => {
  test("borrows objects from the mirror, on agent/<slug>, with the app's layout", async () => {
    const memoryDir = path.join(f.data, "memory", "space1", "ada");
    mkdirSync(memoryDir, { recursive: true });
    const c = await newCheckout(f, { memory: { agentSlug: "ada", dir: memoryDir } });
    const gitDir = path.join(c.checkoutPath, ".git");
    expect(readFileSync(path.join(gitDir, "objects", "info", "alternates"), "utf8").trim()).toBe(
      path.join(c.mirrorPath, "objects"),
    );
    expect(sh(c.checkoutPath, "count-objects")).toMatch(/^0 objects/);
    expect(sh(c.checkoutPath, "symbolic-ref", "--short", "HEAD")).toBe(c.branch);
    expect(c.branch).toMatch(/^agent\/[a-z0-9-]+$/);
    expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(c.baseSha);
    expect(existsSync(path.join(gitDir, "hooks"))).toBe(false);
    expect(readFileSync(path.join(gitDir, "info", "exclude"), "utf8")).toContain(".polvo/");
    for (const d of ["attachments", "scratch", "memory"]) {
      expect(statSync(path.join(c.checkoutPath, ".polvo", d)).isDirectory()).toBe(true);
    }
    expect(readlinkSync(path.join(c.checkoutPath, ".polvo", "memory", "ada"))).toBe(memoryDir);
    expect(sh(c.checkoutPath, "status", "--porcelain")).toBe("");
    expect(readFileSync(path.join(c.checkoutPath, "README.md"), "utf8")).toBe("hello\n");
  });

  test("the same slug twice is a conflict, and the first checkout is untouched", async () => {
    const mirrorPath = await mirrorOf(f);
    await f.ws.createCheckout({
      mirrorPath,
      checkoutPath: path.join(f.data, "checkouts", "space1", "dup1"),
      baseBranch: "main",
      slug: "dup-abc123",
      runAs: null,
    });
    const err = await f.ws
      .createCheckout({
        mirrorPath,
        checkoutPath: path.join(f.data, "checkouts", "space1", "dup2"),
        baseBranch: "main",
        slug: "dup-abc123",
        runAs: null,
      })
      .catch((e: unknown) => e);
    expect(isWorkspaceError(err, "conflict")).toBe(true);
    expect(existsSync(path.join(f.data, "checkouts", "space1", "dup2"))).toBe(false);
    expect(existsSync(path.join(f.data, "checkouts", "space1", "dup1", ".git"))).toBe(true);
  });

  test("bad slugs and base branches are refused before git runs", async () => {
    const mirrorPath = await mirrorOf(f);
    const base = {
      mirrorPath,
      checkoutPath: path.join(f.data, "checkouts", "space1", "bad"),
      runAs: null,
    };
    for (const slug of ["--upload-pack=x", "Upper", "a/b", "", "a..b", "x".repeat(61)]) {
      await expect(
        f.ws.createCheckout({ ...base, baseBranch: "main", slug }),
      ).rejects.toMatchObject({ code: "config" });
    }
    await expect(
      f.ws.createCheckout({ ...base, baseBranch: "--orphan", slug: "ok" }),
    ).rejects.toMatchObject({ code: "config" });
    await expect(
      f.ws.createCheckout({ ...base, baseBranch: "nope", slug: "ok" }),
    ).rejects.toMatchObject({ code: "base" });
    expect(sh(mirrorPath, "branch", "--list", "agent/ok")).toBe("");
  });

  test("scratch folders have the layout without .git", async () => {
    const p = path.join(f.data, "scratch", "space1", "chat1");
    const r = await f.ws.createScratch({ path: p, gid: null });
    expect(r.path).toBe(p);
    expect(existsSync(path.join(p, ".git"))).toBe(false);
    expect(statSync(path.join(p, ".polvo", "attachments")).isDirectory()).toBe(true);
    await f.ws.removeDirectory({ path: p, runAs: null });
    expect(existsSync(p)).toBe(false);
  });

  test("stale listing reports idle folders and deletes nothing", async () => {
    const c = await newCheckout(f);
    const old = (Date.now() - 30 * 86_400_000) / 1000;
    const touchAll = (p: string): void => {
      const st = lstatSync(p);
      if (st.isSymbolicLink()) return;
      if (st.isDirectory()) for (const e of readdirSync(p)) touchAll(path.join(p, e));
      utimesSync(p, old, old);
    };
    touchAll(c.checkoutPath);
    const stale = await f.ws.listStale({
      roots: [path.join(f.data, "checkouts", "space1")],
      days: 14,
    });
    const mine = stale.find((s) => s.path === c.checkoutPath);
    expect(mine).toMatchObject({ kind: "checkout" });
    expect(mine!.idleDays).toBeGreaterThanOrEqual(29);
    writeFileSync(path.join(c.checkoutPath, "src", "fresh.ts"), "x\n");
    const again = await f.ws.listStale({
      roots: [path.join(f.data, "checkouts", "space1")],
      days: 14,
    });
    expect(again.find((s) => s.path === c.checkoutPath)).toBeUndefined();
    expect(existsSync(c.checkoutPath)).toBe(true);
  });
});
