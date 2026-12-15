// The team contract, live: who may hand work to whom, through the web app's own client
// (`apps/web/src/api/team.ts`). The server refuses with shared's rule functions, so its refusal is
// the one the screen predicts (`details` equals `checkDelegationSet`); a line a child is working on
// right now is `inUse`, from a real child chat (the fake harness calls `spawn`).
import { fakeScripts } from "@polvo/kernel/testing";
import {
  agentSchema,
  checkDelegationLine,
  checkDelegationSet,
  delegationEdgeSchema,
  marketExtras,
  teamSuggestionSchema,
} from "@polvo/shared";
import type { AgentCreateInput, DelegationLine } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { SKIP_MESSAGE, dbReachable, finished, send, threadOf, until } from "../e2e/support/stack.js";
import { refusal, startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

interface TeamClient {
  listEdges(): Promise<unknown[]>;
  replaceEdges(lines: DelegationLine[]): Promise<unknown[]>;
  createEdge(body: DelegationLine): Promise<unknown>;
  deleteEdge(id: string): Promise<void>;
  getTeamSuggestion(): Promise<unknown>;
  canPretendTeamStates(): boolean;
}
interface AgentsClient {
  createAgent(body: AgentCreateInput): Promise<unknown>;
}
interface MarketClient {
  getMarketExtras(): Promise<unknown>;
  installMarketEntry(id: string): Promise<unknown>;
  applyMarketTeam(entryIds: string[]): Promise<unknown>;
}

const edges = (v: unknown) => z.array(delegationEdgeSchema).parse(v);

describe.skipIf(!reachable)("team contract (web client against the composed server)", () => {
  let m: Manage;
  let web: TeamClient;
  let ids: Record<string, string>;
  const line = (a: string, b: string): DelegationLine => ({ fromAgentId: ids[a]!, toAgentId: ids[b]! });

  beforeAll(async () => {
    m = await startManage({ mode: "fake" });
    web = await m.web<TeamClient>("api/team.ts");
    const agents = await m.web<AgentsClient>("api/agents.ts");
    ids = {};
    // Ada leads: it hands work to Bea with `spawn`.
    for (const name of ["Ada", "Bea", "Cy", "Dot", "Eve"])
      ids[name] = agentSchema.parse(await agents.createAgent({ name, job: `${name}'s job`, harness: "claude", ...(name === "Ada" ? { canLead: true } : {}) })).id;
  });
  afterAll(async () => {
    await m?.stop();
  });

  it("the demo control is mock-only", () => {
    expect(web.canPretendTeamStates()).toBe(false);
  });

  it("createEdge and listEdges: one line, stable id, not in use", async () => {
    const e = delegationEdgeSchema.parse(await web.createEdge(line("Ada", "Bea")));
    expect(e).toMatchObject({ fromAgentId: ids.Ada, toAgentId: ids.Bea, inUse: false });
    expect(edges(await web.listEdges()).map((x) => x.id)).toEqual([e.id]);
    expect((await refusal(web.createEdge(line("Ada", "Bea")))).status).toBe(409);
  });

  it("replaceEdges: the whole set; lines that stay keep their id", async () => {
    const [first] = edges(await web.listEdges());
    const set = edges(await web.replaceEdges([line("Ada", "Bea"), line("Bea", "Cy")]));
    expect(set).toHaveLength(2);
    expect(set.find((x) => x.toAgentId === ids.Bea)?.id).toBe(first!.id);
  });

  it("refusals are the screen's own: a loop, too long a chain, itself", async () => {
    const loop = [line("Ada", "Bea"), line("Bea", "Cy"), line("Cy", "Ada")];
    const l = await refusal(web.replaceEdges(loop));
    expect(l.status).toBe(400);
    expect(l.details).toEqual(checkDelegationSet(loop));
    expect(l.message).toMatch(/circle: Cy → Ada → Bea → Cy|circle/);

    const long = [line("Ada", "Bea"), line("Bea", "Cy"), line("Cy", "Dot"), line("Dot", "Eve")];
    const t = await refusal(web.replaceEdges(long));
    expect(t.details).toEqual(checkDelegationSet(long));
    expect((t.details as { reason: string }).reason).toBe("too_long");

    // One line added to what is there: the same check as the screen's sheet.
    const current = edges(await web.listEdges());
    const add = line("Cy", "Ada");
    const one = await refusal(web.createEdge(add));
    expect(one.details).toEqual(checkDelegationLine(current, add));

    const self = await refusal(web.replaceEdges([line("Ada", "Ada")]));
    expect(self.status).toBe(400);
    expect(edges(await web.listEdges())).toHaveLength(2);
  });

  it("inUse: a child working on handed-off work; its line cannot be removed until it ends", async () => {
    // Ada spawns Bea in a chat with no folder; Bea takes its time.
    m.fake!.script(fakeScripts.appTool("spawn", { agent: "Bea", task: "Look into it.", title: "Look", folder: "none" }));
    m.fake!.script([{ hang: true }]);
    const { runId } = await send(m.c, await threadOf(m.c, ids.Ada!), "Ask Bea to look into it.");
    await finished(m.c, runId);
    const busy = await until(async () => edges(await web.listEdges()).find((e) => e.toAgentId === ids.Bea && e.inUse), "the line in use", 20_000);
    const del = await refusal(web.deleteEdge(busy.id));
    expect(del.status).toBe(409);
    expect(del.details).toEqual({ reason: "in_use", path: [ids.Ada, ids.Bea] });
    const rep = await refusal(web.replaceEdges([line("Bea", "Cy")]));
    expect(rep.status).toBe(409);
    const child = await until(() => Promise.resolve(m.fake!.runs.find((r) => r.instructions.includes("You are Bea, working for"))), "the child's run", 20_000);
    await m.c.post(`/api/runs/${child.runId}/cancel`, {});
    await finished(m.c, child.runId);
    await until(async () => !edges(await web.listEdges()).some((e) => e.inUse), "the line free again", 20_000);
  });

  it("deleteEdge: a free line goes", async () => {
    const e = edges(await web.listEdges()).find((x) => x.toAgentId === ids.Cy)!;
    await web.deleteEdge(e.id);
    expect(edges(await web.listEdges()).some((x) => x.id === e.id)).toBe(false);
  });

  it("getTeamSuggestion: the catalog's lines for the ready-made agents here; /market/team adds the same", async () => {
    const market = await m.web<MarketClient>("api/market.ts");
    expect(teamSuggestionSchema.parse(await web.getTeamSuggestion()).lines).toEqual([]);
    const extras = marketExtras.parse(await market.getMarketExtras());
    const pick = extras.team[0]!;
    await market.installMarketEntry(pick.from);
    await market.installMarketEntry(pick.to);
    const s = teamSuggestionSchema.parse(await web.getTeamSuggestion());
    expect(s.lines.length).toBeGreaterThan(0);
    expect(s.lines.every((x) => x.why.length > 0)).toBe(true);
    const before = edges(await web.listEdges()).length;
    const r = z.object({ added: z.number() }).parse(await market.applyMarketTeam([pick.from, pick.to]));
    expect(r.added).toBe(s.lines.length);
    const after = edges(await web.listEdges());
    expect(after.length).toBe(before + s.lines.length);
    for (const x of s.lines) expect(after.some((e) => e.fromAgentId === x.fromAgentId && e.toAgentId === x.toAgentId)).toBe(true);
  });
});
