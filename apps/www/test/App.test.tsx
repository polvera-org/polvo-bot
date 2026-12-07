// The landing page: what it says, links to and switches. Its moving scenes are in
// App.demo.test.tsx and App.diagrams.test.tsx.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { App } from "../src/App";
import * as content from "../src/content";

import { scene } from "./scenes";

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

  it("leaves the page only for the app, the waitlist and the legal pages, and has no form", () => {
    const { container } = render(<App />);
    const outbound = [...container.querySelectorAll<HTMLAnchorElement>("a[href]")].filter(
      (a) => !a.getAttribute("href")!.startsWith("#"),
    );
    const app = outbound.filter((a) => a.getAttribute("href") === content.APP_URL);
    const join = outbound.filter((a) => a.getAttribute("href")!.startsWith("/waitlist?from="));
    const legal = outbound.filter((a) => Object.hasOwn(content.LEGAL.pages, a.getAttribute("href")!));
    expect(app.length + join.length + legal.length).toBe(outbound.length);
    /* the footer links the Terms and the Privacy Policy, by path, in this tab */
    expect(legal.map((a) => a.getAttribute("href"))).toEqual(["/terms", "/privacy"]);
    for (const a of legal) {
      expect(a.closest(".foot")).not.toBeNull();
      expect(a).not.toHaveAttribute("target");
      expect(a).toHaveTextContent(content.LEGAL.pages[a.getAttribute("href")!]!);
    }
    expect(app.length).toBeGreaterThanOrEqual(1);
    for (const a of app) {
      expect(a).toHaveAttribute("rel", "noopener noreferrer");
      expect(a).toHaveTextContent(content.OPEN_APP.label);
    }
    /* the hero, the top bar and the closing each say where the visitor came from */
    expect(join.map((a) => a.getAttribute("href")).sort()).toEqual([
      "/waitlist?from=closing",
      "/waitlist?from=hero",
      "/waitlist?from=top",
    ]);
    for (const a of join) {
      expect(a).not.toHaveAttribute("rel");
      expect(a).toHaveTextContent(content.JOIN.label);
    }
    expect(container.querySelector("form")).toBeNull();
    expect(container.querySelector("img, iframe, video, script")).toBeNull();
    expect(screen.getByText(content.FOOTER.privacy)).toBeInTheDocument();
    /* the domain is printed, not linked: this page is already there */
    expect(within(scene(container, ".foot")).getByText(content.DOMAIN)).toBeInTheDocument();
  });

  it("draws the app as pictures: every screen but the first fold is inert, and each has a caption", () => {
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
      /* the first fold can be used: its places and chats open, and what you type into stays a picture */
      if (figure.dataset.mock !== "demo") {
        expect(figure.querySelector(":scope > [inert]")).not.toBeNull();
      }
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
    /* the theme is one button, not a choice of several (the page's other switches are not it) */
    expect(screen.queryByRole("radiogroup", { name: /theme/i })).toBeNull();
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
