import { describe, expect, it } from "vitest";

import { DEMO, DEMO_STEPS, LOOP, ORG_STEPS, PHONE_STEPS, TEAM } from "../src/content";
import { demoView } from "../src/demo/view";
import { loopLayout } from "../src/diagrams/LoopDiagram";
import { orgLayout } from "../src/diagrams/OrgDiagram";
import { ORG_ROUNDS, orgView } from "../src/diagrams/org-view";
import { curve } from "../src/lib/geometry";
import { SCRIPT_START, beatAt, reached, scriptNext, scriptSeconds } from "../src/lib/script";
import { phoneView } from "../src/scenes/phone-view";

describe("a script", () => {
  it("goes step by step and starts over, counting the rounds", () => {
    let at = SCRIPT_START;
    const seen: number[] = [];
    for (let i = 0; i < 7; i++) {
      seen.push(at.index);
      at = scriptNext(at, 3);
    }
    expect(seen).toEqual([0, 1, 2, 0, 1, 2, 0]);
    expect(at).toEqual({ index: 1, round: 2 });
    expect(scriptNext({ index: 4, round: 0 }, 0)).toEqual(SCRIPT_START);
  });

  it("knows what has been reached", () => {
    expect(reached(DEMO_STEPS, "plan", "sent")).toBe(true);
    expect(reached(DEMO_STEPS, "plan", "plan")).toBe(true);
    expect(reached(DEMO_STEPS, "plan", "handoff")).toBe(false);
    expect(beatAt(DEMO_STEPS, DEMO.beats, "rest")).toBe(-1);
    expect(beatAt(DEMO_STEPS, DEMO.beats, "typing")).toBe(0);
    expect(beatAt(DEMO_STEPS, DEMO.beats, "scout")).toBe(2);
    expect(beatAt(DEMO_STEPS, DEMO.beats, "result")).toBe(DEMO.beats.length - 1);
    expect(beatAt(ORG_STEPS, TEAM.beats, "hold")).toBe(TEAM.beats.length - 1);
  });
});

describe("the first-fold demo", () => {
  const views = DEMO_STEPS.map((step) => ({ ...step, view: demoView(step.id) }));

  it("runs from the first message to a finished result", () => {
    expect(DEMO_STEPS.map((s) => s.id)).toEqual([
      "rest",
      "typing",
      "sent",
      "plan",
      "handoff",
      "scout",
      "ask",
      "tap",
      "allowed",
      "result",
    ]);
    const first = views[0]!.view;
    expect([first.sent, first.plan, first.handoffs, first.result]).toEqual([
      false,
      false,
      false,
      false,
    ]);
    const last = views.at(-1)!.view;
    expect(last).toMatchObject({
      sent: true,
      plan: true,
      handoffs: true,
      scout: "done",
      pixel: "done",
      approval: "yes",
      result: true,
      polvo: "done",
      thinking: false,
      typing: false,
    });
  });

  it("never sits on thinking: it is one short step, and every step ends", () => {
    const thinking = views.filter((v) => v.view.thinking || v.view.polvo === "thinking");
    expect(thinking.map((v) => v.id)).toEqual(["sent"]);
    expect(thinking[0]!.seconds).toBeLessThanOrEqual(1.2);
    for (const step of DEMO_STEPS) {
      expect(step.seconds).toBeGreaterThan(0);
      expect(step.seconds).toBeLessThanOrEqual(6);
    }
    /* long enough to read, short enough to watch twice */
    expect(scriptSeconds(DEMO_STEPS)).toBeGreaterThan(15);
    expect(scriptSeconds(DEMO_STEPS)).toBeLessThan(30);
    /* the result is held longest */
    expect(Math.max(...DEMO_STEPS.map((s) => s.seconds))).toBe(DEMO_STEPS.at(-1)!.seconds);
  });

  it("only ever adds to the thread: nothing said is taken back", () => {
    const keys = ["sent", "plan", "handoffs", "result"] as const;
    for (const key of keys) {
      const flags = views.map((v) => v.view[key]);
      expect(flags.indexOf(true), key).toBeGreaterThan(0);
      expect(flags.slice(flags.indexOf(true)).every(Boolean), key).toBe(true);
    }
    const order = { idle: 0, working: 1, done: 2 };
    for (const who of ["scout", "pixel"] as const) {
      const states = views.map((v) => order[v.view[who]]);
      expect([...states].sort((a, b) => a - b)).toEqual(states);
    }
  });

  it("hands off before anyone works, and publishes only after your yes", () => {
    const state = (id: string) => views.find((v) => v.id === id)!.view;
    expect(state("plan").handoffs).toBe(false);
    expect(state("handoff")).toMatchObject({ scout: "working", pixel: "working" });
    expect(state("scout")).toMatchObject({ scout: "done", pixel: "working" });
    /* the page is not built-and-published until the approval is answered */
    expect(state("ask")).toMatchObject({ approval: "waiting", pixel: "working", polvo: "needs" });
    expect(state("ask").tone).toBe("needs");
    expect(state("tap")).toMatchObject({ approval: "pressed", pixel: "working" });
    expect(state("allowed")).toMatchObject({ approval: "yes", pixel: "done", result: false });
    expect(views.filter((v) => v.view.approval === "none").map((v) => v.id)).toEqual([
      "rest",
      "typing",
      "sent",
      "plan",
      "handoff",
      "scout",
    ]);
  });
});

