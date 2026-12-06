// The composer's pick through the API (workspace-composer plan S4): PATCH /api/threads/:id with
// `folders`, a message that carries a `workspace` pick (applied first; refused = not stored, no
// run, I4), GET /api/threads/:id/workspace for the strip, and the hand-over divider.
import { fakeScripts } from "@polvo/kernel/testing";
import {
  isTerminalRunState,
  messageCreateResult,
  runSchema,
  threadSchema,
  threadWorkspaceSchema,
  workspaceSchema,
} from "@polvo/shared";
import type { ThreadDto, ThreadTranscript } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld, until } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("the composer's pick", () => {
  let w: World;
  let cookie: string;
  let space: string;
  const call = (method: "GET" | "POST" | "PATCH", url: string, body?: unknown) =>
    w.call(method, url, { cookie, space, ...(body !== undefined ? { body } : {}) });
  const folder = async (name: string) =>
    workspaceSchema.parse(
      (await call("POST", "/api/workspaces", { name, source: { kind: "path", path: w.gitRepo() } })).json(),
    );
  async function chat(): Promise<ThreadDto> {
    const a = await call("POST", "/api/agents", { name: `Agent ${Math.random().toString(36).slice(2, 7)}`, harness: "fake" });
    expect(a.statusCode).toBe(201);
    const ref = await w.engine.threads.open(await w.spaceRef(space), a.json<{ id: string }>().id);
    return threadSchema.parse((await call("GET", `/api/threads/${ref.threadId}`)).json());
  }
  const view = async (id: string) => {
    const r = await call("GET", `/api/threads/${id}/workspace`);
    expect(r.statusCode).toBe(200);
    return threadWorkspaceSchema.parse(r.json());
  };
  const messages = async (id: string) =>
    (await call("GET", `/api/threads/${id}/messages`)).json<ThreadTranscript>().items.filter((i) => i.kind === "message");
  async function finished(runId: string) {
    await until(async () => isTerminalRunState(runSchema.parse((await call("GET", `/api/runs/${runId}`)).json()).status), `run ${runId}`);
    await w.engine.idle();
  }

  beforeAll(async () => {
    w = await startWorld();
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
  });
  afterAll(async () => {
    await w?.close();
  });

  it("PATCH folders sets the chat's folders and targets; the strip reads them", async () => {
    const api = await folder("Api");
    const web = await folder("Web");
    const t = await chat();
    const before = await view(t.id);
    // The fake harness mounts no extra folders: one folder at most.
    expect(before).toMatchObject({ maxFolders: 1, folders: [] });

    const r = await call("PATCH", `/api/threads/${t.id}`, {
      folders: [
        { workspaceId: api.id, baseBranch: api.defaultBranch },
        { workspaceId: web.id, baseBranch: null },
      ],
    });
    expect(r.statusCode).toBe(200);
    const after = await view(t.id);
    expect(after.folders.map((f) => [f.workspaceId, f.primary, f.kind, f.baseBranch, f.defaultBaseBranch, f.status])).toEqual([
      [api.id, true, "git", api.defaultBranch, api.defaultBranch, "ready"],
      [web.id, false, "git", web.defaultBranch, web.defaultBranch, "ready"],
    ]);
    expect(after.folders[0]).toMatchObject({ branch: null, behind: null, changes: "none" });
    expect(threadSchema.parse(r.json()).segment.workspaceId).toBe(api.id);
  });

  it("a message's pick is applied before it is stored; a refused pick stores nothing (I4)", async () => {
    const api = await folder("Api2");
    const t = await chat();
    const missing = "00000000-0000-4000-8000-000000000000";
    const bad = await call("POST", `/api/threads/${t.id}/messages`, {
      text: "go",
      workspace: { folders: [{ workspaceId: missing, baseBranch: null }] },
    });
    expect(bad.statusCode).toBe(409);
    const agentBranch = await call("POST", `/api/threads/${t.id}/messages`, {
      text: "go",
      workspace: { folders: [{ workspaceId: api.id, baseBranch: "agent/x" }] },
    });
    expect(agentBranch.statusCode).toBe(400);
    const badName = await call("POST", `/api/threads/${t.id}/messages`, {
      text: "go",
      workspace: { folders: [{ workspaceId: api.id, baseBranch: "a..b" }] },
    });
    expect(badName.statusCode).toBe(400);
    const noBranch = await call("POST", `/api/threads/${t.id}/messages`, {
      text: "x",
      workspace: { folders: [{ workspaceId: api.id, baseBranch: "origin/main" }] },
    });
    expect(noBranch.statusCode).toBe(400);
    expect(noBranch.json()).toMatchObject({ error: { details: { reason: "branch_not_found" } } });
    expect(await messages(t.id)).toEqual([]);

    w.harness.script(fakeScripts.reply("ok"));
    const sent = await call("POST", `/api/threads/${t.id}/messages`, {
      text: "go",
      workspace: { harness: "fake", folders: [{ workspaceId: api.id, baseBranch: null }] },
    });
    expect(sent.statusCode).toBe(201);
    const { run } = messageCreateResult.parse(sent.json());
    await finished(run!.id);
    const v = await view(t.id);
    expect(v).toMatchObject({ harness: "fake", model: null });
    expect(v.folders[0]).toMatchObject({ workspaceId: api.id, behind: 0 });
    expect(v.folders[0]!.branch).toMatch(/^agent\//);

    // While a run is going, a pick that changes something is refused and the message is not kept.
    w.harness.script(fakeScripts.slow(1500));
    const slow = messageCreateResult.parse((await call("POST", `/api/threads/${t.id}/messages`, { text: "slow" })).json());
    const busy = await call("POST", `/api/threads/${t.id}/messages`, {
      text: "elsewhere",
      workspace: { folders: [] },
    });
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toMatchObject({ error: { details: { reason: "busy" } } });
    // The same pick is no change: the message waits its turn as usual (I6).
    const same = await call("POST", `/api/threads/${t.id}/messages`, {
      text: "same",
      workspace: { folders: [{ workspaceId: api.id, baseBranch: null }] },
    });
    expect(same.statusCode).toBe(201);
    await finished(slow.run!.id);
    await until(async () => (await messages(t.id)).length === 3, "the queued message");
    const texts = (await messages(t.id)).map((i) => (i.kind === "message" ? i.message.text : ""));
    expect(texts).toEqual(["go", "slow", "same"]);
  });

  it("a switch after a run draws a hand-over divider naming the harness and model", async () => {
    const t = await chat();
    w.harness.script(fakeScripts.reply("ok"));
    const first = messageCreateResult.parse((await call("POST", `/api/threads/${t.id}/messages`, { text: "one" })).json());
    await finished(first.run!.id);
    w.harness.script(fakeScripts.reply("NOTE: one was done."));
    const r = await call("PATCH", `/api/threads/${t.id}`, { harness: "fake", model: "fake-deep" });
    expect(r.statusCode).toBe(200);
    w.harness.script(fakeScripts.reply("ok"));
    const second = messageCreateResult.parse((await call("POST", `/api/threads/${t.id}/messages`, { text: "two" })).json());
    await finished(second.run!.id);
    const items = (await call("GET", `/api/threads/${t.id}/messages`)).json<ThreadTranscript>().items;
    const divider = items.find((i) => i.kind === "divider");
    expect(divider).toMatchObject({ kind: "divider", reason: "handover", handover: { harness: "fake", model: "fake-deep" } });
  });

  it("a move of the start folder alone names the folder, not the program it kept", async () => {
    const from = await folder("MovesFrom");
    const to = await folder("MovesTo");
    const t = await chat();
    expect(
      (await call("PATCH", `/api/threads/${t.id}`, { harness: "fake", folders: [{ workspaceId: from.id, baseBranch: null }] }))
        .statusCode,
    ).toBe(200);
    w.harness.script(fakeScripts.reply("ok"));
    const first = messageCreateResult.parse((await call("POST", `/api/threads/${t.id}/messages`, { text: "one" })).json());
    await finished(first.run!.id);
    w.harness.script(fakeScripts.reply("NOTE: moved over."));
    const r = await call("PATCH", `/api/threads/${t.id}`, { folders: [{ workspaceId: to.id, baseBranch: null }] });
    expect(r.statusCode).toBe(200);
    w.harness.script(fakeScripts.reply("ok"));
    const second = messageCreateResult.parse((await call("POST", `/api/threads/${t.id}/messages`, { text: "two" })).json());
    await finished(second.run!.id);
    const items = (await call("GET", `/api/threads/${t.id}/messages`)).json<ThreadTranscript>().items;
    const divider = items.find((i) => i.kind === "divider");
    expect(divider).toMatchObject({
      kind: "divider",
      reason: "handover",
      handover: { harness: null, model: null, workspaceName: "MovesTo" },
    });
  });
});
