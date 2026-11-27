import { describe, expect, it } from "vitest";

import { DEMO_STEPS } from "../src/content";
import { demoView } from "../src/demo/view";
import { scriptSeconds } from "../src/lib/script";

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
