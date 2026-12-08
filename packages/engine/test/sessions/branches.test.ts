// The composer's branch list (workspace-composer plan S3, I8): a folder's branches from its
// mirror, fetched on request, never agent/*; not_git for a plain folder, not_ready while cloning.
import { execFileSync } from "node:child_process";
import { renameSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness } from "@polvo/kernel/testing";
import { setWorkspaceArchived, setWorkspaceStatus, updateWorkspace } from "@polvo/db";

import { startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
    cwd,
    stdio: "pipe",
  })
    .toString()
    .trim();

describe.skipIf(!reachable)("workspaceBranches", () => {
  let db: TestDb;
  let t: TestEngine;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startEngine({ space: await db.space(), harnesses: [createFakeHarness()] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("lists the mirror's branches, and a refresh fetches the new ones first", async () => {
    const ws = await t.workspace();
    const first = await t.engine.sessions.workspaceBranches(t.space, ws.id);
    expect(first).toMatchObject({ defaultBranch: "main", fetchedAt: null });
    expect(first.items.map((b) => b.name)).toEqual(["main"]);

    git(ws.sourcePath!, "branch", "release/1.2");
    git(ws.sourcePath!, "branch", "agent/not-ours");
    // Without a refresh the mirror is read as it is.
    expect(
      (await t.engine.sessions.workspaceBranches(t.space, ws.id)).items.map((b) => b.name),
    ).toEqual(["main"]);
    const fresh = await t.engine.sessions.workspaceBranches(t.space, ws.id, { refresh: true });
    expect(fresh.items.map((b) => b.name).sort()).toEqual(["main", "release/1.2"]);
    expect(fresh.fetchedAt).not.toBeNull();
    expect(JSON.stringify(fresh)).not.toContain(ws.sourcePath!);

    const some = await t.engine.sessions.workspaceBranches(t.space, ws.id, { q: "rel", limit: 5 });
    expect(some.items.map((b) => b.name)).toEqual(["release/1.2"]);
  });

  it("refuses a plain folder, one not ready, and an archived one", async () => {
    const plain = await t.workspace();
    await updateWorkspace(t.space, plain.id, { baseBranch: null });
    await expect(t.engine.sessions.workspaceBranches(t.space, plain.id)).rejects.toMatchObject({
      code: "workspace_unavailable",
      detail: { reason: "not_git" },
    });

    const cloning = await t.workspace();
    await setWorkspaceStatus(t.space, cloning.id, "cloning");
    await expect(t.engine.sessions.workspaceBranches(t.space, cloning.id)).rejects.toMatchObject({
      code: "workspace_unavailable",
      detail: { reason: "not_ready" },
    });

    const gone = await t.workspace();
    await setWorkspaceArchived(t.space, gone.id, true);
    await expect(t.engine.sessions.workspaceBranches(t.space, gone.id)).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("checks a base branch against the remote before it is saved (#227)", async () => {
    const ws = await t.workspace();
    const check = (branch: string) => t.engine.sessions.checkBaseBranch(t.space, ws.id, branch);
    expect(await check("main")).toEqual({ state: "found" });
    // Not on the remote: the fetch went through, so the answer is sure.
    expect(await check("dev")).toEqual({ state: "missing" });
    // Made since: found by the fetch the check always does, never by a cached list.
    git(ws.sourcePath!, "branch", "dev");
    expect(await check("dev")).toEqual({ state: "found" });
    // Only a branch of that exact name counts, not one it starts.
    expect(await check("de")).toEqual({ state: "missing" });

    // The remote cannot be read: a branch polvo's copy has is still found; any other is unchecked,
    // with the reason.
    const away = `${ws.sourcePath!}-away`;
    renameSync(ws.sourcePath!, away);
    try {
      expect(await check("dev")).toEqual({ state: "found" });
      expect(await check("next")).toEqual({
        state: "unchecked",
        cause: "the repository was not found",
      });
    } finally {
      renameSync(away, ws.sourcePath!);
    }

    const plain = await t.workspace();
    await updateWorkspace(t.space, plain.id, { baseBranch: null });
    await expect(t.engine.sessions.checkBaseBranch(t.space, plain.id, "main")).rejects.toMatchObject(
      { code: "workspace_unavailable", detail: { reason: "not_git" } },
    );
  });
});
