import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../src/App";
import { layoutProblems, TALL, WIDE } from "../src/art/machine";
import * as content from "../src/content";

afterEach(() => {
  document.documentElement.removeAttribute("data-theme");
  window.localStorage.clear();
});

describe("landing page", () => {
  it("renders the hero, the nav and every section heading", () => {
    render(<App />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(content.HERO.heading);
    expect(screen.getByRole("navigation")).toBeInTheDocument();
    for (const section of [
      content.CHAT,
      content.MACHINE,
      content.TEAM,
      content.DELEGATION,
      content.ROUTINES,
      content.PAGES,
      content.PLUGINS,
      content.YOURS,
      content.LIMITS,
      content.QUESTIONS,
      content.STATUS,
    ]) {
      expect(screen.getByRole("heading", { level: 2, name: section.heading })).toBeInTheDocument();
    }
  });

  it("points every in-page link at something that exists", () => {
    const { container } = render(<App />);
    const anchors = [...container.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')];
    expect(anchors.length).toBeGreaterThan(8);
    for (const a of anchors) {
      const id = a.getAttribute("href")!.slice(1);
      expect(document.getElementById(id), `#${id}`).not.toBeNull();
    }
  });

  it("collects nothing and sends nothing", () => {
    const { container } = render(<App />);
    expect(container.querySelector("form")).toBeNull();
    expect(container.querySelector("textarea, select")).toBeNull();
    // the only input is the kit nav's CSS-only menu checkbox
    const inputs = [...container.querySelectorAll("input")];
    expect(inputs.every((input) => input.type === "checkbox")).toBe(true);
    // every link stays on the page, except the call to action that opens the app
    for (const a of container.querySelectorAll("a")) {
      const href = a.getAttribute("href");
      if (href === content.APP_URL) continue;
      expect(href).toMatch(/^#/);
    }
  });

  it("opens the app on this machine from the hero and the closing section, and nowhere else", () => {
    const { container } = render(<App />);
    const out = [...container.querySelectorAll<HTMLAnchorElement>("a")].filter(
      (a) => !a.getAttribute("href")!.startsWith("#"),
    );
    expect(out).toHaveLength(2);
    for (const a of out) {
      expect(a).toHaveAttribute("href", content.APP_URL);
      expect(a).toHaveTextContent(content.OPEN_APP.label);
      expect(a).toHaveAttribute("rel", "noopener noreferrer");
    }
    expect(content.APP_URL).toBe("http://localhost:4410/");
    const closing = screen.getByRole("heading", { level: 2, name: content.STATUS.heading });
    expect(closing.closest("section")).toContainElement(out[1]!);
    // still honest about what it is
    expect(container.textContent).toMatch(/no hosted sign-up and no waitlist/);
  });

  it("takes the app's address from the build, without a trailing slash pile-up", () => {
    expect(content.appUrl(undefined)).toBe("http://localhost:4410/");
    expect(content.appUrl("")).toBe("http://localhost:4410/");
    expect(content.appUrl("https://polvo.tailnet.example/")).toBe("https://polvo.tailnet.example/");
    expect(content.appUrl(" http://192.168.1.20:4410// ")).toBe("http://192.168.1.20:4410/");
  });

  it("keeps to the brand's rules that a test can see", () => {
    const { container } = render(<App />);
    expect(container.querySelectorAll(".polvo-site-note").length).toBeLessThanOrEqual(1);
    expect(container.textContent).not.toMatch(/Polvera|POLVERA/);
    expect(container.querySelector("img")).toBeNull();
  });

  it("shows the still mark where there is no canvas", () => {
    render(<App />);
    const host = screen.getByRole("img", { name: /polvera, a teacher octopus/ });
    expect(host.querySelector("svg")).not.toBeNull();
    expect(screen.queryByRole("button", { name: /motion/ })).toBeNull();
  });

  it("switches theme through the kit and remembers the choice", () => {
    render(<App />);
    const root = document.documentElement;
    expect(root).not.toHaveAttribute("data-theme");
    const toggle = screen.getByRole("radiogroup", { name: "Theme" });
    fireEvent.click(within(toggle).getByRole("radio", { name: "Dark" }));
    expect(root).toHaveAttribute("data-theme", "dark");
    expect(window.localStorage.getItem("polvo-www-theme")).toBe("dark");
    fireEvent.click(within(toggle).getByRole("radio", { name: "Auto" }));
    expect(root).not.toHaveAttribute("data-theme");
    expect(window.localStorage.getItem("polvo-www-theme")).toBeNull();
  });
});

describe("machine diagram layout", () => {
  it.each([
    ["wide", WIDE],
    ["tall", TALL],
  ])("%s: text fits, nothing overlaps, nothing leaves the drawing", (_name, layout) => {
    expect(layoutProblems(layout)).toEqual([]);
  });

  it("draws the same machine in both layouts", () => {
    const ids = (layout: typeof WIDE) => layout.nodes.map((n) => n.id).sort();
    expect(ids(TALL)).toEqual(ids(WIDE));
    expect(TALL.approvals).toHaveLength(WIDE.approvals.length);
  });
});
