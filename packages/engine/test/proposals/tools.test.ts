// No agent run is offered a pull request tool (#647): the `proposals` extension serves no host
// tool any more, on a lead's run or a child's, computer or not. What an agent is told instead is
// the guide: it leaves its work uncommitted, and the owner opens the pull request from the app.
// The owner's card path ("Open a pull request…") is the proposals service's own, tested in
// proposals.test.ts and in sessions' tests.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { proposalsGuide } from "../../src/index.js";
import type { Proposals } from "../../src/index.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { family, startCrew } from "../orchestration/support.js";
import type { Crew } from "../orchestration/support.js";

/** Every tool the proposal path used to offer. */
const TOOLS = [
  "git_status",
  "propose_pull_request",
  "update_pull_request",
  "withdraw_pull_request",
  "list_pull_requests",
];

describe("the pull request guide", () => {
  it("names no proposal tool, and says what the agent does with its work instead", () => {
    const guide = proposalsGuide();
    for (const tool of TOOLS) expect(guide, tool).not.toMatch(new RegExp(`\\b${tool}\\b`));
    expect(guide).toContain("You have no tool to open a pull request");
    expect(guide).toContain("Leave your work uncommitted in your folder");
    expect(guide).toContain("Changes sheet");
    expect(guide).toContain("Never run git push");
    expect(guide).toContain("never say you cannot open a pull request");
    expect(guide).toContain("your lead merges it, or sets up its pull request");
    expect(guide.trim().split(/\s+/).length).toBeLessThan(150);
  });
});

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("no run is offered a pull request tool", () => {
  let db: TestDb;
  let t: Crew;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startCrew({ space: await db.space(), orchestration: { reportBatchMs: 50 } });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("the proposals extension serves no host tool", () => {
    expect(t.orch.proposalExtension.hostTools ?? []).toEqual([]);
    expect(t.orch.proposalExtension.pullRequests).toBeDefined();
  });

  it("a lead's run and a child's run are listed none of them, and both get the guide", async () => {
    const f = await family(t);
    const lead = t.fake.runs.find((r) => r.instructions.includes(`You are ${f.lead.name}, working for`))!;
    const kid = t.fake.runs.find((r) => r.instructions.includes(`You are ${f.kid.name}, working for`))!;
    for (const run of [lead, kid])
      for (const tool of TOOLS) expect(run.mcp?.tools ?? [], tool).not.toContain(tool);
    expect(lead.instructions).toContain("## Pull requests");
    expect(lead.instructions).toContain("You have no tool to open a pull request");
    expect(kid.instructions).toContain("## Pull requests");
  });

  it("the owner's card path is still there: the service proposes", () => {
    const proposals: Proposals = t.orch.proposals;
    expect(proposals.propose).toBeTypeOf("function");
  });
});
