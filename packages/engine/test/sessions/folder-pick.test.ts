import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import {
  getSession,
  getSessionWorkspace,
  replaceSessionFolders,
  setAgentWorkspaces,
  updateSession,
} from "@polvo/db";
import type { Workspace } from "@polvo/db";

import { effectiveBase, selectedFolders } from "../../src/sessions/folders-of.js";
import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    stdio: "pipe",
  })
    .toString()
    .trim();

/** A branch in the folder's source with one file of its own, back on main after. */
function branchWith(ws: Workspace, branch: string, file: string) {
  const src = ws.sourcePath!;
  git(src, "checkout", "-q", "-b", branch);
  writeFileSync(path.join(src, file), `${branch}\n`);
  git(src, "add", "-A");
  git(src, "commit", "-q", "-m", branch);
  git(src, "checkout", "-q", "main");
}

describe("effectiveBase", () => {
  const ws = { baseBranch: "main" };
  it("is the repository's base branch without a pick", () => {
    expect(effectiveBase(ws, null)).toBe("main");
    expect(effectiveBase({ baseBranch: null }, null)).toBeNull();
  });
  it("is the picked branch", () => {
    expect(effectiveBase(ws, "release/1.2")).toBe("release/1.2");
  });
  it("I3: refuses an agent branch and a name git could read as an option", () => {
    for (const bad of ["agent/x", "-x", "a..b", "a b", ""])
      expect(() => effectiveBase(ws, bad)).toThrow(expect.objectContaining({ code: "invalid" }));
  });
});

/** Workspace composer: the owner's folder pick for a segment, and the base each folder targets. */
describe.skipIf(!reachable)("picked folders", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    fake = createFakeHarness({ capabilities: { extraDirs: true } });
    t = await startEngine({ space: await db.space(), harnesses: [fake] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  async function say(threadId: string, text: string, script: FakeStep[]) {
    fake.script(script);
    const sent = await t.engine.threads.send(t.space, threadId, { text, origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error("not started");
    await t.done(sent.runId);
    return fake.runs.find((r) => r.runId === sent.runId)!;
  }

  it("I1: without a pick the extras are the agent's folders, cut from their base", async () => {
    const api = await t.workspace();
    const web = await t.workspace();
    const agent = await t.agent({ name: "Legacy", defaultWorkspaceId: api.id });
    await setAgentWorkspaces(t.space, agent.id, [api.id, web.id], api.id);
    const ref = await t.engine.threads.open(t.space, agent.id);
    const session = (await getSession(t.space, ref.sessionId))!;
    expect(session.foldersPickedAt).toBeNull();
    expect((await selectedFolders(t.space, session, agent)).map((f) => f.workspace.id)).toEqual([
      api.id,
      web.id,
    ]);
    const req = await say(ref.threadId, "look", fakeScripts.reply("ok"));
    expect(req.extraDirs).toHaveLength(1);
    expect(await getSessionWorkspace(t.space, ref.sessionId, web.id)).toMatchObject({
      baseBranch: null,
    });
    expect((await getSession(t.space, ref.sessionId))!.baseBranch).toBeNull();
  });

  it("a pick replaces the agent's folders, and each folder is cut from its own target", async () => {
    const api = await t.workspace();
    const web = await t.workspace();
    const docs = await t.workspace();
    branchWith(api, "dev", "DEV.md");
    branchWith(web, "release/1.2", "RELEASE.md");
    const agent = await t.agent({ name: "Picker", defaultWorkspaceId: api.id });
    await setAgentWorkspaces(t.space, agent.id, [api.id, docs.id], api.id);
    const ref = await t.engine.threads.open(t.space, agent.id);
    await updateSession(t.space, ref.sessionId, { baseBranch: "dev" });
    await replaceSessionFolders(t.space, ref.sessionId, [
      { workspaceId: web.id, baseBranch: "release/1.2" },
    ]);

    const session = (await getSession(t.space, ref.sessionId))!;
    const view = await selectedFolders(t.space, session, agent);
    expect(view.map((f) => [f.workspace.id, f.primary, f.baseBranch])).toEqual([
      [api.id, true, "dev"],
      [web.id, false, "release/1.2"],
    ]);

    const req = await say(ref.threadId, "look", fakeScripts.reply("ok"));
    expect(existsSync(path.join(req.workdir, "DEV.md"))).toBe(true);
    expect(req.extraDirs).toHaveLength(1);
    const webDir = req.extraDirs![0]!;
    expect(existsSync(path.join(webDir, "RELEASE.md"))).toBe(true);
    // The base it was cut from is on the checkout, for sync, freshness and the PR (I7).
    expect(await getSessionWorkspace(t.space, ref.sessionId, web.id)).toMatchObject({
      baseBranch: "release/1.2",
    });
    // The agent's other folder is not part of this pick.
    expect(await getSessionWorkspace(t.space, ref.sessionId, docs.id)).toBeNull();
  });

  it("an empty pick means no extra folders", async () => {
    const api = await t.workspace();
    const web = await t.workspace();
    const agent = await t.agent({ name: "Alone", defaultWorkspaceId: api.id });
    await setAgentWorkspaces(t.space, agent.id, [api.id, web.id], api.id);
    const ref = await t.engine.threads.open(t.space, agent.id);
    await replaceSessionFolders(t.space, ref.sessionId, []);
    const req = await say(ref.threadId, "look", fakeScripts.reply("ok"));
    expect(req.extraDirs ?? []).toEqual([]);
  });

  it("I7: a dropped checkout is recut from the folder's new target", async () => {
    const api = await t.workspace();
    const web = await t.workspace();
    branchWith(web, "next", "NEXT.md");
    const agent = await t.agent({ name: "Recut", defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await replaceSessionFolders(t.space, ref.sessionId, [{ workspaceId: web.id, baseBranch: null }]);
    const first = await say(ref.threadId, "one", fakeScripts.reply("ok"));
    expect(existsSync(path.join(first.extraDirs![0]!, "NEXT.md"))).toBe(false);

    // What a base change on an untouched folder does (S4): new target, checkout dropped.
    await replaceSessionFolders(t.space, ref.sessionId, [{ workspaceId: web.id, baseBranch: "next" }]);
    const by = { userId: t.ownerId };
    await t.engine.sessions.discard(t.space, ref.sessionId, { confirm: true, by, workspaceId: web.id });
    const second = await say(ref.threadId, "two", fakeScripts.reply("ok"));
    expect(existsSync(path.join(second.extraDirs![0]!, "NEXT.md"))).toBe(true);
    expect(await getSessionWorkspace(t.space, ref.sessionId, web.id)).toMatchObject({
      baseBranch: "next",
    });
  });

  it("I3: a stored agent/* target never reaches git", async () => {
    const api = await t.workspace();
    const agent = await t.agent({ name: "Guard", defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await updateSession(t.space, ref.sessionId, { baseBranch: "agent/other" });
    const session = (await getSession(t.space, ref.sessionId))!;
    await expect(selectedFolders(t.space, session, agent)).rejects.toMatchObject({
      code: "invalid",
    });
  });
});
