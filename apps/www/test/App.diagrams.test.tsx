// The landing page's diagrams, phone and connections, played on a fake clock.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { App } from "../src/App";
import * as content from "../src/content";

import { advance, fakeClock, playUntil, scene } from "./scenes";

describe("the diagrams", () => {
  it("draws the team as an org picture: you, Ori, and a curve to each agent", () => {
    const { container } = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: content.CONTROLS.pause }));
    const org = scene(container, ".org-fig");
    const o = within(org);
    expect(org.dataset.step).toBe("still");
    expect(o.getByText(content.TEAM.you)).toBeInTheDocument();
    expect(o.getByText(content.TEAM.lead)).toBeInTheDocument();
    const agents = [...org.querySelectorAll<HTMLElement>("[data-agent]")];
    expect(agents.map((a) => a.dataset.agent)).toEqual(content.TEAM.agents.map((a) => a.id));
    for (const agent of content.TEAM.agents) {
      expect(o.getByText(agent.name)).toBeInTheDocument();
      expect(o.getByText(agent.role)).toBeInTheDocument();
    }
    expect(org.querySelectorAll(".org__curve")).toHaveLength(content.TEAM.agents.length);
    expect(org.querySelectorAll(".org__owner")).toHaveLength(1);
    /* printed on the page: characters, names and lines, no boxes; still when motion is off */
    expect(org.querySelectorAll("svg.polvo-character")).toHaveLength(5);
    expect(org.querySelector(".packet, .is-busy")).toBeNull();
    /* the old grid of agents is gone */
    expect(container.querySelector(".team__list")).toBeNull();
  });

  it("sends work down the curves and brings results back up", () => {
    fakeClock();
    const { container } = render(<App />);
    const org = scene(container, ".org-fig");
    const state = (id: string) => scene(org, `[data-agent="${id}"]`).dataset.state;

    playUntil(org, "ask");
    expect(org.querySelectorAll(".packet")).toHaveLength(1);

    playUntil(org, "handoff");
    expect(org.querySelectorAll(".packet:not(.packet--up)")).toHaveLength(2);
    expect(org.querySelectorAll(".org__curve.is-busy")).toHaveLength(2);
    expect([state("scout"), state("pixel"), state("quill"), state("juno")]).toEqual([
      "working",
      "working",
      "idle",
      "idle",
    ]);

    playUntil(org, "work");
    expect(org.querySelector(".packet")).toBeNull();
    expect(scene(org, '[data-agent="scout"] .polvo-agent-character')).toHaveAttribute(
      "data-expression",
      "working",
    );

    playUntil(org, "report");
    expect(org.querySelectorAll(".packet--up")).toHaveLength(2);
    expect([state("scout"), state("pixel")]).toEqual(["done", "done"]);

    playUntil(org, "answer");
    expect(org.querySelectorAll(".packet--up")).toHaveLength(1);

    /* the next pass hands the work to other agents */
    playUntil(org, "rest");
    playUntil(org, "handoff");
    expect([state("scout"), state("pixel"), state("quill"), state("juno")]).toEqual([
      "idle",
      "idle",
      "working",
      "working",
    ]);
  });

  it("hands an issue from planning to coding to review and stops for approval", () => {
    fakeClock();
    const { container } = render(<App />);
    const board = scene(container, "#board");
    const task = scene(board, '[data-ticket="128"]');
    for (const [i, owner] of content.BOARD.owners.entries()) {
      expect(task).toHaveTextContent(owner);
      expect(task).toHaveAttribute("data-lane", String(Math.min(i, 3)));
      if (i < 3) advance(4);
      if (i === 3) {
        advance(30);
        fireEvent.click(within(board).getByRole("button", { name: "Approve ENG-128" }));
      }
    }
    expect(task).toHaveTextContent("Approved");
    fireEvent.click(within(board).getByRole("button", { name: "Replay" }));
    expect(task).toHaveAttribute("data-lane", "0");
  });
  it("lets you step through the board with motion paused", () => {
    fakeClock();
    const { container } = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: content.CONTROLS.pause }));
    const board = scene(container, "#board");
    advance(15);
    fireEvent.click(within(board).getByRole("button", { name: "Assign issue" }));
    expect(scene(board, '[data-ticket="128"]')).toHaveTextContent("Ayan");
  });
});

describe("phone and connections", () => {
  it("shows a Slack post going out from a phone only after it is allowed", () => {
    fakeClock();
    const { container } = render(<App />);
    const phone = scene(container, '[data-mock="phone"]');
    const p = within(phone);
    const m = content.PHONE.mock;
    const step = () => scene(phone, ".m-sub").textContent;

    for (let tick = 0; tick < 200 && !p.queryByTestId("phone-approval"); tick++) advance(0.1);
    const card = p.getByTestId("phone-approval");
    expect(card.querySelector("svg.polvo-character, svg.polvo-icon")).toBeNull();
    expect(within(card).getByText(m.approval.action)).toBeInTheDocument();
    expect(within(card).getByText(m.approval.message)).toBeInTheDocument();
    expect(within(card).getByText("#studio")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: m.approval.allow })).toHaveClass(
      "polvo-button--primary",
    );
    expect(step()).toBe(m.needs);
    expect(p.queryByText(m.posted)).toBeNull();

    for (let tick = 0; tick < 200 && !p.queryByText(m.posted); tick++) advance(0.1);
    expect(p.getByText(m.posted)).toBeInTheDocument();
    expect(p.getByText(m.approval.yes)).toBeInTheDocument();
    expect(p.queryByTestId("phone-approval")).toBeNull();
    /* an installed web app has no address bar */
    expect(phone.textContent).not.toMatch(/https?:|polvo\.work/);
  });

  it("lists what you can add in three kinds, with Google Workspace the one marked Soon", () => {
    const { container } = render(<App />);
    const c = content.CONNECTIONS;
    const market = scene(container, ".market");
    const list = (kind: string) => scene(market, `.market__list[data-kind="${kind}"]`);
    const rows = (kind: string) => [...list(kind).querySelectorAll<HTMLElement>(".conn")];

    expect(rows("apps").map((r) => r.dataset.connection)).toEqual([
      "slack",
      "google",
      "search",
      "github",
      "program",
      "research",
    ]);
    expect(rows("agents")).toHaveLength(c.agents.length);
    expect(rows("skills")).toHaveLength(c.skills.length);
    for (const row of [...rows("apps"), ...rows("agents"), ...rows("skills")]) {
      expect(row.querySelector("svg")).not.toBeNull();
      const soon = row.dataset.connection === "google";
      expect(row.classList.contains("is-soon")).toBe(soon);
      expect(within(row).queryByText(c.soon) !== null).toBe(soon);
    }

    /* one kind shows at a time; the others stay in place, out of reach */
    expect(list("apps")).not.toHaveAttribute("inert");
    expect(list("agents")).toHaveAttribute("inert");
    fireEvent.click(within(market).getByRole("radio", { name: /^Agents/ }));
    expect(list("apps")).toHaveAttribute("inert");
    expect(list("agents")).not.toHaveAttribute("inert");
    expect(within(list("agents")).getByText("Ayan")).toBeInTheDocument();
    fireEvent.click(within(market).getByRole("radio", { name: /^Skills/ }));
    expect(list("skills")).not.toHaveAttribute("inert");
    expect(within(list("skills")).getByText(c.skillsMore)).toBeInTheDocument();
  });
});
