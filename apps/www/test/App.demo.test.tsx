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
    /* it opens on the office: the strip says so, and nothing waits on you */
    const place = () =>
      demo.querySelector('.strip [aria-current="page"]')!.getAttribute("data-place");
    expect(place()).toBe("overview");
    expect(d.getByRole("group", { name: content.OFFICE.label })).toBeInTheDocument();
    expect(d.getByText(content.OVERVIEW.nothing)).toBeInTheDocument();

    /* you type the request, in the chat with Polvo */
    playUntil(demo, "typing");
    expect(place()).toBe("chats");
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

    /* the team works: watched in the office */
    playUntil(demo, "handoff");
    const office = d.getByRole("group", { name: content.OFFICE.label });
    expect(demo.querySelector('.strip [aria-current="page"]')).toHaveAttribute(
      "data-place",
      "overview",
    );
    expect(office.querySelectorAll('[data-state="working"]')).toHaveLength(3);
    /* each of them wears the last step of its run */
    expect(office.querySelectorAll(".office__step")).toHaveLength(3);
    /* the chat list shows who is busy */
    expect(d.getAllByText(content.DEMO.working)).toHaveLength(2);
    playUntil(demo, "scout");
    expect(office.querySelector('[data-agent="quill"]')).toHaveAttribute("data-state", "working");
    expect(office.querySelector('[data-agent="scout"]')).toHaveAttribute("data-state", "done");

    /* back in the chat when you are asked: the hand-offs are printed there */
    playUntil(demo, "ask");
    expect(d.getByText(content.DEMO.scout.title)).toBeInTheDocument();
    expect(d.getByText(content.DEMO.pixel.title)).toBeInTheDocument();
    expect(d.getByText(content.DEMO.pixel.workingLine)).toBeInTheDocument();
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
    /* it opens on the office */
    expect(places.getByRole("button", { name: "Overview" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    playUntil(demo, "plan");
    fireEvent.click(places.getByRole("button", { name: "Overview" }));
    expect(demo.dataset.step).toBe("ask");
    /* the script no longer moves it */
    advance(30);
    expect(demo.dataset.step).toBe("ask");
    expect(d.getByText(content.DEMO.taken)).toBeInTheDocument();

    /* the office says what waits on you, on a buoy at the surface, and who is working */
    const overview = within(d.getByTestId("demo-overview"));
    const chip = overview.getByRole("button", { name: /^Polvo needs your OK: Publish page/ });
    expect(chip).toHaveTextContent(content.DEMO.approval.action);
    expect(
      overview.getByTestId("demo-office").querySelector('[data-screen="working"]'),
    ).not.toBeNull();
    /* the header counts the octopuses the picture draws: Pixel works, Polvo waits on you */
    const office = overview.getByTestId("demo-office");
    expect(office.querySelectorAll("[data-agent]")).toHaveLength(5);
    expect(office.querySelectorAll('[data-agent][data-state="working"]')).toHaveLength(1);
    expect(d.getByText(`1 of 5 ${content.OVERVIEW.working}`)).toBeInTheDocument();
    /* while you are elsewhere, Chats says something waits */
    expect(places.getByRole("button", { name: /^Chats, 1 waiting for you$/ })).toBeInTheDocument();

    /* the same facts as a list, one press away */
    fireEvent.click(d.getByRole("radio", { name: content.OFFICE.list }));
    const list = within(d.getByTestId("demo-overview"));
    expect(list.getByText(content.OVERVIEW.waiting)).toBeInTheDocument();
    expect(list.getByText(content.OFFICE.words.folders)).toBeInTheDocument();
    expect(list.getByText(content.OFFICE.words.reach)).toBeInTheDocument();
    expect(list.getByText("studio-site")).toBeInTheDocument();
    expect(list.getByText(content.OFFICE.words.hierarchy)).toBeInTheDocument();
    fireEvent.click(d.getByRole("radio", { name: content.OFFICE.picture }));

    /* what waits opens that agent's chat, where it can be answered */
    fireEvent.click(
      within(d.getByTestId("demo-overview")).getByRole("button", {
        name: /^Polvo needs your OK: Publish page/,
      }),
    );
    expect(d.getByTestId("demo-approval")).toBeInTheDocument();
    fireEvent.click(d.getByRole("button", { name: content.DEMO.approval.allow }));
    expect(demo.dataset.step).toBe("result");
    expect(d.getByText(content.DEMO.receipt)).toBeInTheDocument();
    fireEvent.click(places.getByRole("button", { name: "Overview" }));
    expect(d.getByText(content.OVERVIEW.nothing)).toBeInTheDocument();
    /* an octopus opens its chat */
    fireEvent.click(
      within(d.getByTestId("demo-overview")).getByRole("button", { name: /^Pixel, pages\./ }),
    );
    expect(d.getByPlaceholderText(content.TALKS.pixel.composer)).toBeInTheDocument();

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
    /* a press anywhere takes it over where it stands: here, in the office */
    fireEvent.pointerDown(demo.querySelector(".demo__app")!);
    expect(d.getByRole("group", { name: content.OFFICE.label })).toBeInTheDocument();
    fireEvent.click(demo.querySelector<HTMLElement>('[data-chat="polvo"] button')!);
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
