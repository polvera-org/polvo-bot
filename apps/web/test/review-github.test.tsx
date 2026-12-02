import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { SPACE } from "../src/mock/fixtures/ids";
import { renderApp } from "./helpers";

/*
 * The Review page's GitHub entries (github-autofix design 2.6), on the mock's Mavu space: one per
 * row of the design's table, read-only but the question (Polvo never merges; github-loop design §5
 * answers a question here, with its options, a note and a retry of the post on GitHub; a pull
 * request whose review was skipped for a limit can be reviewed again), each
 * opening its page on GitHub in a new tab, and counted with everything else, so the page, the
 * strip's badge and the sidebar's pill agree. jsdom only: the look in light and dark and at 390px
 * is a browser check.
 */
const mavu = { spaceId: SPACE.mavu };
const github = () => screen.getAllByTestId("review-entry").filter((e) => e.dataset.kind === "github");
const entryOf = (t: string) => github().find((e) => e.textContent?.includes(t))!;

describe("GitHub on the review page", () => {
  it("lists each row of the table, opening GitHub in a new tab; only the question and the stopped ones have buttons", async () => {
    renderApp("/review", mavu);
    await screen.findAllByTestId("review-entry");
    // Oldest first, as every entry that holds nothing.
    expect(github().map((e) => e.querySelector("h2")?.textContent)).toEqual([
      "Stopped: Tune the playlist cache",
      "Stopped: Rework the audio pipeline",
      "Fix rounds used: Split the settings screen",
      "Fix did not pass its checks: Move sessions to Postgres",
      "Fix to merge: Sort the settings list",
      "Ready to merge: Add the chat tabs",
      "Answered, not started: Rename the review queue's kinds",
      "Question for you: Keep chat tabs across reloads",
    ]);
    for (const e of github()) {
      expect(e).toHaveTextContent("On GitHub");
      const names = within(e).queryAllByRole("button").map((b) => b.textContent);
      if (e.textContent?.includes("Stopped:")) expect(names).toEqual(["Review again"]);
      else if (!e.textContent?.includes("Question for you")) expect(names).toEqual([]);
      else expect(names).not.toContain("Review again");
      for (const a of within(e).getAllByRole("link")) {
        expect(a.getAttribute("href")).toMatch(/^https:\/\/github\.com\/mavu-studio\/player\/pull\/\d+/);
        expect(a).toHaveAttribute("target", "_blank");
        expect(a).toHaveAttribute("rel", "noreferrer");
      }
    }
    const question = entryOf("Question for you");
    expect(within(question).getByRole("link", { name: /Open the thread on GitHub/ })).toHaveAttribute(
      "href",
      "https://github.com/mavu-studio/player/pull/52#discussion_r2210457",
    );
    expect(question).toHaveTextContent("Per device (polvo would pick this); Per account");
    expect(within(entryOf("Fix to merge")).getByRole("link", { name: /Open the fix on GitHub/ })).toHaveAttribute(
      "href",
      "https://github.com/mavu-studio/player/pull/46",
    );
    expect(within(entryOf("Ready to merge")).getByRole("link", { name: /^Open on GitHub/ })).toBeInTheDocument();
    expect(entryOf("Ready to merge")).toHaveTextContent("Polvo never merges");
    // CI read, and what could not be read named: never "None ran" when CI ran.
    expect(entryOf("Ready to merge")).toHaveTextContent(
      "GitHub CI passed. Could not read the check runs: the GitHub token has no access to them.",
    );
    // What went wrong says so in flame; the rest waits on you in lime.
    expect(entryOf("Answered, not started")).toHaveTextContent(
      "Answered, not started: Today's 10 fix runs for this repo are used. More tomorrow.",
    );
    expect(entryOf("Fix did not pass its checks")).toHaveTextContent("Its checks failed.");
    expect(entryOf("Fix did not pass its checks").className).toContain("review-item--problem");
    expect(entryOf("Ready to merge")).toHaveTextContent("Needs you");
  });

  it("answers a question here: the recommended option chosen, a note, sent once", async () => {
    const user = userEvent.setup();
    renderApp("/review", mavu);
    await screen.findAllByTestId("review-entry");
    const question = entryOf("Question for you");
    const options = within(question).getByRole("radiogroup", { name: "Your answer" });
    expect(within(options).getByRole("radio", { name: "Per device (recommended)" })).toHaveAttribute("aria-checked", "true");
    await user.click(within(options).getByRole("radio", { name: "Per account" }));
    expect(within(options).getByRole("radio", { name: "Per account" })).toHaveAttribute("aria-checked", "true");
    await user.type(within(question).getByLabelText("Note (optional)"), "Sync them later.");
    await user.click(within(question).getByRole("button", { name: "Send answer" }));
    expect(await screen.findByText("Answered. The fix starts from your answer.")).toBeInTheDocument();
    // It leaves the queue: the poll would see it answered.
    await waitFor(() => expect(github().some((e) => e.textContent?.includes("Question for you"))).toBe(false));
    expect(github()).toHaveLength(7);
  });

  const waitingList = () => screen.getByRole("list", { name: "Waiting for your decision" });
  const underWay = () => screen.getByRole("region", { name: "Under way" });
  const LARGE = "Rework the audio pipeline";
  const CAP = "Tune the playlist cache";

  it("a review skipped for its size says where the limit is, and is reviewed again: under way, not counted as a decision", async () => {
    const user = userEvent.setup();
    renderApp("/review", mavu);
    const total = (await screen.findAllByTestId("review-entry")).length;
    const stopped = entryOf(`Stopped: ${LARGE}`);
    expect(stopped).toHaveTextContent('pick its "Review it" step, and under Advanced set Skip large pull requests');
    expect(stopped).toHaveTextContent("3,342 changed lines, over the 3,000 limit.");
    expect(screen.getByText(`0 of ${total} decided`)).toBeInTheDocument();
    await user.click(within(stopped).getByRole("button", { name: "Review again" }));
    expect(await screen.findByText("Reviewing it again.")).toBeInTheDocument();
    // The queue is read again: the entry left what waits on the owner and is under way.
    await waitFor(() => expect(within(waitingList()).queryByText(`Stopped: ${LARGE}`)).not.toBeInTheDocument());
    const moved = within(underWay()).getByTestId("review-entry");
    expect(moved).toHaveTextContent(`In the loop: ${LARGE}`);
    expect(moved).toHaveTextContent("In progress");
    expect(within(moved).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByTestId("review-count")).toHaveTextContent(`${total - 1} wait on you`);
    // Not a decision about a change: the rhythm counts nothing.
    expect(screen.getByText(`0 of ${total - 1} decided`)).toBeInTheDocument();
  });

  it("a review skipped again says the server's reason, and the entry stays", async () => {
    const user = userEvent.setup();
    renderApp("/review", mavu);
    const total = (await screen.findAllByTestId("review-entry")).length;
    await user.click(within(entryOf(`Stopped: ${CAP}`)).getByRole("button", { name: "Review again" }));
    // The entry's "Last stop" row says the same sentence, so the toast is the second one.
    await waitFor(() => expect(screen.getAllByText("This pull request had its 10 reviews.").length).toBeGreaterThan(1));
    expect(screen.queryByText("Reviewing it again.")).not.toBeInTheDocument();
    await waitFor(() => expect(within(entryOf(`Stopped: ${CAP}`)).getByRole("button", { name: "Review again" })).toBeEnabled());
    expect(within(waitingList()).getByText(`Stopped: ${CAP}`)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Under way" })).not.toBeInTheDocument();
    expect(screen.getByTestId("review-count")).toHaveTextContent(`${total} wait on you`);
  });

  it("one by one: Review again there too, and the next entry takes its place", async () => {
    const user = userEvent.setup();
    renderApp("/review?focus=github:00000014-0000-4000-8000-000007400007", mavu);
    await waitFor(() => expect(within(waitingList()).getAllByTestId("review-entry")).toHaveLength(1));
    const focused = () => within(waitingList()).getByTestId("review-entry");
    expect(focused()).toHaveTextContent(`Stopped: ${LARGE}`);
    await user.click(within(focused()).getByRole("button", { name: "Review again" }));
    expect(await screen.findByText("Reviewing it again.")).toBeInTheDocument();
    await waitFor(() => expect(focused()).not.toHaveTextContent(LARGE));
    expect(within(focused()).queryByRole("button", { name: "Review again" })).not.toBeInTheDocument();
    expect(within(underWay()).getByTestId("review-entry")).toHaveTextContent(`In the loop: ${LARGE}`);
  });

  it("one by one: a review skipped again keeps the entry in front", async () => {
    const user = userEvent.setup();
    renderApp("/review?focus=github:00000014-0000-4000-8000-000007400008", mavu);
    await waitFor(() => expect(within(waitingList()).getAllByTestId("review-entry")).toHaveLength(1));
    const focused = () => within(waitingList()).getByTestId("review-entry");
    await user.click(within(focused()).getByRole("button", { name: "Review again" }));
    // The entry's "Last stop" row says the same sentence, so the toast is the second one.
    await waitFor(() => expect(screen.getAllByText("This pull request had its 10 reviews.").length).toBeGreaterThan(1));
    expect(focused()).toHaveTextContent(`Stopped: ${CAP}`);
  });

  it("a failed post on GitHub keeps the answer and offers to try again", async () => {
    const user = userEvent.setup();
    renderApp("/review", mavu);
    await screen.findAllByTestId("review-entry");
    const question = entryOf("Question for you");
    await user.type(within(question).getByLabelText("Note (optional)"), "GitHub is offline.");
    await user.click(within(question).getByRole("button", { name: "Send answer" }));
    expect(await screen.findByText("Saved. Not posted on GitHub yet.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Posted on GitHub.")).toBeInTheDocument();
  });

  /** The strip's Review badge, as a number. */
  const badgeCount = async () => {
    const strip = screen.getByRole("navigation", { name: "Main" });
    const badge = await within(strip).findByRole("link", { name: /^Review, \d+ to review$/ });
    return Number(/(\d+) to review/.exec(badge.getAttribute("aria-label") ?? "")?.[1]);
  };

  it("counts them: the page and the badge agree", async () => {
    renderApp("/review", mavu);
    const all = await screen.findAllByTestId("review-entry");
    expect(github()).toHaveLength(8);
    expect(screen.getByTestId("review-count")).toHaveTextContent(`${all.length} wait on you`);
    await waitFor(async () => expect(await badgeCount()).toBe(all.length));
  });

  it("counts them: the pill says the badge's number", async () => {
    renderApp("/", mavu);
    const pill = await screen.findByTestId("needs-you");
    const count = await badgeCount();
    expect(count).toBeGreaterThanOrEqual(8);
    expect(pill).toHaveTextContent(`${count} things need you`);
  });

  it("one by one steps through them too", async () => {
    renderApp("/review?focus=github:00000014-0000-4000-8000-000007400003", mavu);
    await waitFor(() => expect(screen.getAllByTestId("review-entry")).toHaveLength(1));
    expect(screen.getByTestId("review-entry")).toHaveTextContent("Ready to merge: Add the chat tabs");
  });
});
