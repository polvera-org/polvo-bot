// Contract G3(a), design §6.2: a plugin's own workspace. One per (plugin, key), network off,
// cloned with the slot's credential, and no private clone URL except the host's fake GitHub.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ManagedWorkspaces } from "@polvo/kernel";
import { createFakeHarness } from "@polvo/kernel/testing";
import { getWorkspace } from "@polvo/db";

import { checkManagedCloneUrl } from "../../src/workspaces-service.js";
import { startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe("checkManagedCloneUrl", () => {
  it("allows public https and ssh, refuses private hosts and local paths", () => {
    expect(() => checkManagedCloneUrl("https://github.com/acme/app.git", null)).not.toThrow();
    expect(() => checkManagedCloneUrl("git@github.com:acme/app.git", null)).not.toThrow();
    for (const url of [
      "https://127.0.0.1/acme/app.git",
      "https://localhost/acme/app.git",
      "https://10.1.2.3/x.git",
      "https://192.168.1.2/x.git",
      "/srv/repos/app.git",
      "file:///srv/repos/app.git",
      "http://github.com/acme/app.git",
      "https://user:token@github.com/acme/app.git",
    ])
      expect(() => checkManagedCloneUrl(url, null), url).toThrow();
  });

  it("allows a loopback URL only under the configured git base", () => {
    const base = "http://127.0.0.1:4555/git";
    expect(() => checkManagedCloneUrl(`${base}/acme/app.git`, base)).not.toThrow();
    expect(() => checkManagedCloneUrl("http://127.0.0.1:4555/gitx/a.git", base)).toThrow();
    expect(() => checkManagedCloneUrl("https://127.0.0.1:9999/acme/app.git", base)).toThrow();
  });
});

describe.skipIf(!reachable)("ManagedWorkspaces service", () => {
  let db: TestDb;
  let t: TestEngine;
  let base: string;

  beforeAll(async () => {
    db = await openTestDb();
    const fake = createFakeHarness();
    // Fake GitHub: local bare repositories under one folder, named as the git base.
    base = realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-fake-gh-")));
    const src = path.join(base, "src");
    mkdirSync(src, { recursive: true });
    const g = (cwd: string, ...a: string[]) =>
      spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" });
    g(src, "init", "-q", "-b", "main");
    writeFileSync(path.join(src, "README.md"), "x\n");
    g(src, "add", "-A");
    g(src, "commit", "-q", "-m", "init");
    g(base, "clone", "-q", "--bare", src, path.join(base, "acme", "app.git"));
    t = await startEngine({
      space: await db.space(),
      harnesses: [fake],
      config: { githubGitBase: base },
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
    rmSync(base, { recursive: true, force: true });
  });

  it("creates once per key, network off, and archives on remove", async () => {
    const svc = t.kernel.services.get(ManagedWorkspaces);
    const q = {
      pluginId: "github",
      key: "acme/app",
      name: "acme/app",
      cloneUrl: path.join(base, "acme", "app.git"),
      credentialSlot: "token",
    };
    const a = await svc.ensure(t.space, q);
    const b = await svc.ensure(t.space, q);
    expect(b.workspaceId).toBe(a.workspaceId);
    const row = await t.db((d) => getWorkspace(d, a.workspaceId));
    expect(row?.statusDetail ?? null).toBeNull();
    expect(row).toMatchObject({
      network: "off",
      status: "ready",
      managedByPlugin: "github",
      managedKey: "acme/app",
      baseBranch: "main",
    });
    await expect(
      svc.ensure(t.space, { ...q, key: "x/y", name: "x/y", cloneUrl: "https://127.0.0.1/x.git" }),
    ).rejects.toMatchObject({ code: "invalid" });
    await svc.remove(t.space, { pluginId: "github", key: "acme/app" });
    expect((await t.db((d) => getWorkspace(d, a.workspaceId)))?.archivedAt).not.toBeNull();
    const again = await svc.ensure(t.space, q);
    expect(again.workspaceId).toBe(a.workspaceId);
    expect((await t.db((d) => getWorkspace(d, a.workspaceId)))?.status).toBe("ready");
  });
});
