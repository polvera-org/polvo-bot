import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  checkDelegationLine,
  checkDelegationSet,
  delegationPath,
  type DelegationLine,
} from "@polvo/shared";
import { describe, expect, it } from "vitest";

import type { Agent, DelegationEdge } from "../src/api";
import { CORE_TEAM } from "../src/mock/fixtures/team";
import {
  askedBySentence,
  buildTeam,
  canAskSentence,
  memberNow,
  names,
  refusalWords,
  summary,
  whyNot,
} from "../src/routes/team/model";
import { placeTeam } from "../src/routes/team/TeamPicture";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const line = (a: number, b: number): DelegationLine => ({ fromAgentId: id(a), toAgentId: id(b) });

const NAMES = ["", "Juno", "Noor", "Bram", "Wren", "Quill", "Scout", "Pixel", "Sweep"];
const agent = (n: number, directChat = true): Agent =>
  ({
    id: id(n),
    name: NAMES[n]!,
    slug: NAMES[n]!.toLowerCase(),
    job: `${NAMES[n]}'s job`,
    avatarSeed: null,
    directChat,
  }) as Agent;
const edge = (a: number, b: number, inUse = false): DelegationEdge => ({
  id: `e-${a}-${b}`,
  ...line(a, b),
  createdAt: "2026-11-01T10:00:00.000Z",
  inUse,
});

// The catalog's shape, by number: Juno 1, Noor 2, Bram 3, Wren 4, Quill 5, Scout 6, Pixel 7, Sweep 8.
const suggested = [
  [1, 2],
  [1, 6],
  [1, 3],
  [1, 7],
  [1, 5],
  [1, 8],
  [2, 6],
  [3, 4],
  [7, 5],
  [5, 6],
] as const;

describe("delegation rules", () => {
  it("finds a route along the lines", () => {
    const lines = [line(1, 2), line(2, 3)];
    expect(delegationPath(lines, id(1), id(3))).toEqual([id(1), id(2), id(3)]);
    expect(delegationPath(lines, id(3), id(1))).toBeNull();
  });

  it("refuses a line that would make a circle, with the circle", () => {
    const lines = [line(1, 2), line(2, 3)];
    expect(checkDelegationLine(lines, line(3, 1))).toEqual({
      reason: "loop",
      path: [id(3), id(1), id(2), id(3)],
    });
    expect(checkDelegationLine(lines, line(2, 1))?.reason).toBe("loop");
    expect(checkDelegationLine(lines, line(1, 1))?.reason).toBe("self");
    expect(checkDelegationLine(lines, line(1, 3))).toBeNull();
  });

  it("refuses a chain of more than three hand-offs", () => {
    const lines = [line(1, 2), line(2, 3), line(3, 4)];
    const r = checkDelegationLine(lines, line(4, 5));
    expect(r).toEqual({ reason: "too_long", path: [id(1), id(2), id(3), id(4), id(5)] });
    // Joining two short chains in the middle counts the whole thing.
    expect(checkDelegationLine([line(1, 2), line(3, 4)], line(2, 3))).toBeNull();
    expect(checkDelegationLine([line(1, 2), line(3, 4), line(4, 5)], line(2, 3))?.reason).toBe(
      "too_long",
    );
  });

  it("accepts the catalog's suggested team as a whole", () => {
    expect(checkDelegationSet(suggested.map(([a, b]) => line(a, b)))).toBeNull();
  });

  it("keeps the copied team shape equal to the bundled catalog", () => {
    // Tests run from apps/web.
    const file = resolve(process.cwd(), "../../packages/bundles/content/team.json");
    const json = JSON.parse(readFileSync(file, "utf8")) as {
      edges: { from: string; to: string; why: string }[];
    };
    expect(CORE_TEAM).toEqual(json.edges.map(({ from, to, why }) => ({ from, to, why })));
  });
});

