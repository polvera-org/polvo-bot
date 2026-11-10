// Contract: a page the main agent hands to its page maker. Setup makes the main agent and Pixel as
// its team (the first-run path), the main agent delegates a page, and Pixel's delegated run must
// still have `page_deploy` (the main agent has no page tools: DEL-4's intersection used to drop
// them) and its preview card must reach the main agent's thread, where the owner is looking.
// Fake harness, throwaway Postgres, the composed server.
import { fakeScripts } from "@polvo/kernel/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  Client,
  SKIP_MESSAGE,
  dbReachable,
  finished,
  removeDir,
  send,
  startStack,
  tempDir,
  threadOf,
  throwawayDb,
} from "../e2e/support/stack.js";
import type { Stack } from "../e2e/support/stack.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const SITE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Polvo</title></head><body><h1>Meet Polvo</h1></body></html>`;

describe.skipIf(!reachable)("contract: a page delegated by the main agent", () => {
  let db: Awaited<ReturnType<typeof throwawayDb>>;
  let dataDir: string;
  let stack: Stack;
  let c: Client;
  let leadId: string;
  let pixelId: string;

  beforeAll(async () => {
    db = await throwawayDb();
    dataDir = tempDir();
    stack = await startStack({ dbUrl: db.url, dataDir });
    c = new Client(stack.urls.api);
    const res = await c.post<{ spaceId: string; agentId: string }>("/api/setup", {
      name: "Owner",
      email: "owner@test.invalid",
      password: "correct horse battery",
      spaceName: "Home",
      lead: { name: "Mara", avatarSeed: "mara-1", traits: [] },
      team: ["core/pixel"],
    });
    expect(res.status, res.text).toBe(201);
    c.space = res.json.spaceId;
    leadId = res.json.agentId;
    const agents = await c.get<{ items: { id: string; name: string }[] }>("/api/agents");
    pixelId = agents.json.items.find((a) => a.name === "Pixel")!.id;
  });
  afterAll(async () => {
    await stack?.stop();
    await db?.drop();
    if (dataDir) removeDir(dataDir);
  });

  it("Pixel, set up as the main agent's team, keeps page_deploy when delegated, and the preview card lands in the main agent's thread", async () => {
    const thread = await threadOf(c, leadId);
    // The main agent hands the page over with the wording that confused it live: "draft only".
    stack.fake.script(fakeScripts.delegation(pixelId, "Build a one-page site explaining Polvo. Draft only; do not publish.", "Here is the preview."));
    stack.fake.script([
      { writeFile: { path: ".polvo/out/site/index.html", content: SITE } },
      { callTool: { name: "page_deploy", input: { name: "polvo", title: "Polvo" } } },
      ...fakeScripts.reply("Built and deployed as a private preview."),
    ]);
    const { runId } = await send(c, thread, "Can you help me create a page explaining polvo?");
    expect((await finished(c, runId)).status).toBe("succeeded");

    // Pixel's delegated run was offered the page tools and its instructions say to deploy.
    const pixelRun = stack.fake.runs.find((r) => r.instructions.startsWith("You are Pixel"))!;
    expect(pixelRun).toBeDefined();
    expect(pixelRun.mcp?.tools).toEqual(expect.arrayContaining(["page_deploy", "page_publish", "page_list"]));
    expect(pixelRun.instructions).toMatch(/always finish with mcp__polvo__page_deploy/);
    expect(pixelRun.instructions).toMatch(/Never tell them to open a file path/);
    // The main agent itself still has no page tools.
    const leadRun = stack.fake.runs.find((r) => r.instructions.includes("You are Mara"))!;
    expect(leadRun.mcp?.tools ?? []).not.toContain("page_deploy");

    const deployed = stack.fake.toolResults.find((r) => r.name === "page_deploy");
    expect(deployed?.ok, JSON.stringify(deployed?.response)).toBe(true);
    expect(deployed?.payload).toMatchObject({ deployed: true, name: "polvo", version: 1 });
    const previewUrl = (deployed!.payload as { previewUrl: string }).previewUrl;

    // The page card, in the main agent's run and in its thread's history.
    const { frames } = await c.stream(runId);
    const card = frames.find((f) => f.event === "card");
    expect(card?.data).toMatchObject({ card: { kind: "page", pageName: "polvo", version: 1, previewUrl } });
    const page = await c.get<{ events: { type: string; card?: { kind: string; previewUrl?: string } }[] }>(`/api/threads/${thread}/messages`);
    expect(page.status, page.text).toBe(200);
    expect(page.json.events.filter((e) => e.type === "card" && e.card?.kind === "page")).toEqual([
      expect.objectContaining({ card: expect.objectContaining({ previewUrl }) }),
    ]);
  });
});
