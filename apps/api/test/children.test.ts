// A lead chat's children over HTTP (orchestration design 11.8): the list, the owner's stop, and
// deleting a lead chat that has open children.
import { createChild, getChild, updateAgent } from "@polvo/db";
import { OrchestrationService } from "@polvo/engine";
import type { Orchestration } from "@polvo/engine";
import { fakeScripts } from "@polvo/kernel/testing";
import { childListSchema, childSchema, threadSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { removeDir, startStack, tempDir, throwawayDb } from "./e2e/support/stack.js";
import type { Stack } from "./e2e/support/stack.js";
import { withOrchestration } from "./support/orchestration.js";
import { SKIP_MESSAGE, dbReachable, startWorld, until } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("children routes", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let orch: Orchestration;

  const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown) =>
    w.call(method, url, { cookie, space, ...(body !== undefined ? { body } : {}) });

  beforeAll(async () => {
    w = await startWorld();
    orch = withOrchestration(w);
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
  });
  afterAll(async () => {
    await w?.close();
  });

  it("lists a lead chat's children and lets the owner stop and drop one", async () => {
    const ws = await call("POST", "/api/workspaces", { name: "Repo", source: { kind: "path", path: w.gitRepo() } });
    expect(ws.statusCode).toBe(201);
    const a = await call("POST", "/api/agents", {
      name: "Lead",
      harness: "fake",
      model: "fake-1",
      defaultWorkspaceId: ws.json<{ id: string }>().id,
    });
    expect(a.statusCode).toBe(201);
    const lead = a.json<{ id: string; name: string }>();
    const ref0 = await w.spaceRef(space);
    // `can_lead` is the owner's switch (`lead-prompt` adds it to the agent routes): set it here.
    await updateAgent(ref0, lead.id, { canLead: true });
    const ref = await w.engine.threads.open(ref0, lead.id);

    // The lead spawns a copy of itself; the child works until it is stopped.
    w.harness.script([
      { callTool: { name: "spawn", input: { agent: lead.name, task: "Work on the parser", title: "parser" } } },
      ...fakeScripts.reply("started a child"),
    ]);
    w.harness.script(fakeScripts.hang());
    const sent = await call("POST", `/api/threads/${ref.threadId}/messages`, { text: "Split the work" });
    expect(sent.statusCode).toBe(201);

    // Running in the list is not enough: the child's run is marked running before its harness
    // takes a script. Stopped before that, the hang script stays queued and the lead's next run
    // (the host note below) takes it and hangs until the test times out. Wait for the second run
    // (the child's) to reach the harness, so the hang is the child's.
    const listed = await until(async () => {
      const r = childListSchema.parse((await call("GET", `/api/threads/${ref.threadId}/children`)).json());
      return w.harness.runs.length >= 2 && r.items.find((c) => c.state === "running") ? r : null;
    }, "the child running");
    expect(listed.items).toHaveLength(1);
    const child = listed.items[0]!;
    expect(child).toMatchObject({
      leadThreadId: ref.threadId,
      agentId: lead.id,
      agentName: "Lead",
      title: "parser",
      kind: "stacked",
      closed: false,
      workspaceName: "Repo",
      checks: "not_run",
    });
    expect(child.branch).toMatch(/^agent\//);

    const stopped = await call("POST", `/api/children/${child.id}/stop`, { discard: true });
    expect(stopped.statusCode).toBe(200);
    expect(childSchema.parse(stopped.json())).toMatchObject({ id: child.id, state: "stopped", closed: true });

    const again = await call("POST", `/api/children/${child.id}/stop`, {});
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: { details: { reason: "closed" } } });

    // The lead is told the owner did it, in a host message once its chat is idle.
    await until(async () => {
      await w.engine.idle();
      await orch.idle();
      const c = await getChild(ref0, child.id);
      return c?.deliveredAt ? c : null;
    }, "the note delivered");
    const note = await getChild(ref0, child.id);
    expect(note!.report).toBe("The owner stopped parser and dropped it. Its work is on its branch.");
    const after = childListSchema.parse((await call("GET", `/api/threads/${ref.threadId}/children`)).json());
    expect(after.items[0]).toMatchObject({ id: child.id, closed: true });
  });

  it("a lead with an open child cannot be deleted; once its agent is deleted it can, and the child goes", async () => {
    const a = await call("POST", "/api/agents", { name: "Gone lead", harness: "fake", model: "fake-1" });
    expect(a.statusCode).toBe(201);
    const agentId = a.json<{ id: string }>().id;
    const lead = threadSchema.parse((await call("POST", `/api/agents/${agentId}/threads`, { title: "Lead" })).json());
    const ref = await w.spaceRef(space);
    const child = await w.engine.threads.create(ref, agentId, { origin: "child", parentThreadId: lead.id });
    const row = await createChild(ref, {
      parentThreadId: lead.id,
      childThreadId: child.threadId,
      kind: "scratch",
      title: "Research",
      task: "Read the docs.",
      baseSha: null,
      grants: { tools: [], credentials: [] },
      spawnedByRunId: null,
    });
    // What the menu offers matches what the route does.
    expect(threadSchema.parse((await call("GET", `/api/threads/${lead.id}`)).json()).canDelete).toBe(false);
    const refused = await call("DELETE", `/api/threads/${lead.id}`);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: { details: { reason: "lead_chat" } } });

    expect((await call("DELETE", `/api/agents/${agentId}`)).statusCode).toBe(204);
    expect(threadSchema.parse((await call("GET", `/api/threads/${lead.id}`)).json())).toMatchObject({ agentDeleted: true, canDelete: true });
    const dropped = await call("DELETE", `/api/threads/${lead.id}`);
    expect(dropped.statusCode).toBe(204);
    expect((await call("GET", `/api/threads/${lead.id}`)).statusCode).toBe(404);
    expect((await call("GET", `/api/threads/${child.threadId}`)).statusCode).toBe(404);
    expect(await getChild(ref, row.id)).toBeNull();
  });

  it("answers 404 for an unknown chat or child", async () => {
    const id = "00000000-0000-4000-8000-000000000000";
    expect((await call("GET", `/api/threads/${id}/children`)).statusCode).toBe(404);
    expect((await call("POST", `/api/children/${id}/stop`, {})).statusCode).toBe(404);
  });
});

describe.skipIf(!reachable)("children in the composed process", () => {
  let db: Awaited<ReturnType<typeof throwawayDb>>;
  let dataDir: string;
  let stack: Stack | null = null;

  beforeAll(async () => {
    db = await throwawayDb();
    dataDir = tempDir();
    // `compose` checks git (2.38 or newer) and registers orchestration next to delegation.
    stack = await startStack({ dbUrl: db.url, dataDir });
  });
  afterAll(async () => {
    await stack?.stop();
    await db?.drop();
    if (dataDir) removeDir(dataDir);
  });

  it("provides the orchestration service and its extension", () => {
    const orch = stack!.composed.kernel.services.maybe(OrchestrationService);
    expect(orch).toBeDefined();
    expect(orch!.extension.name).toBe("orchestration");
    // Registered once: a second extension of the same name is refused.
    expect(() => stack!.composed.engine.extend({ name: "orchestration" })).toThrow(/already registered/);
  });
});