describe("the team model", () => {
  const agents = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => agent(n));
  const team = buildTeam(
    agents,
    suggested.map(([a, b]) => edge(a, b)),
  );

  it("puts each helper below everyone who can ask it", () => {
    const tier = (n: number) => team.tiers.findIndex((t) => t.some((m) => m.id === id(n)));
    expect(team.tiers[0]!.map((m) => m.name)).toEqual(["Juno"]);
    for (const [a, b] of suggested) expect(tier(b)).toBeGreaterThan(tier(a));
    // Juno → Pixel → Quill → Scout is the longest chain: four rows.
    expect(team.tiers).toHaveLength(4);
  });

  it("says it in sentences", () => {
    const juno = team.byId.get(id(1))!;
    const scout = team.byId.get(id(6))!;
    expect(canAskSentence(team, juno)).toBe(
      "Juno can ask Noor, Bram, Quill, Scout, Pixel and Sweep for help.",
    );
    expect(askedBySentence(team, scout)).toBe("Juno, Noor and Quill can ask Scout.");
    expect(canAskSentence(team, scout)).toBe("Scout doesn't ask anyone for help yet.");
    expect(names([{ name: "A" }, { name: "B" }])).toBe("A and B");
  });

  it("explains a refusal kindly, with names", () => {
    expect(whyNot(team, id(4), id(1))?.full).toBe(
      "Juno can already pass work to Wren through Bram. That would let them pass work in a circle.",
    );
    expect(whyNot(team, id(2), id(1))?.full).toBe(
      "Juno can already ask Noor. That would let them pass work in a circle.",
    );
    // Quill is three hand-offs from Juno at most (Juno → Pixel → Quill → Scout): one more is too many.
    expect(whyNot(team, id(6), id(4))?.short).toBe("Chain would be too long");
    expect(whyNot(team, id(2), id(3))).toBeNull();
    expect(
      refusalWords({ reason: "in_use", path: [id(1), id(6)] }, (x) => team.byId.get(x)!.name).full,
    ).toBe("Scout is working on something Juno handed over. You can change this once it's done.");
  });

  it("marks a helper at work and an agent only other agents talk to", () => {
    const t = buildTeam([agent(1), agent(6, false)], [edge(1, 6, true)]);
    expect(t.workingFor(id(6)).map((a) => a.name)).toEqual(["Juno"]);
    expect(t.inUse(id(1), id(6))).toBe(true);
    expect(t.byId.get(id(6))!.helperOnly).toBe(true);
  });

  it("says what an agent is doing in one word, a hand-off first", () => {
    const t = buildTeam([agent(1), agent(6, false)], [edge(1, 6, true)]);
    const scout = t.byId.get(id(6))!;
    const juno = t.byId.get(id(1))!;
    expect(memberNow(t, scout, { state: "needs-you", line: "Needs your OK" })).toMatchObject({
      state: "working",
      word: "for Juno",
      tone: "working",
    });
    expect(memberNow(t, juno, { state: "needs-you", line: "Needs your OK" })).toMatchObject({
      state: "needs-you",
      word: "Needs you",
      tone: "needs-you",
    });
    expect(memberNow(t, juno, { state: "failed", line: "Can't start" }).word).toBe("Can't start");
    expect(memberNow(t, juno, { state: "sleeping", line: "Paused" }).word).toBe("Paused");
    expect(memberNow(t, juno)).toMatchObject({ state: "idle", word: null });
    const calm = buildTeam([agent(1), agent(6, false)], [edge(1, 6)]);
    expect(memberNow(calm, calm.byId.get(id(6))!).word).toBe("helper only");
    expect(summary(t, juno, { state: "needs-you", line: "Needs your OK" })).toMatch(
      /Needs your OK\.$/,
    );
  });
});

describe("the team picture's layout", () => {
  const agents = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => agent(n));
  const team = buildTeam(
    agents,
    suggested.map(([a, b]) => edge(a, b)),
  );

  it("puts one agent alone on top as the lead, large and in the middle, with its helpers below", () => {
    const l = placeTeam(team.tiers, 720);
    const juno = l.spots.get(id(1))!;
    expect(juno.lead).toBe(true);
    expect(juno.x).toBe(l.cx);
    const noor = l.spots.get(id(2))!;
    expect(noor.lead).toBe(false);
    expect(juno.size).toBeGreaterThan(noor.size);
    // A line leaves from under the name and arrives above the helper's octopus.
    expect(noor.y).toBeGreaterThan(juno.out);
    expect(l.spots.get(id(4))!.y).toBeGreaterThan(l.spots.get(id(3))!.out);
  });

  it("fits a phone: nothing is placed outside 328 px, and a full row wraps", () => {
    for (const width of [280, 328, 400]) {
      const l = placeTeam(team.tiers, width);
      expect(l.narrow).toBe(true);
      for (const s of l.spots.values()) {
        expect(s.x - s.width / 2).toBeGreaterThanOrEqual(-0.5);
        expect(s.x + s.width / 2).toBeLessThanOrEqual(width + 0.5);
        expect(s.width).toBeGreaterThanOrEqual(s.size);
        expect(s.out).toBeLessThanOrEqual(l.height);
      }
    }
    // Eight agents with no lines: one tier, wrapped onto rows of four, nobody drawn as the lead.
    const flat = placeTeam(buildTeam(agents, []).tiers, 328);
    const rows = new Set([...flat.spots.values()].map((s) => s.y));
    expect(rows.size).toBe(2);
    expect([...flat.spots.values()].some((s) => s.lead)).toBe(false);
  });

  it("gives a long word room, so a name is never broken in the middle", () => {
    const long = buildTeam(
      [1, 2, 3, 4].map((n) => ({ ...agent(n), name: n === 1 ? "Researcher" : NAMES[n]! })),
      [],
    );
    const l = placeTeam(long.tiers, 328);
    // Three across instead of four: "Researcher" needs more than 82 px.
    expect(new Set([...l.spots.values()].map((s) => s.y)).size).toBe(2);
    expect(l.spots.get(id(1))!.width).toBeGreaterThan(100);
  });

  it("starts an agent's lines right under its name when it has no word, without moving anyone", () => {
    const worded = placeTeam(team.tiers, 720);
    const bare = placeTeam(team.tiers, 720, () => false);
    const juno = id(1);
    expect(bare.spots.get(juno)!.out).toBeLessThan(worded.spots.get(juno)!.out);
    expect(bare.height).toBe(worded.height);
    for (const [key, s] of bare.spots) expect(s.y).toBe(worded.spots.get(key)!.y);
  });
});
