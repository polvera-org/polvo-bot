// The landing page: what it says, links to and switches. Its moving scenes are in
// App.demo.test.tsx and App.diagrams.test.tsx.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { App } from "../src/App";
import * as content from "../src/content";
import { Questions } from "../src/page/sections";

import { scene } from "./scenes";

describe("landing page", () => {
  it("opens with the product, one heading and one line, and names every section", () => {
    const { container } = render(<App />);
    expect(
      screen.getByRole("heading", { level: 1, name: content.HERO.heading.join(" ") }),
    ).toBeVisible();
    expect(screen.getByRole("navigation", { name: "Sections" })).toBeInTheDocument();
    for (const section of [
      content.SUBSCRIPTIONS,
      content.LOOP,
      content.MEMORY,
      content.PHONE,
      content.CONNECTIONS,
      content.BILL,
      content.YOURS,
      content.ROUTINES,
      content.PRICING,
    ]) {
      expect(screen.getByRole("heading", { level: 2, name: section.heading })).toBeInTheDocument();
    }

    const hero = scene(container, ".hero__in");
    expect(hero.querySelector("img, .polvo-agent-character")).toBeNull();
    expect(within(hero).getByText(content.HERO.pitch)).toBeInTheDocument();
    expect(hero.querySelector("ul, ol")).toBeNull();
    expect(within(hero).getAllByRole("link")).toHaveLength(2);
    expect(within(hero).getByRole("link", { name: content.JOIN.label })).toHaveClass(
      "polvo-button--primary",
    );
  });

  it("shows Brain between the workspace and budgets", () => {
    render(<App />);
    const memory = screen.getByRole("region", { name: content.MEMORY.heading });
    expect(memory.previousElementSibling).toHaveAttribute("id", "loop");
    expect(memory.nextElementSibling).toHaveAttribute("id", "bill");
    const brain = within(memory).getByRole("img", { name: "Brain" });
    expect(brain.querySelector('svg[data-shape="brain"]')).toBeInTheDocument();
  });

  it("states the hosting offer separately from the free self-hosted option", () => {
    render(<App />);
    const pricing = within(screen.getByRole("region", { name: "Pricing" }));
    expect(pricing.getByText(/first 300 people/)).toBeVisible();
    expect(pricing.getByText("$29").parentElement).toHaveTextContent("$29 /month");
    expect(pricing.getByRole("link", { name: "Reserve my spot" })).toHaveAttribute(
      "href",
      "/waitlist?from=pricing",
    );
    expect(pricing.getByText(/Free and open source/)).toBeVisible();
  });

  it("never calls itself unfinished", () => {
    const { container } = render(<App />);
    expect(container.textContent).not.toMatch(/in development|not released|isn.t released/i);
  });

  it("keeps decisions free of decorative characters and explains isolation", () => {
    const { container } = render(<App />);
    expect(container.querySelector("#bill .block-head .polvo-agent-character, .says")).toBeNull();
    expect(screen.getByText(/On supported servers, Sandcrab/)).toBeVisible();
    for (const section of [content.BILL, content.ROUTINES]) {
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

  it("leaves the page only for GitHub, the waitlist and the legal pages, and has no form", () => {
    const { container } = render(<App />);
    const outbound = [...container.querySelectorAll<HTMLAnchorElement>("a[href]")].filter(
      (a) => !a.getAttribute("href")!.startsWith("#"),
    );
    const repo = outbound.filter(
      (a) => a.getAttribute("href") === "https://github.com/polvera-org/polvo-bot",
    );
    const join = outbound.filter((a) => a.getAttribute("href")!.startsWith("/waitlist?from="));
    const legal = outbound.filter((a) =>
      Object.hasOwn(content.LEGAL.pages, a.getAttribute("href")!),
    );
    const guide = screen.getByRole("link", { name: "Read the install guide" });
    expect(guide).toHaveAttribute(
      "href",
      "https://github.com/polvera-org/polvo-bot/blob/HEAD/docs/install.md",
    );
    expect(repo.length + join.length + legal.length + 1).toBe(outbound.length);
    /* the footer links the Terms and the Privacy Policy, by path, in this tab */
    expect(legal.map((a) => a.getAttribute("href"))).toEqual(["/terms", "/privacy"]);
    for (const a of legal) {
      expect(a.closest(".foot")).not.toBeNull();
      expect(a).not.toHaveAttribute("target");
      expect(a).toHaveTextContent(content.LEGAL.pages[a.getAttribute("href")!]!);
    }
    expect(repo).toHaveLength(2);
    expect(repo[0]?.closest(".top")).not.toBeNull();
    expect(repo[1]?.closest("#yours")).not.toBeNull();
    for (const link of repo) expect(link).toHaveAccessibleName(content.REPOSITORY.label);
    expect(container.querySelector("#start, #limits")).toBeNull();
    /* the hero, the top bar and pricing each say where the visitor came from */
    expect(join.map((a) => a.getAttribute("href")).sort()).toEqual([
      "/waitlist?from=hero",
      "/waitlist?from=pricing",
      "/waitlist?from=top",
    ]);
    for (const a of join) {
      expect(a).not.toHaveAttribute("rel");
      expect(a).toHaveTextContent(
        a.closest("#pricing") ? content.PRICING.reserve : content.JOIN.label,
      );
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
      "receipt",
      "budget",
      "paused",
      "routine",
      "phone",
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

  it("keeps the paused card free of mascots and uses ink for consent", () => {
    render(<App />);
    const card = screen.getByTestId("paused-card");
    expect(card.querySelector("svg.polvo-character, svg.polvo-icon")).toBeNull();
    const [act] = within(card).getAllByRole("button");
    expect(act).toHaveClass("polvo-button--primary");
    expect(act).not.toHaveClass("polvo-button--sky");
  });

  it("shows the five tool choices and separates provider keys from subscriptions", () => {
    const { container } = render(<App />);
    expect(container.querySelector("#team, #ok")).toBeNull();
    const section = within(scene(container, "#subscriptions"));
    expect(section.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Claude",
      "Codex",
      "Cursor",
      "Pi",
      "Sandcrab",
    ]);
    expect(section.getAllByText("Provider API key")).toHaveLength(2);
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
    expect(
      screen.getByRole("button", { name: content.CONTROLS.pause }).closest("#board"),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: content.CONTROLS.pause }));
    expect(page).toHaveClass("no-motion");
    fireEvent.click(screen.getByRole("button", { name: content.CONTROLS.play }));
    expect(page).not.toHaveClass("no-motion");
    expect(
      screen.getByRole("button", { name: content.CONTROLS.pause }).closest("#board"),
    ).not.toBeNull();
  });

  it("keeps the FAQ and its navigation link in sync", () => {
    const { container } = render(<App />);
    expect(!!container.querySelector('a[href="#faq"]')).toBe(content.SHOW_FAQ);
    expect(!!container.querySelector("#faq")).toBe(content.SHOW_FAQ);
  });

  it("answers the questions it lists", () => {
    const { container } = render(<Questions />);
    for (const item of content.FAQ_SECTION.items) {
      expect(screen.getByText(item.question)).toBeInTheDocument();
    }
    expect(container.querySelectorAll("details").length).toBe(content.FAQ_SECTION.items.length);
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
