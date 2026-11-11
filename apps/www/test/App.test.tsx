import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/App";
import * as content from "../src/content";

/** Scenes run on timers. Animation frames stay real, so the characters are left alone. */
function fakeClock() {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
}

function advance(seconds: number) {
  act(() => {
    vi.advanceTimersByTime(seconds * 1000);
  });
}

/** Lets time pass, a tenth of a second at a time, until the scene is at `step`. */
function playUntil(scene: HTMLElement, step: string, limit = 60) {
  for (let tick = 0; tick < limit * 10 && scene.dataset.step !== step; tick++) advance(0.1);
  expect(scene.dataset.step).toBe(step);
}

/**
 * Scene tests step a fake clock a tenth of a second at a time and re-render on each step. That
 * is fast alone, but under a parallel `turbo run test` it can pass the 5 s default (H-26).
 */
const SCENES = { timeout: 30_000 };

const scene = (container: HTMLElement, selector: string) =>
  container.querySelector<HTMLElement>(selector)!;

afterEach(() => {
  vi.useRealTimers();
});

describe("landing page", () => {
  it("opens with Polvo, one heading and one line, and names every section", () => {
    const { container } = render(<App />);
    expect(screen.getByRole("heading", { level: 1, name: content.HERO.greeting })).toBeVisible();
    expect(screen.getByRole("img", { name: content.HERO.polvo })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Sections" })).toBeInTheDocument();
    for (const section of [
      content.TEAM,
      content.OK,
      content.LOOP,
      content.PHONE,
      content.CONNECTIONS,
      content.BILL,
      content.YOURS,
      content.ROUTINES,
      content.START,
      content.LIMITS,
      content.FAQ_SECTION,
      content.CLOSING,
    ]) {
      expect(screen.getByRole("heading", { level: 2, name: section.heading })).toBeInTheDocument();
    }

    const hero = scene(container, ".hero__in");
    /* the micro text, the heading, the pitch, two buttons: no feature pills */
    expect(within(hero).getByText(content.HERO.eyebrow)).toHaveClass("eyebrow");
    expect(hero.querySelectorAll(".eyebrow")).toHaveLength(1);
    expect(within(hero).getByText(content.HERO.pitch)).toBeInTheDocument();
    expect(hero.querySelector("ul, ol")).toBeNull();
    expect(within(hero).getAllByRole("link")).toHaveLength(2);
    /* "Polvo!" is the underlined word */
    const marked = hero.querySelectorAll("h1 .u");
    expect([...marked].map((w) => w.textContent)).toEqual(["Polvo!"]);
  });

  it("never calls itself unfinished", () => {
    const { container } = render(<App />);
    expect(container.textContent).not.toMatch(/in development|not released|isn.t released/i);
  });

  it("gives Polvo a state and a line where it speaks", () => {
    const { container } = render(<App />);
    const spoken = [...container.querySelectorAll<HTMLElement>(".says")];
    expect(spoken.map((s) => s.dataset.state)).toEqual(["needs", "done", "talking"]);
    for (const section of [content.OK, content.BILL, content.ROUTINES]) {
      /* the state is in the drawing, in its name, and in words next to it */
      const polvo = screen.getByRole("img", { name: `Polvo, ${section.stateLabel.toLowerCase()}` });
      expect(polvo).toHaveAttribute("data-expression", section.state);
      expect(screen.getByText(`“${section.says}”`)).toBeInTheDocument();
      for (const text of section.body) expect(screen.getByText(text)).toBeInTheDocument();
    }
  });

  it("points every in-page link at something that exists", () => {
    const { container } = render(<App />);
    const anchors = [...container.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')];
    expect(anchors.length).toBeGreaterThanOrEqual(content.NAV_LINKS.length + 2);
    for (const a of anchors) {
      const id = a.getAttribute("href")!.slice(1);
      expect(document.getElementById(id), `#${id}`).not.toBeNull();
    }
  });

  it("leaves the page only for the app, and collects nothing", () => {
    const { container } = render(<App />);
    const outbound = [...container.querySelectorAll<HTMLAnchorElement>("a[href]")].filter(
      (a) => !a.getAttribute("href")!.startsWith("#"),
    );
    expect(outbound.length).toBeGreaterThanOrEqual(3);
    for (const a of outbound) {
      expect(a).toHaveAttribute("href", content.APP_URL);
      expect(a).toHaveAttribute("rel", "noopener noreferrer");
      expect(a).toHaveTextContent(content.OPEN_APP.label);
    }
    expect(container.querySelector("form")).toBeNull();
    expect(container.querySelector("img, iframe, video, script")).toBeNull();
    expect(screen.getByText(content.FOOTER.privacy)).toBeInTheDocument();
    /* the domain is printed, not linked: this page is already there */
    expect(within(scene(container, ".foot")).getByText(content.DOMAIN)).toBeInTheDocument();
  });

  it("draws the app as pictures: every screen is inert and has a caption", () => {
    const { container } = render(<App />);
    const figures = [...container.querySelectorAll<HTMLElement>(".mock-fig")];
    expect(figures.map((f) => f.dataset.mock)).toEqual([
      "demo",
      "approval",
      "inbox",
      "phone",
      "receipt",
      "budget",
      "paused",
      "routine",
      "onboard",
    ]);
    for (const figure of figures) {
      expect(figure.querySelector(":scope > [inert]")).not.toBeNull();
      expect(figure.querySelector("figcaption")?.textContent?.length).toBeGreaterThan(20);
    }
    /* nothing that takes typing or a switch lives outside a picture */
    for (const control of container.querySelectorAll("input, textarea, select, [role='switch']")) {
      expect(control.closest("[inert]")).not.toBeNull();
    }
  });

  it("keeps the mascot off consent: the approval and paused cards are plain, and act in ink", () => {
    render(<App />);
    for (const id of ["approval-card", "paused-card"]) {
      const card = screen.getByTestId(id);
      expect(card.querySelector("svg.polvo-character, svg.polvo-icon")).toBeNull();
      const [act] = within(card).getAllByRole("button");
      expect(act).toHaveClass("polvo-button--primary");
      expect(act).not.toHaveClass("polvo-button--sky");
    }
    const approval = within(screen.getByTestId("approval-card"));
    expect(approval.getByText(content.MOCK.approval.summary)).toBeInTheDocument();
    expect(approval.getByRole("button", { name: "Allow" })).toBeInTheDocument();
    expect(approval.getByRole("button", { name: "Not now" })).toBeInTheDocument();
    expect(approval.getByText(/After that the answer is no\./)).toBeInTheDocument();
    for (const [label, value] of content.MOCK.approval.facts) {
      expect(approval.getByText(label)).toBeInTheDocument();
      expect(approval.getByText(value)).toBeInTheDocument();
    }
  });

  it("switches theme with one icon button: light by default, dark remembered", () => {
    const { unmount } = render(<App />);
    expect(document.documentElement).toHaveAttribute("data-theme", "light");
    expect(document.documentElement).toHaveClass("polvo-a");
    expect(screen.queryByRole("radiogroup")).toBeNull();
    const toDark = screen.getByRole("button", { name: content.CONTROLS.toDark });
    /* an icon, no words */
    expect(toDark.textContent).toBe("");
    expect(toDark.querySelector("svg")).not.toBeNull();

    fireEvent.click(toDark);
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    expect(window.localStorage.getItem("polvo-www-theme")).toBe("dark");
    expect(screen.queryByRole("button", { name: content.CONTROLS.toDark })).toBeNull();

    unmount();
    render(<App />);
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    fireEvent.click(screen.getByRole("button", { name: content.CONTROLS.toLight }));
    expect(document.documentElement).toHaveAttribute("data-theme", "light");
    expect(window.localStorage.getItem("polvo-www-theme")).toBeNull();
  });

  it("has one switch for motion", () => {
    const { container } = render(<App />);
    const page = container.querySelector(".page")!;
    expect(page).not.toHaveClass("no-motion");
    fireEvent.click(screen.getByRole("button", { name: content.CONTROLS.pause }));
    expect(page).toHaveClass("no-motion");
    fireEvent.click(screen.getByRole("button", { name: content.CONTROLS.play }));
    expect(page).not.toHaveClass("no-motion");
  });

  it("answers the questions it lists", () => {
    const { container } = render(<App />);
    for (const item of content.FAQ_SECTION.items) {
      expect(screen.getByText(item.question)).toBeInTheDocument();
    }
    expect(container.querySelectorAll("details").length).toBe(content.FAQ_SECTION.items.length);
  });

  it("takes the app's address from the build, without a trailing slash pile-up", () => {
    expect(content.appUrl(undefined)).toBe("http://localhost:4410/");
    expect(content.appUrl("")).toBe("http://localhost:4410/");
    expect(content.appUrl("https://polvo.tailnet.example/")).toBe("https://polvo.tailnet.example/");
    expect(content.appUrl(" http://192.168.1.20:4410// ")).toBe("http://192.168.1.20:4410/");
  });

  it("keeps to the brand's rules that a test can see", () => {
    const { container } = render(<App />);
    /* the bot is Polvo, the product is polvo, the maker is polvera: lowercase */
    expect(container.textContent).not.toMatch(/Polvera|POLVERA|POLVO/);
    /* flat art: no gradients, filters or raw colours in what is drawn */
    expect(
      container.querySelector("linearGradient, radialGradient, filter, pattern, mask"),
    ).toBeNull();
    expect(container.innerHTML).not.toMatch(/#[0-9a-f]{6}\b|rgba?\(/i);
  });
});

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

describe("the diagrams", SCENES, () => {
  it("draws the team as an org picture: you, Polvo, and a curve to each agent", () => {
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
    expect(scene(org, '[data-agent="scout"] svg')).toHaveAttribute("data-expression", "working");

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

  it("draws the loop with a gate for you after planning and after reviewing", () => {
    fakeClock();
    const { container } = render(<App />);
    const loop = scene(container, ".loop");
    const nodes = [...loop.querySelectorAll<HTMLElement>(".loop__node")];
    expect(nodes.map((n) => n.textContent)).toEqual(content.LOOP.stages.map((s) => s.label));
    const gates = nodes.filter((n) => n.classList.contains("loop__node--gate"));
    expect(gates).toHaveLength(2);
    /* your face is at each gate, and nowhere else on the ring */
    expect(loop.querySelectorAll(".loop__nodes .you-dot")).toHaveLength(2);
    for (const gate of gates) expect(gate.querySelector(".you-dot")).not.toBeNull();

    /* every step is also written out, in order, for anyone not watching the ring */
    const items = [...loop.querySelectorAll<HTMLElement>(".loop__list li")];
    expect(items.map((li) => li.querySelector("h3")!.textContent)).toEqual(
      content.LOOP.stages.map((s) => s.label),
    );
    for (const stage of content.LOOP.stages) {
      expect(within(loop).getByText(stage.text)).toBeInTheDocument();
    }
    expect(items.filter((li) => li.classList.contains("is-gate"))).toHaveLength(2);

    /* it waits at the first gate, in words, then carries on with the gate ticked */
    playUntil(loop, "confirm-plan");
    expect(within(loop).getByText(content.LOOP.gateWaiting)).toBeInTheDocument();
    expect(gates[0]).toHaveClass("is-on");
    expect(gates[0]).not.toHaveClass("is-passed");
    playUntil(loop, "building");
    expect(gates[0]).toHaveClass("is-passed");
    expect(gates[1]).not.toHaveClass("is-passed");
    expect(within(loop).queryByText(content.LOOP.gateWaiting)).toBeNull();
    playUntil(loop, "learning");
    expect(gates[1]).toHaveClass("is-passed");
    playUntil(loop, "research");
    expect(loop.querySelector(".is-passed")).toBeNull();
  });
});

describe("phone and connections", SCENES, () => {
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

  it("lists the connections, with Google Workspace marked Soon", () => {
    const { container } = render(<App />);
    const rows = [...container.querySelectorAll<HTMLElement>(".conn")];
    expect(rows.map((r) => r.dataset.connection)).toEqual([
      "slack",
      "google",
      "search",
      "github",
      "program",
    ]);
    for (const row of rows) {
      expect(row.querySelector("svg")).not.toBeNull();
      const soon = row.dataset.connection === "google";
      expect(row.classList.contains("is-soon")).toBe(soon);
      expect(within(row).queryByText(content.CONNECTIONS.soon) !== null).toBe(soon);
    }
  });
});
