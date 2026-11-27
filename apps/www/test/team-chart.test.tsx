// The team chart in the first fold's Overview: its data, its layout and its drawing.
import { PolvoMotion } from "@polvo/ui";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DEMO_STEPS, OFFICE } from "../src/content";
import { TeamChart } from "../src/demo/team-chart";
import {
  CHART_MIN,
  CHART_WIDE,
  agentSentence,
  agentWord,
  chartLayout,
  chartRows,
  folderSentence,
  officeCount,
  reachSentence,
  type ChartSpot,
} from "../src/demo/team-model";
import { demoPlace, demoView, officeTiers, officeView, type OfficeView } from "../src/demo/view";

const state = (view: OfficeView, who: string) => view.agents.find((a) => a.who === who)!.state;

describe("the team, as the job stands", () => {
  it("has one thing waiting on you at the approval, and Pixel at work", () => {
    const view = officeView(demoView("ask"));
    expect(view.asks.map((ask) => ask.who)).toEqual(["polvo"]);
    expect(state(view, "polvo")).toBe("needs");
    expect(state(view, "pixel")).toBe("working");
    expect(state(view, "scout")).toBe("done");
  });

  it("has nothing waiting once the job is done, or before it starts", () => {
    expect(officeView(demoView("result")).asks).toEqual([]);
    const rest = officeView(demoView("rest"));
    expect(rest.asks).toEqual([]);
    expect(rest.agents.every((agent) => agent.state === "idle")).toBe(true);
    expect(rest.lines.every((line) => !line.inUse)).toBe(true);
  });

  it("says who a working agent works for, at every step", () => {
    for (const step of DEMO_STEPS) {
      const view = officeView(demoView(step.id));
      for (const agent of view.agents) {
        if (agent.state === "working" && agent.who !== "polvo") {
          expect(agent.forWhom, `${agent.who} at ${step.id}`).not.toBeNull();
          expect(view.lines.find((l) => l.to === agent.who)!.inUse).toBe(true);
        }
      }
    }
  });

  it("has Pixel hand the words to Quill once Scout is back", () => {
    const view = officeView(demoView("scout"));
    const quill = view.agents.find((a) => a.who === "quill")!;
    expect(quill).toMatchObject({ state: "working", forWhom: "pixel" });
    expect(view.lines.find((l) => l.to === "quill")!.inUse).toBe(true);
    expect(view.lines.find((l) => l.to === "scout")!.inUse).toBe(false);
  });

  it("puts the lead on top, the agents it asks under it, and their helper under them", () => {
    const view = officeView(demoView("rest"));
    expect(Object.fromEntries(officeTiers(view.lines))).toEqual({
      polvo: 1,
      scout: 2,
      pixel: 2,
      juno: 2,
      quill: 3,
    });
    expect(chartRows(view)).toEqual([["polvo"], ["scout", "pixel", "juno"], ["quill"]]);
  });

  it("opens on the overview, and comes back to it while the team works", () => {
    const open = DEMO_STEPS.filter((step) => demoPlace(step.id) === "overview").map((s) => s.id);
    expect(open).toEqual(["rest", "handoff", "scout"]);
  });

  it("says each thing in one sentence", () => {
    const view = officeView(demoView("ask"));
    const pixel = view.agents.find((a) => a.who === "pixel")!;
    expect(agentSentence(pixel, view)).toBe(
      "Pixel, pages. Working in studio-site for Polvo: Build a one-page price comparison. Polvo asks Pixel; Pixel can ask Quill.",
    );
    expect(
      agentSentence(
        view.agents.find((a) => a.who === "scout")!,
        view,
      ),
    ).toContain(OFFICE.words.scratch);
    expect(folderSentence("studio-site", view)).toBe(
      "Folder studio-site. Working here now: Pixel. Pixel, Quill and Polvo can use it.",
    );
    expect(reachSentence("skills", view)).toBe(
      "Skills: Build a page, Research brief, Write in the house voice. Scout, Pixel and Quill can use them.",
    );
  });

  it("puts one word under a name: who the work is for, your turn, or nothing", () => {
    const word = (step: Parameters<typeof demoView>[0], who: string) => {
      const view = officeView(demoView(step));
      return agentWord(
        view.agents.find((a) => a.who === who)!,
        view,
      );
    };
    expect(word("rest", "polvo")).toBeNull();
    expect(word("handoff", "polvo")).toEqual({ text: "Working", tone: "working" });
    expect(word("handoff", "scout")).toEqual({ text: "for Polvo", tone: "working" });
    expect(word("scout", "quill")).toEqual({ text: "for Pixel", tone: "working" });
    expect(word("ask", "polvo")).toEqual({ text: "Needs you", tone: "needs" });
    expect(word("ask", "scout")).toEqual({ text: "Done", tone: "quiet" });
    expect(word("ask", "juno")).toBeNull();
  });
});

const box = (s: ChartSpot) => ({ x: s.x - s.width / 2, y: s.y, w: s.width, h: s.height });
type Box = ReturnType<typeof box>;
const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h && b.y < a.y + a.h;

