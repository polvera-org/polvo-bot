import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SPACE } from "../src/mock/fixtures/ids";
import { renderApp } from "./helpers";

/*
 * The Review page's GitHub entries (github-autofix design 2.6), on the mock's Muse space: one per
 * row of the design's table, read-only (no buttons: Polvo never merges or answers for you), each
 * opening its page on GitHub in a new tab, and counted with everything else, so the page, the
 * strip's badge and the sidebar's pill agree. jsdom only: the look in light and dark and at 390px
 * is a browser check.
 */
const muse = { spaceId: SPACE.muse };
const github = () => screen.getAllByTestId("review-entry").filter((e) => e.dataset.kind === "github");
const entryOf = (t: string) => github().find((e) => e.textContent?.includes(t))!;

describe("GitHub on the review page", () => {
  it("lists each row of the table, read-only, opening GitHub in a new tab", async () => {
    renderApp("/review", muse);
    await screen.findAllByTestId("review-entry");
    // Oldest first, as every entry that holds nothing.
    expect(github().map((e) => e.querySelector("h2")?.textContent)).toEqual([
      "Fix rounds used: Split the settings screen",
      "Fix did not pass its checks: Move sessions to Postgres",
      "Fix to merge: Sort the settings list",
      "Ready to merge: Add the chat tabs",
      "Answered, not started: Rename the review queue's kinds",
      "Question for you: Keep chat tabs across reloads",
    ]);
    for (const e of github()) {
      expect(e).toHaveTextContent("On GitHub");
      expect(within(e).queryAllByRole("button")).toEqual([]);
      for (const a of within(e).getAllByRole("link")) {
        expect(a.getAttribute("href")).toMatch(/^https:\/\/github\.com\/muse-studio\/player\/pull\/\d+/);
        expect(a).toHaveAttribute("target", "_blank");
        expect(a).toHaveAttribute("rel", "noreferrer");
      }
    }
    const question = entryOf("Question for you");
    expect(within(question).getByRole("link", { name: /Open the thread on GitHub/ })).toHaveAttribute(
      "href",
      "https://github.com/muse-studio/player/pull/52#discussion_r2210457",
    );
    expect(question).toHaveTextContent("Per device (polvo would pick this); Per account");
    expect(within(entryOf("Fix to merge")).getByRole("link", { name: /Open the fix on GitHub/ })).toHaveAttribute(
      "href",
      "https://github.com/muse-studio/player/pull/46",
    );
    expect(within(entryOf("Ready to merge")).getByRole("link", { name: /^Open on GitHub/ })).toBeInTheDocument();
    expect(entryOf("Ready to merge")).toHaveTextContent("Polvo never merges");
    // What went wrong says so in flame; the rest waits on you in lime.
    expect(entryOf("Answered, not started")).toHaveTextContent(
      "Answered, not started: Today's 10 fix runs for this repo are used. More tomorrow.",
    );
    expect(entryOf("Fix did not pass its checks")).toHaveTextContent("Its checks failed.");
    expect(entryOf("Fix did not pass its checks").className).toContain("review-item--problem");
    expect(entryOf("Ready to merge")).toHaveTextContent("Needs you");
  });

  /** The strip's Review badge, as a number. */
  const badgeCount = async () => {
    const strip = screen.getByRole("navigation", { name: "Main" });
    const badge = await within(strip).findByRole("link", { name: /^Review, \d+ to review$/ });
    return Number(/(\d+) to review/.exec(badge.getAttribute("aria-label") ?? "")?.[1]);
  };

  it("counts them: the page and the badge agree", async () => {
    renderApp("/review", muse);
    const all = await screen.findAllByTestId("review-entry");
    expect(github()).toHaveLength(6);
    expect(screen.getByTestId("review-count")).toHaveTextContent(`${all.length} wait on you`);
    await waitFor(async () => expect(await badgeCount()).toBe(all.length));
  });

  it("counts them: the pill says the badge's number", async () => {
    renderApp("/", muse);
    const pill = await screen.findByTestId("needs-you");
    const count = await badgeCount();
    expect(count).toBeGreaterThanOrEqual(6);
    expect(pill).toHaveTextContent(`${count} things need you`);
  });

  it("one by one steps through them too", async () => {
    renderApp("/review?focus=github:00000014-0000-4000-8000-000007400003", muse);
    await waitFor(() => expect(screen.getAllByTestId("review-entry")).toHaveLength(1));
    expect(screen.getByTestId("review-entry")).toHaveTextContent("Ready to merge: Add the chat tabs");
  });
});
