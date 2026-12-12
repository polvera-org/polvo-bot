// The landing page's diagrams, phone and connections, played on a fake clock.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { App } from "../src/App";
import * as content from "../src/content";

import { advance, fakeClock, scene } from "./scenes";

describe("the diagrams", () => {
  it("turns five unassigned issues into a review queue without automatic approvals", () => {
    fakeClock();
    const { container } = render(<App />);
    const board = scene(container, "#board");
    const counts = () =>
      [...board.querySelectorAll(".lane span")].map((count) => Number(count.textContent));
    const task = scene(board, '[data-ticket="125"]');
    expect(counts()).toEqual([5, 2, 1, 0]);
    expect(within(board).getAllByText("Unassigned")).toHaveLength(5);
    expect(task).toHaveTextContent("Unassigned");
    advance(3);
    expect(task).toHaveTextContent("Pixel");
    expect(task).toHaveAttribute("data-lane", "1");
    advance(3);
    advance(3);
    expect(task).toHaveTextContent("Vero");
    expect(task).toHaveAttribute("data-lane", "2");
    advance(3);
    expect(task).toHaveAttribute("data-lane", "3");
    expect(task).toHaveTextContent("You");
    expect(task.querySelector(".you-dot")).toBeInTheDocument();
    advance(3);
    expect(counts()).toEqual([0, 1, 2, 5]);
    expect(board.querySelectorAll('.ticket[data-lane="3"]')).toHaveLength(5);
    advance(3);
    expect(counts()).toEqual([5, 1, 2, 5]);
    for (let i = 0; i < 24; i++) advance(3);
    expect(counts()).toEqual([5, 1, 2, 25]);
    expect(board.querySelectorAll(".ticket")).toHaveLength(13);
    expect(board.querySelector("[data-approved]")).toBeNull();
    for (let id = 122; id < 128; id++) {
      const card = scene(board, "[data-current]");
      expect(card).toHaveTextContent(`ENG-${id}`);
      fireEvent.click(within(board).getByRole("button", { name: `Approve ENG-${id}` }));
      expect(card).toHaveTextContent("Approved");
      expect(card.style.getPropertyValue("--row")).toBe("4");
    }
    expect(scene(board, "[data-current]")).toHaveTextContent("ENG-128");
    expect(scene(board, "[data-current]")).toHaveTextContent("18 tests passed");
  });

  it("lets you empty and refill the queue with motion paused", () => {
    fakeClock();
    const { container } = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: content.CONTROLS.pause }));
    const board = scene(container, "#board");
    const button = (name: string) => within(board).getByRole("button", { name });
    advance(15);
    expect(button(content.BOARD.empty)).toBeDisabled();
    fireEvent.click(button(content.BOARD.next));
    fireEvent.click(button("Approve ENG-122"));
    expect(button(content.BOARD.empty)).toBeDisabled();
    fireEvent.click(button(content.BOARD.next));
    expect(button("Approve ENG-123")).toBeEnabled();
    expect(scene(board, '[data-ticket="126"]')).toHaveTextContent("Ayan");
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
    expect(within(card).getByText("#releases")).toBeInTheDocument();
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