/* the hero's pane at desktop, tablet and phone widths, tall and short */
const PANES = [
  [200, 420],
  [221, 640],
  [274, 480],
  [296, 700],
  [339, 560],
  [430, 440],
  [559, 536],
  [560, 480],
  [651, 536],
  [678, 536],
  [900, 536],
  [1040, 900],
] as const;

describe("the chart's layout", () => {
  const view = officeView(demoView("scout"));

  it("is full size from 560px and compact under it", () => {
    expect(chartLayout(view, { width: CHART_WIDE, height: 600 }).compact).toBe(false);
    expect(chartLayout(view, { width: CHART_WIDE - 1, height: 600 }).compact).toBe(true);
  });

  it.each(PANES)("fits a %i by %i pane, with everyone apart", (width, height) => {
    const l = chartLayout(view, { width, height });
    const spots = Object.values(l.spots);
    expect(spots).toHaveLength(5);
    /* never wider or taller than the pane: nothing to scroll, nothing cut */
    expect(l.width).toBe(width);
    expect(l.height).toBeLessThanOrEqual(height);
    for (const a of spots) {
      const b = box(a);
      expect(b.x, a.who).toBeGreaterThanOrEqual(-0.01);
      expect(b.x + b.w, a.who).toBeLessThanOrEqual(width + 0.01);
      expect(b.y, a.who).toBeGreaterThan(l.lineTop);
      expect(b.y + b.h, a.who).toBeLessThanOrEqual(l.height);
      /* the octopus fits its place, and is big enough to read */
      expect(a.size, a.who).toBeLessThanOrEqual(a.width);
      expect(a.size, a.who).toBeGreaterThanOrEqual(20);
      for (const other of spots) {
        if (a.who < other.who) expect(overlap(b, box(other)), `${a.who}/${other.who}`).toBe(false);
      }
    }
    /* you, then the lead in the middle, large; rank reads top down */
    const { polvo, scout, pixel, juno, quill } = l.spots;
    expect(polvo.lead).toBe(true);
    expect(polvo.x).toBe(l.cx);
    expect(polvo.size).toBeGreaterThan(pixel.size);
    expect(scout.x).toBeLessThan(pixel.x);
    expect(pixel.x).toBeLessThan(juno.x);
    expect(quill.x).toBe(pixel.x);
    /* every line runs down, with room to curve */
    expect(pixel.y - polvo.out).toBeGreaterThanOrEqual(24);
    expect(quill.y - pixel.out).toBeGreaterThanOrEqual(24);
  });

  it("gives a wide enough place for every name and status word", () => {
    for (const [width, height] of PANES) {
      const l = chartLayout(view, { width, height });
      for (const spot of Object.values(l.spots)) {
        /* the longest thing under an octopus is "FOR POLVO" or "NEEDS YOU" in the label's mono */
        expect(spot.width, `${spot.who} at ${width}`).toBeGreaterThanOrEqual(66);
      }
    }
  });

  it("depends on the pane alone: the same pane gives the same chart, whatever the state", () => {
    for (const [width, height] of PANES) {
      const places = DEMO_STEPS.map(({ id }) => {
        const l = chartLayout(officeView(demoView(id)), { width, height });
        return JSON.stringify([
          l.height,
          Object.values(l.spots).map((s) => [s.x, s.y, s.size, s.width, s.height]),
        ]);
      });
      expect(new Set(places).size, `${width}x${height}`).toBe(1);
    }
  });

  it("shortens the lines first, then the octopuses, and never the words", () => {
    const roomy = chartLayout(view, { width: 678, height: 900 });
    const tight = chartLayout(view, { width: 678, height: 536 });
    const short = chartLayout(view, { width: 678, height: CHART_MIN.wide });
    expect(roomy.spots.polvo.size).toBe(132);
    expect(roomy.height).toBeLessThan(900);
    expect(tight.spots.polvo.size).toBeLessThan(132);
    expect(short.spots.polvo.size).toBeLessThan(tight.spots.polvo.size);
    const wordsOf = (l: typeof roomy) => l.spots.pixel.height - l.spots.pixel.size;
    expect(wordsOf(short)).toBe(wordsOf(roomy));
    expect(short.height).toBeLessThanOrEqual(CHART_MIN.wide);
    expect(chartLayout(view, { width: 339, height: CHART_MIN.compact }).height).toBeLessThanOrEqual(
      CHART_MIN.compact,
    );
  });

  it("starts an agent's lines closer to its name while it has no status word", () => {
    const withWord = chartLayout(view, { width: 678, height: 536 });
    const without = chartLayout(view, { width: 678, height: 536 }, () => false);
    expect(without.spots.polvo.out).toBeLessThan(withWord.spots.polvo.out);
    expect(without.spots.pixel.y).toBe(withWord.spots.pixel.y);
  });
});

