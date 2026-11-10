import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { App } from "../src/App";
import * as content from "../src/content";

describe("landing page", () => {
  it("opens with Polvo saying hello, and names every section", () => {
    render(<App />);
    expect(screen.getByRole("heading", { level: 1, name: content.HERO.greeting })).toBeVisible();
    expect(screen.getByRole("img", { name: "Polvo, waving hello" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Sections" })).toBeInTheDocument();
    for (const section of [
      content.STORY,
      content.YOURS,
      content.START,
      content.LIMITS,
      content.FAQ_SECTION,
      content.CLOSING,
    ]) {
      expect(screen.getByRole("heading", { level: 2, name: section.heading })).toBeInTheDocument();
    }
    for (const promise of content.HERO.promises) {
      expect(screen.getByText(promise)).toBeInTheDocument();
    }
  });

  it("tells the story in order, and Polvo shows each chapter's state", () => {
    const { container } = render(<App />);
    const chapters = [...container.querySelectorAll<HTMLElement>(".chapter")];
    expect(chapters.map((c) => c.id)).toEqual(content.CHAPTERS.map((c) => `story-${c.id}`));
    expect(content.CHAPTERS.map((c) => c.state)).toEqual([
      "thinking",
      "working",
      "needs",
      "done",
      "talking",
      "sleeping",
    ]);
    content.CHAPTERS.forEach((chapter, i) => {
      const el = within(chapters[i]!);
      expect(el.getByRole("heading", { level: 3, name: chapter.heading })).toBeInTheDocument();
      /* the state is in the drawing, in its name, and in words next to it */
      const polvo = el.getByRole("img", { name: `Polvo, ${chapter.stateLabel.toLowerCase()}` });
      expect(polvo).toHaveAttribute("data-expression", chapter.state);
      expect(el.getByText(`“${chapter.says}”`)).toBeInTheDocument();
      for (const text of chapter.body) expect(el.getByText(text)).toBeInTheDocument();
      expect(chapters[i]!.querySelector(".mock")).not.toBeNull();
    });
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
  });

  it("draws the app as pictures: every mock is inert and has a caption", () => {
    const { container } = render(<App />);
    const figures = [...container.querySelectorAll<HTMLElement>(".mock-fig")];
    expect(figures.map((f) => f.dataset.mock)).toEqual([
      "job",
      "team",
      "approval",
      "inbox",
      "receipt",
      "routine",
      "budget",
      "paused",
      "onboard",
    ]);
    for (const figure of figures) {
      expect(figure.querySelector(".mock")).toHaveAttribute("inert");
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
      expect(act).not.toHaveClass("a-sky");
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

  it("is light by default, whatever the system says, and remembers a switch to dark", () => {
    const { unmount } = render(<App />);
    expect(document.documentElement).toHaveAttribute("data-theme", "light");
    expect(document.documentElement).toHaveClass("polvo-a");
    const theme = within(screen.getByRole("radiogroup", { name: "Theme" }));
    expect(theme.getAllByRole("radio").map((r) => r.textContent)).toEqual(["Light", "Dark"]);
    expect(theme.getByRole("radio", { name: "Light" })).toBeChecked();

    fireEvent.click(theme.getByRole("radio", { name: "Dark" }));
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    expect(window.localStorage.getItem("polvo-www-theme")).toBe("dark");

    unmount();
    render(<App />);
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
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

  it("says the greeting again when asked", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: content.CONTROLS.pause }));
    fireEvent.click(screen.getByRole("button", { name: content.HERO.again }));
    const words = screen.getByRole("heading", { level: 1 }).querySelectorAll<HTMLElement>(".w");
    expect([...words].map((w) => w.textContent)).toEqual(content.HERO.greeting.split(" "));
    for (const word of words) expect(word).toHaveClass("is-on");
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
