import { describe, expect, it } from "vitest";

import { BOARD, CONNECTIONS } from "../src/content";
import { curve } from "../src/lib/geometry";

describe("the team picture", () => {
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