describe("the phone scene", () => {
  it("posts to Slack only after the approval is answered", () => {
    const views = PHONE_STEPS.map((step) => ({ id: step.id, view: phoneView(step.id) }));
    expect(views.map((v) => v.id)).toEqual(["rest", "you", "draft", "ask", "tap", "posted"]);
    expect(views.filter((v) => v.view.posted).map((v) => v.id)).toEqual(["posted"]);
    expect(views.map((v) => v.view.approval)).toEqual([
      "none",
      "none",
      "none",
      "waiting",
      "pressed",
      "yes",
    ]);
    expect(phoneView("ask")).toMatchObject({ quill: "needs", tone: "needs", posted: false });
    expect(phoneView("posted")).toMatchObject({ quill: "done", sent: true, draft: true });
  });
});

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
    /* top to bottom: you, the dotted line, Polvo, the fan, the row */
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

describe("the loop", () => {
  it("is research, planning, building, reviewing, learning, with you after planning and reviewing", () => {
    const stages = LOOP.stages;
    expect(stages.filter((s) => !s.gate).map((s) => s.label)).toEqual([
      "Research",
      "Planning",
      "Building",
      "Reviewing",
      "Learning",
    ]);
    const gates = stages.flatMap((s, i) => (s.gate ? [i] : []));
    expect(gates).toHaveLength(2);
    expect(gates.map((i) => stages[i - 1]!.label)).toEqual(["Planning", "Reviewing"]);
    for (const i of gates) {
      expect(stages[i]!.label).toBe("You confirm");
      expect(stages[i]!.state).toBe("needs");
    }
    for (const stage of stages) if (!stage.gate) expect(stage.icon).toBeDefined();
  });

  it.each([280, 328, 440, 720])("keeps every step inside the ring's box at %i px", (width) => {
    const l = loopLayout(width, LOOP.stages.length);
    expect(l.size).toBeLessThanOrEqual(Math.max(280, width));
    expect(l.points).toHaveLength(LOOP.stages.length);
    /* the first step is at the top, and the loop runs clockwise */
    expect(l.points[0]!.x).toBeCloseTo(l.cx);
    expect(l.points[0]!.y).toBeCloseTo(l.cy - l.radius);
    expect(l.points[1]!.x).toBeGreaterThan(l.cx);
    for (const point of l.points) {
      expect(point.x - l.node / 2).toBeGreaterThanOrEqual(0);
      expect(point.x + l.node / 2).toBeLessThanOrEqual(l.size);
      expect(point.y - l.node / 2).toBeGreaterThanOrEqual(0);
      expect(point.y + l.node / 2 + 20).toBeLessThanOrEqual(l.height);
    }
    /* Polvo fits in the middle with room to spare */
    expect(l.polvo).toBeLessThan(2 * l.radius - l.node - 40);
  });
});
