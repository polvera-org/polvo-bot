// A lead chat's children over HTTP (orchestration design 11.8): the list, and the owner's stop.
import { getChild, updateAgent, withSpaceDb } from "@polvo/db";
import { OrchestrationService } from "@polvo/engine";
import type { Orchestration } from "@polvo/engine";
import { fakeScripts } from "@polvo/kernel/testing";
import { childListSchema, childSchema } from "@polvo/shared";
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

  const call = (method: "GET" | "POST" | "PATCH", url: string, body?: unknown) =>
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
    await withSpaceDb({ spaceId: ref0.id, schemaName: ref0.schemaName }, (db) => updateAgent(db, lead.id, { canLead: true }));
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
      const c = await withSpaceDb({ spaceId: ref0.id, schemaName: ref0.schemaName }, (db) => getChild(db, child.id));
      return c?.deliveredAt ? c : null;
    }, "the note delivered");
    const note = await withSpaceDb({ spaceId: ref0.id, schemaName: ref0.schemaName }, (db) => getChild(db, child.id));
    expect(note!.report).toBe("The owner stopped parser and dropped it. Its work is on its branch.");
    const after = childListSchema.parse((await call("GET", `/api/threads/${ref.threadId}/children`)).json());
    expect(after.items[0]).toMatchObject({ id: child.id, closed: true });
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
