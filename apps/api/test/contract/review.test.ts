// GET and POST /api/review/decisions, live (#754): the Review page's decision log in the space's
// database. Owner only, validated, idempotent (a retried decision and a re-imported local log land
// once), and the read limited to a window while nothing is ever removed.
import { randomUUID } from "node:crypto";

import { addMember, listMembers } from "@polvo/db";
import type { QueueEntryDto, ReviewDecisionsList } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Client, SKIP_MESSAGE, dbReachable } from "../e2e/support/stack.js";
import { startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const URL_ = "/api/review/decisions";
const DAY = 24 * 60 * 60 * 1000;

const entry = (over: Partial<QueueEntryDto> = {}): QueueEntryDto => ({
  id: "approval:11111111-1111-4111-8111-111111111111",
  kind: "approval",
  sourceId: "11111111-1111-4111-8111-111111111111",
  title: "Run the tests?",
  from: { kind: "chat", threadId: null, agentId: null, label: "Ada's chat" },
  asks: "Runs pnpm test in the chat's folder.",
  details: [{ label: "Command", value: "pnpm test" }],
  actions: ["approve", "deny", "open"],
  link: "/chats",
  blocking: true,
  problem: null,
  since: new Date(Date.now() - 60_000).toISOString(),
  expiresAt: null,
  state: "waiting",
  ...over,
});

/** An entry of `kind`, its id `${kind}:${sourceId}` as the queue builds it. */
const entryOf = (kind: QueueEntryDto["kind"], sourceId = randomUUID()): QueueEntryDto =>
  entry({ id: `${kind}:${sourceId}`, kind, sourceId });

const taken = (over: Record<string, unknown> = {}) => ({
  source: "review",
  id: randomUUID(),
  decidedAt: Date.now() - 1000,
  action: "approve",
  waitedMs: 59_000,
  entry: entry(),
  ...over,
});

describe.skipIf(!reachable)("review decisions contract", () => {
  let m: Manage;
  beforeAll(async () => {
    m = await startManage({ mode: "fake" });
  });
  afterAll(async () => {
    await m?.stop();
  });

  const list = async (query = "") => {
    const r = await m.c.get<ReviewDecisionsList>(`${URL_}${query}`);
    expect(r.status, r.text).toBe(200);
    return r.json.decisions;
  };

  it("a signed-out request is refused", async () => {
    const anon = new Client(m.api);
    anon.space = m.spaceId;
    expect((await anon.get(URL_)).status).toBe(401);
    expect((await anon.call("POST", URL_, { decisions: [taken()] })).status).toBe(401);
  });

  it("starts empty", async () => {
    expect(await list()).toEqual([]);
  });

  it("keeps a decision taken on the page and lists it, its kind and id from the entry", async () => {
    const d = taken();
    const r = await m.c.call("POST", URL_, { decisions: [d] });
    expect(r.status, r.text).toBe(200);
    expect(r.json).toEqual({ created: 1, kept: 0 });
    const got = (await list()).find((x) => x.id === d.id);
    expect(got).toEqual({
      id: d.id,
      decidedAt: new Date(d.decidedAt).toISOString(),
      kind: "approval",
      entryId: "approval:11111111-1111-4111-8111-111111111111",
      action: "approve",
      waitedMs: 59_000,
      source: "review",
    });
  });

  it("a retried decision lands once", async () => {
    const d = taken();
    expect((await m.c.call("POST", URL_, { decisions: [d] })).json).toEqual({ created: 1, kept: 0 });
    expect((await m.c.call("POST", URL_, { decisions: [d] })).json).toEqual({ created: 0, kept: 1 });
    expect((await list()).filter((x) => x.id === d.id)).toHaveLength(1);
  });

  it("imports a local log once, whatever the devices or tabs that send it", async () => {
    const at = Date.now() - 3 * DAY;
    const log = [
      { source: "import", decidedAt: at, kind: "merge", waitedMs: 10 },
      { source: "import", decidedAt: at + 1, kind: "github", waitedMs: 20 },
    ];
    expect((await m.c.call("POST", URL_, { decisions: log })).json).toEqual({ created: 2, kept: 0 });
    expect((await m.c.call("POST", URL_, { decisions: log })).json).toEqual({ created: 0, kept: 2 });
    const imported = (await list()).filter((x) => x.source === "import");
    expect(imported).toHaveLength(2);
    expect(imported.every((x) => x.entryId === null && x.action === null)).toBe(true);
  });

  it("reads the last 17 weeks by default, and from ?since= otherwise; older rows stay", async () => {
    const old = taken({ decidedAt: Date.now() - 200 * DAY });
    expect((await m.c.call("POST", URL_, { decisions: [old] })).status).toBe(200);
    expect((await list()).some((x) => x.id === old.id)).toBe(false);
    expect((await list(`?since=${Date.now() - 201 * DAY}`)).some((x) => x.id === old.id)).toBe(true);
    const times = (await list("?since=0")).map((x) => Date.parse(x.decidedAt));
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  it("refuses what is not a decision", async () => {
    const bad = async (decisions: unknown) =>
      (await m.c.call("POST", URL_, { decisions })).status;
    expect(await bad([])).toBe(400);
    expect(await bad([taken({ action: "open" })])).toBe(400);
    expect(await bad([taken({ id: "nope" })])).toBe(400);
    expect(await bad([taken({ waitedMs: -1 })])).toBe(400);
    expect(await bad([taken({ decidedAt: Date.now() + 3 * DAY })])).toBe(400);
    expect(await bad([taken({ entry: { ...entry(), kind: "nope" } })])).toBe(400);
    expect(await bad([{ source: "import", decidedAt: Date.now(), kind: "nope", waitedMs: 1 }])).toBe(400);
    expect(await bad([{ source: "other", decidedAt: Date.now(), kind: "merge", waitedMs: 1 }])).toBe(400);
    expect((await m.c.get(`${URL_}?since=soon`)).status).toBe(400);
  });

  it("takes the owner's note with a decision, up to 20,000 characters; an import has none", async () => {
    const ok = async (d: Record<string, unknown>) =>
      (await m.c.call("POST", URL_, { decisions: [d] })).status;
    expect(await ok(taken({ action: "send_back", entry: entryOf("merge"), note: "Split it in two." }))).toBe(200);
    expect(await ok(taken({ note: null }))).toBe(200);
    expect(await ok(taken({ action: "answer", entry: entryOf("github"), note: "x".repeat(20_000) }))).toBe(200);
    expect(await ok(taken({ note: "x".repeat(20_001) }))).toBe(400);
    expect(await ok(taken({ note: 5 }))).toBe(400);
    const imp = { source: "import", decidedAt: Date.now() - 9 * DAY, kind: "merge", waitedMs: 3 };
    expect(await ok({ ...imp, note: "not mine" })).toBe(400);
    expect(await ok({ ...imp, note: null })).toBe(200);
    // The read stays light: the note is kept, not listed.
    expect((await list()).every((x) => !("note" in x))).toBe(true);
  });

  it("takes the option picked in a GitHub answer, on an answer only, up to 200 characters", async () => {
    const ok = async (d: Record<string, unknown>) =>
      (await m.c.call("POST", URL_, { decisions: [d] })).status;
    const github = { ...entryOf("github"), actions: ["answer" as const] };
    expect(await ok(taken({ action: "answer", entry: github, choice: "Per account" }))).toBe(200);
    expect(await ok(taken({ action: "answer", entry: github, choice: null, note: "Neither." }))).toBe(200);
    expect(await ok(taken({ action: "answer", entry: github, choice: "x".repeat(200) }))).toBe(200);
    expect(await ok(taken({ action: "answer", entry: github, choice: "x".repeat(201) }))).toBe(400);
    expect(await ok(taken({ action: "approve", choice: "Per account" }))).toBe(400);
    const imp = { source: "import", decidedAt: Date.now() - 10 * DAY, kind: "github", waitedMs: 4 };
    expect(await ok({ ...imp, choice: "Per account" })).toBe(400);
    expect((await list()).every((x) => !("choice" in x))).toBe(true);
  });

  it("takes each kind's own actions only, on an entry whose id is its kind and source id", async () => {
    const status = async (d: Record<string, unknown>) =>
      (await m.c.call("POST", URL_, { decisions: [d] })).status;
    const fits: [QueueEntryDto["kind"], string][] = [
      ["approval", "approve"],
      ["approval", "deny"],
      ["merge", "approve"],
      ["merge", "reject"],
      ["merge", "send_back"],
      ["change", "approve"],
      ["change", "reject"],
      ["change", "request_changes"],
      ["pr_tick", "done"],
      ["github", "answer"],
      ["github", "dismiss"],
    ];
    for (const [kind, action] of fits)
      expect(await status(taken({ action, entry: entryOf(kind) })), `${kind} ${action}`).toBe(200);
    const misfits: [QueueEntryDto["kind"], string][] = [
      ["approval", "done"],
      ["approval", "send_back"],
      ["approval", "answer"],
      ["merge", "deny"],
      ["merge", "done"],
      ["change", "send_back"],
      ["pr_tick", "approve"],
      ["github", "approve"],
    ];
    for (const [kind, action] of misfits)
      expect(await status(taken({ action, entry: entryOf(kind) })), `${kind} ${action}`).toBe(400);
    const e = entry();
    expect(await status(taken({ entry: { ...e, id: "merge:zzz" } }))).toBe(400);
    expect(await status(taken({ entry: { ...e, id: `merge:${e.sourceId}` } }))).toBe(400);
    expect(await status(taken({ entry: { ...e, id: `approval:${randomUUID()}` } }))).toBe(400);
    expect(await status(taken({ entry: { ...e, id: e.sourceId } }))).toBe(400);
  });

  it("a batch with one bad decision keeps none", async () => {
    const good = taken();
    const r = await m.c.call("POST", URL_, { decisions: [good, taken({ waitedMs: -5 })] });
    expect(r.status).toBe(400);
    expect((await list()).some((x) => x.id === good.id)).toBe(false);
  });

  it("only the space's owner reads or records", async () => {
    const owner = (await listMembers(m.spaceId)).find((x) => x.role === "owner")!;
    await addMember({ spaceId: m.spaceId, userId: owner.userId, role: "member" });
    try {
      expect((await m.c.get(URL_)).status).toBe(403);
      expect((await m.c.call("POST", URL_, { decisions: [taken()] })).status).toBe(403);
    } finally {
      await addMember({ spaceId: m.spaceId, userId: owner.userId, role: "owner" });
    }
  });
});
