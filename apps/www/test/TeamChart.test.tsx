// The team chart in the first fold's Overview: its drawing.
import { PolvoMotion } from "@polvo/ui";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DEMO_STEPS, OFFICE } from "../src/content";
import { TeamChart } from "../src/demo/TeamChart";
import { agentSentence, officeCount } from "../src/demo/team-model";
import { demoView, officeView } from "../src/demo/view";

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

  it("shows each state on the character and in one word under its name", () => {
    const { chart } = draw("ask");
    const agent = (who: string) => chart.querySelector<HTMLElement>(`[data-agent="${who}"]`)!;
    expect(agent("polvo").querySelector(".polvo-status")).toHaveAttribute("data-tone", "needs");
    expect(agent("polvo")).toHaveTextContent(OFFICE.words.needs);
    expect(agent("polvo").querySelector(".polvo-agent-character")).toHaveAttribute(
      "data-expression",
      "needs",
    );
    expect(agent("pixel").querySelector(".polvo-status")).toHaveAttribute("data-tone", "working");
    expect(agent("pixel")).toHaveTextContent("for Ori");
    expect(agent("pixel").querySelector(".polvo-agent-character")).toHaveAttribute(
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
