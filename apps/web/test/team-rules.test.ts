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
  names,
  refusalWords,
  whyNot,
} from "../src/routes/team/model";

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
    expect(t.workingFor(id(6))?.name).toBe("Juno");
    expect(t.inUse(id(1), id(6))).toBe(true);
    expect(t.byId.get(id(6))!.helperOnly).toBe(true);
  });
});
