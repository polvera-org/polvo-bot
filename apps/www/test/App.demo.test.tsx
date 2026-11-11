// The landing page's first-fold demo, played on a fake clock.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { App } from "../src/App";
import * as content from "../src/content";

import { SCENES, advance, fakeClock, playUntil, scene } from "./scenes";

describe("the first-fold demo", SCENES, () => {
  it("plays one whole job, from the first message to the result, and starts over", () => {
    fakeClock();
    const { container } = render(<App />);
    const demo = scene(container, '[data-mock="demo"]');
    const d = within(demo);
    expect(demo.dataset.step).toBe("rest");
    expect(d.queryByText(content.DEMO.you)).toBeNull();

    /* you type the request */
    playUntil(demo, "typing");
    advance(1.2);
    const typed = d.getByPlaceholderText<HTMLInputElement>(content.DEMO.composer).value;
    expect(typed.length).toBeGreaterThan(5);
    expect(content.DEMO.you.startsWith(typed)).toBe(true);

    /* watch the rest of the loop, a tenth of a second at a time */
    const seen: string[] = [];
    for (let tick = 0; tick < 400; tick++) {
      const step = demo.dataset.step!;
      if (seen.at(-1) !== step) seen.push(step);
      if (step === "rest") break;
      advance(0.1);
    }
    expect(seen).toEqual([...content.DEMO_STEPS.map((s) => s.id).slice(1), "rest"]);
  });

  it("is never stuck on thinking", () => {
    fakeClock();
    const { container } = render(<App />);
    const demo = scene(container, '[data-mock="demo"]');
    playUntil(demo, "sent");
    expect(within(demo).getAllByText(content.DEMO.thinking).length).toBeGreaterThan(0);
    let ticks = 0;
    while (demo.dataset.step === "sent" && ticks < 100) {
      advance(0.1);
      ticks++;
    }
    expect(ticks).toBeLessThanOrEqual(12);
    expect(within(demo).queryByText(content.DEMO.thinking)).toBeNull();
    expect(within(demo).getByText(content.DEMO.plan)).toBeInTheDocument();
  });

  it("shows the hand-offs, one approval without a mascot, and a result with what it took", () => {
    fakeClock();
    const { container } = render(<App />);
    const demo = scene(container, '[data-mock="demo"]');
    const d = within(demo);

    playUntil(demo, "handoff");
    expect(d.getByText(content.DEMO.scout.title)).toBeInTheDocument();
    expect(d.getByText(content.DEMO.pixel.title)).toBeInTheDocument();
    expect(d.getAllByText(content.DEMO.scout.workingLine)).toHaveLength(2);
    /* the chat list shows who is busy */
    expect(d.getAllByText(content.DEMO.working)).toHaveLength(2);

    playUntil(demo, "ask");
    const card = d.getByTestId("demo-approval");
    expect(card.querySelector("svg.polvo-character, svg.polvo-icon")).toBeNull();
    expect(within(card).getByText(content.DEMO.approval.summary)).toBeInTheDocument();
    const allow = within(card).getByRole("button", { name: content.DEMO.approval.allow });
    expect(allow).toHaveClass("polvo-button--primary");
    expect(allow).not.toHaveClass("polvo-button--sky");
    expect(allow).not.toHaveClass("is-pressed");
    /* nothing is published while it waits */
    expect(d.queryByText(content.DEMO.pixel.done)).toBeNull();

    playUntil(demo, "tap");
    expect(d.getByRole("button", { name: content.DEMO.approval.allow })).toHaveClass("is-pressed");

    playUntil(demo, "allowed");
    expect(d.queryByTestId("demo-approval")).toBeNull();
    expect(d.getByText(content.DEMO.approval.yes)).toBeInTheDocument();
    expect(d.getAllByText(content.DEMO.pixel.done).length).toBeGreaterThan(0);

    playUntil(demo, "result");
    expect(d.getAllByText(content.DEMO.answer).length).toBeGreaterThan(0);
    expect(d.getByText(content.DEMO.receipt)).toBeInTheDocument();
    expect(d.getByText(content.DEMO.cost)).toBeInTheDocument();
  });

  it("is one still picture of the finished job when motion is off", () => {
    const { container } = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: content.CONTROLS.pause }));
    const demo = scene(container, '[data-mock="demo"]');
    expect(demo.dataset.step).toBe("result");
    const d = within(demo);
    expect(d.getByText(content.DEMO.you)).toBeInTheDocument();
    expect(d.getByText(content.DEMO.plan)).toBeInTheDocument();
    expect(d.getByText(content.DEMO.approval.yes)).toBeInTheDocument();
    expect(d.getByText(content.DEMO.receipt)).toBeInTheDocument();
    expect(d.queryByText(content.DEMO.thinking)).toBeNull();
    expect(demo.querySelectorAll(".beats .is-past")).toHaveLength(content.DEMO.beats.length);
  });
});
