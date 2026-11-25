// Handled failures (health design 3 and 4): a best-effort step that fails is logged as `{ err }`
// through the `log` option, a GitHub call that threw still answers `failed` but says why, and an
// error that is rethrown typed keeps the original as its `cause`.
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { createMemoryLogger } from "@polvo/kernel/testing";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { OWNER, makeFixture, newCheckout, type Fixture } from "./helpers.js";
import { createWorkspaces, isWorkspaceError } from "../src/index.js";

const API = "http://127.0.0.1:4555";
const ref = { remoteUrl: "git@github.com:acme/app.git", number: 12, token: "ghp_secret" };
const down = () => Promise.reject(new Error("ECONNRESET"));

describe("the log option", () => {
  const log = createMemoryLogger();
  let f: Fixture;
  beforeAll(() => {
    f = makeFixture({ ws: { log } });
  });
  afterAll(() => f.cleanup());

  test("a commit whose checkout cannot follow logs why, and still reports checkoutSynced", async () => {
    const c = await newCheckout(f);
    rmSync(path.join(c.checkoutPath, ".git"), { recursive: true });
    writeFileSync(path.join(c.checkoutPath, ".git"), `gitdir: ${c.mirrorPath}\n`);
    writeFileSync(path.join(c.checkoutPath, "w.txt"), "w\n");
    const r = await f.ws.commit(c, { message: "w", author: OWNER });
    expect(r.checkoutSynced).toBe(false);
    const line = log.entries.find((e) => e.msg === "checkout not moved to the new commit");
    expect(line).toMatchObject({ level: "warn", data: { path: c.checkoutPath } });
    expect(isWorkspaceError(line!.data.err, "confinement")).toBe(true);
  });
});

describe("GitHub calls that throw", () => {
  test("getPr and updatePr answer failed and log the error with the repository", async () => {
    const log = createMemoryLogger();
    const ws = createWorkspaces({ fetch: down, githubApiBase: API, log });
    expect(await ws.getPr(ref)).toMatchObject({ ok: false, reason: "failed" });
    expect(await ws.updatePr({ ...ref, title: "t" })).toMatchObject({ ok: false, reason: "failed" });
    expect(log.entries.map((e) => [e.level, e.msg, e.data.repo, e.data.pr, e.data.call])).toEqual([
      ["warn", "github pull request call failed", "acme/app", 12, "read"],
      ["warn", "github pull request call failed", "acme/app", 12, "update"],
    ]);
    expect((log.entries[0]!.data.err as Error).message).toBe("ECONNRESET");
    expect(log.text()).not.toContain("ghp_secret");
  });

  test("a call the caller aborted is not logged", async () => {
    const log = createMemoryLogger();
    const ws = createWorkspaces({ fetch: down, githubApiBase: API, log });
    const stop = new AbortController();
    stop.abort();
    expect(await ws.getPr(ref, { signal: stop.signal })).toMatchObject({ reason: "failed" });
    expect(log.entries).toEqual([]);
  });

  test("openPr falls back to the compare URL and logs why", async () => {
    const log = createMemoryLogger();
    const ws = createWorkspaces({ fetch: down, githubApiBase: API, log });
    const pr = await ws.openPr({
      remoteUrl: "git@github.com:acme/app.git",
      base: "main",
      branch: "agent/fix-1-abc",
      title: "Fix",
      body: "b",
      token: "ghp_secret",
    });
    expect(pr).toMatchObject({ url: null, number: null });
    expect(pr.compareUrl).toContain("acme/app");
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0]).toMatchObject({ level: "warn", data: { repo: "acme/app" } });
  });
});

describe("typed errors keep their cause", () => {
  test("a folder that is not there is notfound, caused by the file system's error", async () => {
    const ws = createWorkspaces();
    const err = await ws
      .linkMemory({ path: "/nonexistent/polvo-test", agentSlug: "a", memoryDir: "/m", runAs: null })
      .catch((e: unknown) => e);
    expect(isWorkspaceError(err, "notfound")).toBe(true);
    expect((err as Error).cause).toMatchObject({ code: "ENOENT" });
  });
});