describe("the chart", () => {
  const draw = (step: Parameters<typeof demoView>[0], props: { paused?: boolean } = {}) => {
    const onOpen = vi.fn();
    const view = officeView(demoView(step));
    const utils = render(<TeamChart view={view} onOpen={onOpen} {...props} />);
    return { ...utils, view, onOpen, chart: screen.getByRole("group", { name: OFFICE.label }) };
  };

  it("draws you, a dotted line to the lead, and a curve for each agent that can be asked", () => {
    const { chart } = draw("rest");
    expect(within(chart).getByText(OFFICE.you)).toBeInTheDocument();
    expect(chart.querySelectorAll(".org__owner")).toHaveLength(1);
    expect(chart.querySelectorAll(".org__curve")).toHaveLength(OFFICE.edges.length);
    expect(chart.querySelectorAll(".org__curve.is-busy")).toHaveLength(0);
    expect(within(chart).getAllByRole("button")).toHaveLength(5);
    /* at rest nobody has a status word */
    expect(chart.querySelectorAll(".polvo-status")).toHaveLength(0);
  });

  it("names every agent as a button that says what it is doing", () => {
    const { chart, view } = draw("scout");
    for (const agent of view.agents) {
      const button = within(chart).getByRole("button", { name: agentSentence(agent, view) });
      expect(button).toHaveAttribute("data-agent", agent.who);
      expect(button).toHaveAttribute("data-state", agent.state);
      expect(button).toHaveTextContent(agent.name);
    }
  });

  it("shows each state on the octopus and in one word under its name", () => {
    const { chart } = draw("ask");
    const agent = (who: string) => chart.querySelector<HTMLElement>(`[data-agent="${who}"]`)!;
    expect(agent("polvo").querySelector(".polvo-status")).toHaveAttribute("data-tone", "needs");
    expect(agent("polvo")).toHaveTextContent(OFFICE.words.needs);
    expect(agent("polvo").querySelector(".polvo-character")).toHaveAttribute(
      "data-expression",
      "needs",
    );
    expect(agent("pixel").querySelector(".polvo-status")).toHaveAttribute("data-tone", "working");
    expect(agent("pixel")).toHaveTextContent("for Polvo");
    expect(agent("pixel").querySelector(".polvo-character")).toHaveAttribute(
      "data-expression",
      "working",
    );
    expect(agent("scout")).toHaveTextContent(OFFICE.words.done);
    expect(agent("juno").querySelector(".polvo-status")).toBeNull();
  });

  it("lights the lines with work on them, and sends a packet down each", () => {
    const { chart } = draw("scout");
    const busy = [...chart.querySelectorAll(".org__curve.is-busy")].map((p) =>
      p.getAttribute("data-line"),
    );
    expect(busy.sort()).toEqual(["pixel-quill", "polvo-pixel"]);
    expect(chart.querySelectorAll(".packet")).toHaveLength(2);
  });

  it("sends nothing travelling when it is off screen, or when motion is off", () => {
    const paused = draw("scout", { paused: true });
    expect(paused.chart.querySelectorAll(".packet")).toHaveLength(0);
    /* the thick lines stay: the picture still says where the work is */
    expect(paused.chart.querySelectorAll(".org__curve.is-busy")).toHaveLength(2);
    paused.unmount();

    const view = officeView(demoView("scout"));
    render(
      <PolvoMotion motion={false}>
        <TeamChart view={view} onOpen={() => {}} />
      </PolvoMotion>,
    );
    const still = screen.getByRole("group", { name: OFFICE.label });
    expect(still.querySelectorAll(".packet")).toHaveLength(0);
    expect(still.querySelectorAll(".org__curve.is-busy")).toHaveLength(2);
  });

  it("opens an agent's chat on a press", () => {
    const { chart, onOpen } = draw("handoff");
    fireEvent.click(chart.querySelector('[data-agent="quill"]')!);
    expect(onOpen).toHaveBeenCalledWith("quill");
    fireEvent.click(chart.querySelector('[data-agent="polvo"]')!);
    expect(onOpen).toHaveBeenLastCalledWith("polvo");
  });

  it("thickens the lines of the agent under the pointer or the keyboard", () => {
    const { chart } = draw("rest");
    const lit = () =>
      [...chart.querySelectorAll("[data-lit]")].map((p) => p.getAttribute("data-line")).sort();
    fireEvent.pointerEnter(chart.querySelector('[data-agent="pixel"]')!);
    expect(lit()).toEqual(["pixel-quill", "polvo-pixel"]);
    fireEvent.pointerLeave(chart.querySelector('[data-agent="pixel"]')!);
    expect(lit()).toEqual([]);
    fireEvent.focus(chart.querySelector('[data-agent="quill"]')!);
    expect(lit()).toEqual(["pixel-quill"]);
  });

  it("counts in the header exactly the octopuses the chart draws, the lead among them", () => {
    for (const { id } of DEMO_STEPS) {
      const view = officeView(demoView(id));
      const { container, unmount } = render(<TeamChart view={view} onOpen={() => {}} />);
      const count = officeCount(view);
      expect(count.of, id).toBe(container.querySelectorAll("[data-agent]").length);
      expect(count.working, id).toBe(
        container.querySelectorAll('[data-agent][data-state="working"]').length,
      );
      unmount();
    }
    expect(officeCount(officeView(demoView("scout")))).toEqual({ working: 3, of: 5 });
  });
});
