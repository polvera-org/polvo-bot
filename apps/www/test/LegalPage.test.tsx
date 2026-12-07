// The legal pages (/terms, /privacy): docs/legal rendered on the server into the built page, then
// hydrated in the browser without a mismatch, whichever theme the visitor saved.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { act, within } from "@testing-library/react";
import { StrictMode } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CONTROLS, LEGAL } from "../src/content";
import { LEGAL_PAGES, legalPageOf, type LegalPageName } from "../src/legal/pages";
import { LegalPage } from "../src/page/LegalPage";
import { renderLegalPage } from "../src/prerender";

const doc = (name: LegalPageName) =>
  readFileSync(fileURLToPath(new URL(`../../../docs/legal/${name}.md`, import.meta.url)), "utf8");
/** The document's own title: its first line, "# Terms of Use". */
const title = (name: LegalPageName) => doc(name).split("\n")[0]!.replace(/^# /, "");

function mount(name: LegalPageName) {
  const root = document.createElement("div");
  root.innerHTML = renderLegalPage(name);
  document.body.appendChild(root);
  return root;
}

let hydrated: Root | null = null;

afterEach(() => {
  act(() => hydrated?.unmount());
  hydrated = null;
  document.body.innerHTML = "";
});

describe("legal pages", () => {
  it("are /terms and /privacy, with or without .html or a trailing slash", () => {
    expect(LEGAL_PAGES).toEqual(["terms", "privacy"]);
    expect(legalPageOf("/terms")).toBe("terms");
    expect(legalPageOf("/terms.html")).toBe("terms");
    expect(legalPageOf("/privacy/")).toBe("privacy");
    expect(legalPageOf("/")).toBeNull();
    expect(legalPageOf("/waitlist")).toBeNull();
    expect(legalPageOf("/terms/x")).toBeNull();
  });

  it.each(LEGAL_PAGES)("%s renders its document on the server: one h1, the date, the text", (name) => {
    const root = mount(name);
    const h1 = root.querySelectorAll("h1");
    expect(h1).toHaveLength(1);
    expect(h1[0]).toHaveTextContent(title(name));
    expect(root).toHaveTextContent("Last updated: 2026-12-07");
    /* every section heading of the document is on the page */
    for (const line of doc(name).split("\n").filter((l) => l.startsWith("## "))) {
      expect(within(root).getByRole("heading", { level: 2, name: line.slice(3) })).toBeInTheDocument();
    }
    /* no markdown left over */
    expect(root.textContent).not.toMatch(/\*\*|^#+ /m);
    /* rendered as written, never as raw HTML */
    expect(root.querySelector("script")).toBeNull();
  });

  it.each(LEGAL_PAGES)("%s links home and to both legal pages, in the same tab", (name) => {
    const root = mount(name);
    const home = within(root).getByRole("link", { name: LEGAL.home });
    expect(home).toHaveAttribute("href", "/");
    const foot = root.querySelector("footer")!;
    expect(within(foot).getByRole("link", { name: LEGAL.pages["/terms"] })).toHaveAttribute("href", "/terms");
    expect(within(foot).getByRole("link", { name: LEGAL.pages["/privacy"] })).toHaveAttribute(
      "href",
      "/privacy",
    );
    for (const a of foot.querySelectorAll("a")) expect(a).not.toHaveAttribute("target");
  });

  it("links an email address as mail and the source repository as a link", () => {
    const root = mount("terms");
    expect(root.querySelector('a[href="mailto:hello@polvo.work"]')).not.toBeNull();
    expect(root.querySelector('a[href="https://github.com/polvera-org/polvo-bot"]')).not.toBeNull();
  });

  it("has no theme toggle in the server render: only the browser knows the saved theme", () => {
    const root = mount("privacy");
    expect(within(root).queryByRole("button")).toBeNull();
  });

  it.each(["light", "dark"] as const)(
    "hydrates the server render with no mismatch when the saved theme is %s",
    async (theme) => {
      if (theme === "dark") window.localStorage.setItem("polvo-www-theme", "dark");
      const root = mount("terms");
      const errors = vi.fn();
      await act(async () => {
        hydrated = hydrateRoot(
          root,
          <StrictMode>
            <LegalPage name="terms" />
          </StrictMode>,
          { onRecoverableError: errors },
        );
      });
      expect(errors).not.toHaveBeenCalled();
      /* once hydrated, the toggle shows where a press takes you */
      const toggle = within(root).getByRole("button", {
        name: theme === "dark" ? CONTROLS.toLight : CONTROLS.toDark,
      });
      expect(toggle).toBeInTheDocument();
      expect(document.documentElement).toHaveAttribute("data-theme", theme);
      act(() => toggle.click());
      expect(document.documentElement).toHaveAttribute("data-theme", theme === "dark" ? "light" : "dark");
    },
  );
});
