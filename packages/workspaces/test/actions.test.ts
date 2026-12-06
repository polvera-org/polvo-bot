import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createWorkspaces, isWorkspaceError } from "../src/index.js";
import { OWNER, makeFixture, newCheckout, sh, type Fixture } from "./helpers.js";

let f: Fixture;
beforeAll(() => {
  f = makeFixture({ ws: { maxFileBytes: 64 * 1024, maxPatchBytes: 8 * 1024 } });
});
afterAll(() => f.cleanup());

const write = (root: string, rel: string, body: string | Buffer) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), body);
};

describe("diff and status", () => {
  test("a fresh checkout is clean", async () => {
    const c = await newCheckout(f);
    const s = await f.ws.status(c);
    expect(s).toMatchObject({ clean: true, appCommits: 0, tipSha: c.baseSha, skipped: [] });
    expect(await f.ws.isClean(c)).toBe(true);
    expect(await f.ws.hasUnsavedWork(c)).toBe(false);
  });

  test("lists changes, hides sensitive files, skips large ones, ignores .polvo", async () => {
    const c = await newCheckout(f);
    write(c.checkoutPath, "README.md", "hello\nworld\n");
    write(c.checkoutPath, "src/new.ts", "export const b = 2;\n");
    write(c.checkoutPath, ".env", "API_KEY=supersecret\n");
    write(c.checkoutPath, "keys/deploy.pem", "-----BEGIN-----\n");
    write(c.checkoutPath, "big.bin", Buffer.alloc(70 * 1024, 1));
    write(c.checkoutPath, "pic.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
    write(c.checkoutPath, ".polvo/scratch/notes.md", "agent scratch\n");
    write(c.checkoutPath, "node_modules/x/index.js", "ignored\n");
    rmSync(path.join(c.checkoutPath, "src", "app.ts"));

    const d = await f.ws.diff(c);
    const byPath = Object.fromEntries(d.stat.files.map((x) => [x.path, x]));
    expect(Object.keys(byPath).sort()).toEqual([
      ".env",
      "README.md",
      "keys/deploy.pem",
      "pic.png",
      "src/app.ts",
      "src/new.ts",
    ]);
    expect(byPath["README.md"]).toMatchObject({ status: "M", ins: 1, del: 0, hidden: false });
    expect(byPath["src/app.ts"]).toMatchObject({ status: "D" });
    expect(byPath[".env"]).toMatchObject({ hidden: true, ins: 0, del: 0 });
    expect(byPath["pic.png"]).toMatchObject({ binary: true });
    expect(d.skipped).toEqual([{ path: "big.bin", reason: "too_large" }]);
    const patch = Object.fromEntries(d.patches.map((p) => [p.path, p]));
    expect(patch["README.md"]!.patch).toContain("+world");
    expect(patch["src/new.ts"]!.patch).toContain("+export const b = 2;");
    expect(patch[".env"]).toMatchObject({ patch: null, hidden: true });
    expect(JSON.stringify(d)).not.toContain("supersecret");

    const s = await f.ws.status(c);
    expect(s.clean).toBe(false);
    expect(await f.ws.hasUnsavedWork(c)).toBe(true);
    const one = await f.ws.diffFile(c, "README.md");
    expect(one.patch).toContain("+world");
    await expect(f.ws.diffFile(c, ".env")).rejects.toMatchObject({ code: "sensitive" });
    await expect(f.ws.diffFile(c, "../owner/README.md")).rejects.toMatchObject({
      code: "confinement",
    });
  });

  test("an oversized patch is listed without content", async () => {
    const c = await newCheckout(f);
    write(c.checkoutPath, "long.txt", "line\n".repeat(4000));
    const d = await f.ws.diff(c);
    expect(d.patches.find((p) => p.path === "long.txt")).toMatchObject({
      patch: null,
      truncated: true,
    });
    expect(d.truncated).toBe(true);
  });

  test("diff works on a checkout whose tracked file is gitignored", async () => {
    const c = await newCheckout(f);
    write(c.checkoutPath, ".gitignore", "node_modules/\nREADME.md\n");
    write(c.checkoutPath, "README.md", "changed\n");
    const d = await f.ws.diff(c);
    expect(d.stat.files.map((x) => x.path).sort()).toEqual([".gitignore", "README.md"]);
  });
});

describe("commit, fold, carry, discard", () => {
  test("commits as the owner, skips sensitive files, leaves the checkout clean", async () => {
    const c = await newCheckout(f);
    write(c.checkoutPath, "src/feature.ts", "export const f = 1;\n");
    write(c.checkoutPath, ".env.local", "TOKEN=abc\n");
    const r = await f.ws.commit(c, { message: "Add feature", author: OWNER });
    expect(r.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(r.skipped).toEqual([".env.local"]);
    expect(r.checkoutSynced).toBe(true);
    expect(r.stat.files.map((x) => x.path)).toEqual(["src/feature.ts"]);
    expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(r.sha);
    expect(sh(c.mirrorPath, "log", "-1", "--format=%an <%ae>|%s", c.branch)).toBe(
      "Owner <owner@example.com>|Add feature",
    );
    expect(sh(c.mirrorPath, "ls-tree", "-r", "--name-only", c.branch)).not.toContain(".env.local");
    // the agent's own view: on the branch at the new tip, only the sensitive file left over
    expect(sh(c.checkoutPath, "rev-parse", "HEAD")).toBe(r.sha);
    expect(sh(c.checkoutPath, "status", "--porcelain")).toBe("?? .env.local");
    const s = await f.ws.status(c);
    expect(s).toMatchObject({ appCommits: 1, tipSha: r.sha });
    expect(s.stat.files.map((x) => x.path)).toEqual([".env.local"]);
  });

  test("nothing to commit returns sha null", async () => {
    const c = await newCheckout(f);
    const r = await f.ws.commit(c, { message: "x", author: OWNER });
    expect(r.sha).toBeNull();
  });

  test("a second commit builds on the first", async () => {
    const c = await newCheckout(f);
    write(c.checkoutPath, "a.txt", "1\n");
    const one = await f.ws.commit(c, { message: "one", author: OWNER });
    write(c.checkoutPath, "a.txt", "2\n");
    const two = await f.ws.commit(c, { message: "", author: OWNER });
    expect(sh(c.mirrorPath, "rev-parse", `${two.sha}^`)).toBe(one.sha);
    expect(sh(c.mirrorPath, "log", "-1", "--format=%s", two.sha!)).toMatch(/^agent: task/);
    expect(sh(c.checkoutPath, "status", "--porcelain")).toBe("");
  });

  test("agent commits are folded back into uncommitted changes", async () => {
    const c = await newCheckout(f);
    write(c.checkoutPath, "agent.txt", "by agent\n");
    sh(c.checkoutPath, "add", "-A");
    sh(c.checkoutPath, "commit", "-q", "-m", "agent did this");
    sh(c.checkoutPath, "checkout", "-q", "-b", "elsewhere");
    expect(await f.ws.foldAgentCommits(c)).toEqual({ folded: true, commits: 1 });
    expect(sh(c.checkoutPath, "symbolic-ref", "--short", "HEAD")).toBe(c.branch);
    expect(sh(c.checkoutPath, "rev-parse", "HEAD")).toBe(c.baseSha);
    expect(sh(c.checkoutPath, "status", "--porcelain")).toBe("A  agent.txt");
    expect(existsSync(path.join(c.checkoutPath, "agent.txt"))).toBe(true);
    expect(await f.ws.foldAgentCommits(c)).toEqual({ folded: false, commits: 0 });
  });

  test("carry reports clean or not, and folds", async () => {
    const c = await newCheckout(f);
    expect(await f.ws.carryCheckout(c)).toMatchObject({ clean: true, folded: false });
    write(c.checkoutPath, "x.txt", "x\n");
    sh(c.checkoutPath, "add", "-A");
    sh(c.checkoutPath, "commit", "-q", "-m", "agent");
    const r = await f.ws.carryCheckout(c);
    expect(r).toMatchObject({ clean: false, folded: true });
    expect(r.checkout).toEqual(c);
  });

  test("discard asks for confirmation when there is work, then removes checkout and branch", async () => {
    const c = await newCheckout(f);
    write(c.checkoutPath, "w.txt", "work\n");
    expect(await f.ws.discard(c)).toEqual({ needsConfirm: true });
    expect(existsSync(c.checkoutPath)).toBe(true);
    expect(await f.ws.discard(c, { force: true })).toEqual({ needsConfirm: false });
    expect(existsSync(c.checkoutPath)).toBe(false);
    expect(sh(c.mirrorPath, "branch", "--list", c.branch)).toBe("");
  });

  test("a clean checkout is discarded without confirmation", async () => {
    const c = await newCheckout(f);
    expect(await f.ws.discard(c)).toEqual({ needsConfirm: false });
    expect(existsSync(c.checkoutPath)).toBe(false);
  });
});

describe("concurrency", () => {
  test("session actions refuse while a run holds the checkout; reads still work", async () => {
    const c = await newCheckout(f);
    const release = await f.ws.acquireRun(c.checkoutPath);
    expect(f.ws.isRunning(c.checkoutPath)).toBe(true);
    await expect(f.ws.commit(c, { message: "x", author: OWNER })).rejects.toMatchObject({
      code: "busy",
    });
    await expect(f.ws.discard(c, { force: true })).rejects.toMatchObject({ code: "busy" });
    await expect(f.ws.carryCheckout(c)).rejects.toMatchObject({ code: "busy" });
    expect((await f.ws.status(c)).clean).toBe(true);
    release();
    expect(f.ws.isRunning(c.checkoutPath)).toBe(false);
    write(c.checkoutPath, "y.txt", "y\n");
    expect((await f.ws.commit(c, { message: "y", author: OWNER })).sha).not.toBeNull();
  });

  test("concurrent commits on one checkout are serialized, never interleaved", async () => {
    const c = await newCheckout(f);
    write(c.checkoutPath, "p.txt", "p\n");
    const [a, b] = await Promise.all([
      f.ws.commit(c, { message: "a", author: OWNER }),
      f.ws.commit(c, { message: "b", author: OWNER }),
    ]);
    expect([a.sha, b.sha].filter(Boolean)).toHaveLength(1);
  });

  test("many sessions on one workspace commit in parallel", async () => {
    const cs = await Promise.all([1, 2, 3].map(() => newCheckout(f)));
    cs.forEach((c, i) => write(c.checkoutPath, `par${i}.txt`, `${i}\n`));
    const rs = await Promise.all(cs.map((c) => f.ws.commit(c, { message: "par", author: OWNER })));
    rs.forEach((r, i) => expect(sh(cs[i]!.mirrorPath, "rev-parse", cs[i]!.branch)).toBe(r.sha));
  });
});

describe("push", () => {
  test("pushes the agent branch to the remote, without force", async () => {
    const c = await newCheckout(f);
    write(c.checkoutPath, "pushed.txt", "p\n");
    const { sha } = await f.ws.commit(c, { message: "push me", author: OWNER });
    const r = await f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main" });
    expect(r.sha).toBe(sha);
    expect(sh(f.remote, "rev-parse", c.branch)).toBe(sha);
    expect(sh(f.remote, "rev-parse", "main")).toBe(c.baseSha);
  });

  test("during a run: busy, unless the holding run's lease is passed", async () => {
    const c = await newCheckout(f);
    write(c.checkoutPath, "leased.txt", "l\n");
    const { sha } = await f.ws.commit(c, { message: "leased", author: OWNER });
    const lease = await f.ws.acquireRun(c.checkoutPath);
    try {
      await expect(f.ws.push(c, { remoteUrl: f.remote })).rejects.toMatchObject({ code: "busy" });
      await expect(
        f.ws.push(c, { remoteUrl: f.remote }, { lease: () => {} }),
      ).rejects.toMatchObject({ code: "busy" });
      expect((await f.ws.push(c, { remoteUrl: f.remote }, { lease })).sha).toBe(sha);
      expect(sh(f.remote, "rev-parse", c.branch)).toBe(sha);
    } finally {
      lease();
    }
  });

  test("refuses: nothing to push, CI changes, non-agent branches, credentials in URL", async () => {
    const c = await newCheckout(f);
    await expect(f.ws.push(c, { remoteUrl: f.remote })).rejects.toMatchObject({ code: "empty" });
    write(c.checkoutPath, ".github/workflows/ci.yml", "on: push\n");
    await f.ws.commit(c, { message: "ci", author: OWNER });
    await expect(f.ws.push(c, { remoteUrl: f.remote })).rejects.toMatchObject({ code: "ci" });
    await expect(
      f.ws.push({ ...c, branch: "main" }, { remoteUrl: f.remote }),
    ).rejects.toMatchObject({
      code: "confinement",
    });
    await expect(
      f.ws.push(c, { remoteUrl: "https://u:tok@github.com/a/b.git" }),
    ).rejects.toMatchObject({ code: "config" });
    expect(sh(f.remote, "branch", "--list", c.branch)).toBe("");
  });

  test("a diverged remote branch is rejected, not overwritten", async () => {
    const c = await newCheckout(f);
    write(c.checkoutPath, "d.txt", "1\n");
    await f.ws.commit(c, { message: "1", author: OWNER });
    await f.ws.push(c, { remoteUrl: f.remote });
    // someone else moves the remote branch
    const other = path.join(f.tmp, "other");
    sh(f.tmp, "clone", "-q", "-b", c.branch, f.remote, other);
    writeFileSync(path.join(other, "o.txt"), "o\n");
    sh(other, "add", "-A");
    sh(other, "commit", "-q", "-m", "other");
    sh(other, "push", "-q", "origin", c.branch);
    const theirs = sh(f.remote, "rev-parse", c.branch);
    write(c.checkoutPath, "d.txt", "2\n");
    await f.ws.commit(c, { message: "2", author: OWNER });
    const err = await f.ws.push(c, { remoteUrl: f.remote }).catch((e: unknown) => e);
    expect(isWorkspaceError(err, "diverged")).toBe(true);
    expect(sh(f.remote, "rev-parse", c.branch)).toBe(theirs);
  });

  test("remote URLs are validated without local remotes allowed", async () => {
    const strict = createWorkspaces({ dataDir: f.data });
    const c = await newCheckout(f);
    for (const url of [
      f.remote,
      "file:///tmp/x",
      "ext::sh -c touch% /tmp/pwned",
      "--upload-pack=x",
      "http://github.com/a/b",
    ]) {
      await expect(strict.push(c, { remoteUrl: url })).rejects.toMatchObject({ code: "config" });
    }
  });
});

describe("open PR (fake GitHub)", () => {
  let server: Server;
  let base: string;
  const seen: { method: string; url: string; auth: string | undefined; body: string }[] = [];
  let mode: "created" | "exists" | "error" = "created";

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res) => {
      let body = "";
      req.on("data", (b: Buffer) => (body += b.toString()));
      req.on("end", () => {
        seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, body });
        res.setHeader("content-type", "application/json");
        if (req.method === "POST" && mode === "created") {
          res.statusCode = 201;
          res.end(JSON.stringify({ html_url: "https://github.com/acme/app/pull/7", number: 7 }));
        } else if (req.method === "POST" && mode === "exists") {
          res.statusCode = 422;
          res.end(JSON.stringify({ message: "A pull request already exists" }));
        } else if (req.method === "GET") {
          res.statusCode = 200;
          res.end(JSON.stringify([{ html_url: "https://github.com/acme/app/pull/3", number: 3 }]));
        } else {
          res.statusCode = 500;
          res.end("{}");
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const input = {
    remoteUrl: "git@github.com:acme/app.git",
    base: "main",
    branch: "agent/fix-typo-abc123",
    title: "Fix typo",
    body: "Body",
    token: "ghp_test",
  };

  test("creates a PR", async () => {
    const ws = createWorkspaces({ githubApiBase: base });
    mode = "created";
    const r = await ws.openPr(input);
    expect(r).toEqual({
      url: "https://github.com/acme/app/pull/7",
      number: 7,
      compareUrl: "https://github.com/acme/app/compare/main...agent/fix-typo-abc123?expand=1",
    });
    const req = seen.at(-1)!;
    expect(req).toMatchObject({
      method: "POST",
      url: "/repos/acme/app/pulls",
      auth: "Bearer ghp_test",
    });
    expect(JSON.parse(req.body)).toMatchObject({
      head: "agent/fix-typo-abc123",
      base: "main",
      title: "Fix typo",
    });
  });

  test("returns the existing PR on 422", async () => {
    const ws = createWorkspaces({ githubApiBase: base });
    mode = "exists";
    expect(await ws.openPr(input)).toMatchObject({
      url: "https://github.com/acme/app/pull/3",
      number: 3,
    });
    expect(seen.at(-1)!.url).toBe(
      "/repos/acme/app/pulls?state=open&head=acme%3Aagent%2Ffix-typo-abc123",
    );
  });

  test("falls back to the compare URL on errors and without a token", async () => {
    const ws = createWorkspaces({ githubApiBase: base });
    mode = "error";
    const r = await ws.openPr(input);
    expect(r.url).toBeNull();
    expect(r.compareUrl).toContain("/compare/main...agent/fix-typo-abc123");
    const count = seen.length;
    expect((await ws.openPr({ ...input, token: null })).url).toBeNull();
    expect(seen.length).toBe(count);
    expect(await ws.openPr({ ...input, remoteUrl: "https://gitlab.com/a/b.git" })).toEqual({
      url: null,
      compareUrl: null,
      number: null,
    });
  });

  test("refuses a non-agent branch", async () => {
    const ws = createWorkspaces({ githubApiBase: base });
    await expect(ws.openPr({ ...input, branch: "main" })).rejects.toMatchObject({
      code: "refused",
    });
  });
});
