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

  it("is yours once you press something: the job stops at the approval, and the places open", () => {
    fakeClock();
    const { container } = render(<App />);
    const demo = scene(container, '[data-mock="demo"]');
    const d = within(demo);
    const places = within(d.getByRole("navigation", { name: content.PLACES_LABEL }));
    /* every place of the app is in the strip, by name */
    for (const place of content.PLACES) {
      expect(places.getByRole("button", { name: place.label })).toBeInTheDocument();
    }
    expect(places.getByRole("button", { name: "Chats" })).toHaveAttribute("aria-current", "page");

    playUntil(demo, "plan");
    fireEvent.click(places.getByRole("button", { name: "Overview" }));
    expect(demo.dataset.step).toBe("ask");
    /* the script no longer moves it */
    advance(30);
    expect(demo.dataset.step).toBe("ask");
    expect(d.getByText(content.DEMO.taken)).toBeInTheDocument();

    /* the overview says what waits on you and who is working */
    const overview = within(d.getByTestId("demo-overview"));
    expect(overview.getByText(content.DEMO.approval.action)).toBeInTheDocument();
    expect(overview.getByText(content.OVERVIEW.words.working)).toBeInTheDocument();
    expect(d.getByText(`2 of ${content.OVERVIEW.slots} running`)).toBeInTheDocument();
    /* while you are elsewhere, Chats says something waits */
    expect(places.getByRole("button", { name: /^Chats, 1 waiting for you$/ })).toBeInTheDocument();

    /* a row opens that agent's chat */
    fireEvent.click(overview.getByRole("button", { name: /Publish page/ }));
    fireEvent.click(d.getByRole("button", { name: content.DEMO.approval.allow }));
    expect(demo.dataset.step).toBe("result");
    expect(d.getByText(content.DEMO.receipt)).toBeInTheDocument();
    fireEvent.click(places.getByRole("button", { name: "Overview" }));
    expect(d.getByText(content.OVERVIEW.nothing)).toBeInTheDocument();

    /* and the script takes it back */
    fireEvent.click(d.getByRole("button", { name: content.DEMO.replay }));
    expect(demo.dataset.step).toBe("plan");
    playUntil(demo, "handoff");
  });

  it("opens each agent's chat, with a diagram you can read as code and the files handed over", () => {
    const { container } = render(<App />);
    const demo = scene(container, '[data-mock="demo"]');
    const d = within(demo);
    for (const who of ["scout", "pixel", "quill", "juno"] as const) {
      fireEvent.click(demo.querySelector<HTMLElement>(`[data-chat="${who}"] button`)!);
      expect(demo.querySelector(`[data-chat="${who}"]`)).toHaveAttribute("data-selected");
      expect(d.getByText(content.TALKS[who].lines.at(-1)!.text)).toBeInTheDocument();
      expect(d.getByPlaceholderText(content.TALKS[who].composer)).toBeInTheDocument();
    }
    /* Juno is open */
    const plan = content.TALKS.juno;
    expect(d.getByRole("img", { name: plan.diagram!.label })).toBeInTheDocument();
    fireEvent.click(d.getByRole("radio", { name: content.TALK_WORDS.code }));
    expect(demo.querySelector(".diagram__code")!.textContent).toBe(plan.diagram!.code);
    expect(d.getByText(plan.files![0]!.name)).toBeInTheDocument();
  });

  it("says no when you say no: nothing is published", () => {
    const { container } = render(<App />);
    const demo = scene(container, '[data-mock="demo"]');
    const d = within(demo);
    fireEvent.pointerDown(demo.querySelector(".demo__app")!);
    fireEvent.click(d.getByRole("button", { name: content.DEMO.approval.deny }));
    expect(d.getByText(content.DEMO.approval.no)).toBeInTheDocument();
    expect(d.getByText(content.DEMO.pixel.stopped)).toBeInTheDocument();
    expect(d.queryByText(content.DEMO.pixel.done)).toBeNull();
    expect(d.queryByText(content.DEMO.receipt)).toBeNull();
  });

  it("marks the usage rings as not there yet", () => {
    const { container } = render(<App />);
    const demo = scene(container, '[data-mock="demo"]');
    const rings = within(demo).getAllByRole("meter");
    expect(rings).toHaveLength(content.USAGE.items.length);
    for (const ring of rings) expect(ring.getAttribute("aria-label")).toContain(content.USAGE.soon);
    expect(content.DEMO.caption).toContain("not in the app yet");
  });
});
