import { describe, expect, it } from "vitest";

import { BOARD, CONNECTIONS, TEAM } from "../src/content";
import { orgLayout } from "../src/diagrams/OrgDiagram";
import { ORG_ROUNDS, orgView } from "../src/diagrams/org-view";
import { curve } from "../src/lib/geometry";

describe("the team picture", () => {
  it("sends work down and results back up, to the agents the job needs", () => {
    expect(orgView("rest", 0)).toMatchObject({
      ownerLine: "none",
      curves: "none",
      polvo: "idle",
      agent: "idle",
    });
    expect(orgView("ask", 0)).toMatchObject({ ownerLine: "down", curves: "none" });
    expect(orgView("handoff", 0)).toMatchObject({ curves: "down", agent: "working" });
    expect(orgView("work", 0)).toMatchObject({ curves: "none", agent: "working" });
    expect(orgView("report", 0)).toMatchObject({ curves: "up", agent: "done" });
    expect(orgView("answer", 0)).toMatchObject({ ownerLine: "up", curves: "none", agent: "done" });
    expect(orgView("hold", 0).polvo).toBe("done");
  });

  it("changes who gets the work from one pass to the next", () => {
    const ids = TEAM.agents.map((agent) => agent.id);
    for (const round of ORG_ROUNDS) {
      expect(round.length).toBeGreaterThan(0);
      expect(round.length).toBeLessThan(ids.length);
      for (const id of round) expect(ids).toContain(id);
    }
    expect(orgView("work", 0).busy).toEqual(ORG_ROUNDS[0]);
    expect(orgView("work", 1).busy).toEqual(ORG_ROUNDS[1]);
    expect(orgView("work", ORG_ROUNDS.length).busy).toEqual(ORG_ROUNDS[0]);
    expect(new Set(ORG_ROUNDS.flat()).size).toBe(ids.length);
  });

  it.each([280, 328, 360, 480, 720, 860])("fits four agents across at %i px", (width) => {
    const l = orgLayout(width, 4);
    expect(l.xs).toHaveLength(4);
    /* nobody hangs off either side, and neighbours do not overlap */
    expect(l.xs[0]! - l.avatar / 2).toBeGreaterThanOrEqual(0);
    expect(l.xs[3]! + l.avatar / 2).toBeLessThanOrEqual(l.width);
    expect(l.xs[1]! - l.xs[0]!).toBeGreaterThanOrEqual(l.avatar + 10);
    /* top to bottom: you, the dotted line, Ori, the fan, the row */
    expect(l.lineTop).toBeGreaterThan(l.you);
    expect(l.leadTop).toBeGreaterThanOrEqual(l.lineBottom);
    expect(l.fanY).toBeGreaterThan(l.leadTop + l.lead);
    expect(l.rowTop).toBeGreaterThan(l.fanY + 60);
    expect(l.height).toBeGreaterThan(l.rowTop + l.avatar);
    /* avatars stay big enough to draw their state glyph */
    expect(l.avatar).toBeGreaterThanOrEqual(45);
  });

  it("draws the same curve the app's team picture draws", () => {
    expect(curve(100, 0, 20, 80)).toBe("M 100 0 C 100 40, 20 40, 20 80");
    /* a short drop still bends */
    expect(curve(0, 0, 50, 30)).toBe("M 0 0 C 0 28, 50 2, 50 30");
  });
});

describe("board assignments", () => {
  it("uses bundled specialists for every issue and handoff", () => {
    const agents = CONNECTIONS.agents.map((agent) => agent.name);
    for (const name of [...BOARD.owners, ...BOARD.tasks.map((task) => task.owner)]) {
      expect(agents).toContain(name);
    }
  });
});
