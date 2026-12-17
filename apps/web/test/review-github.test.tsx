import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { SPACE } from "../src/mock/fixtures/ids";
import { renderApp } from "./helpers";

/*
 * The Review page's GitHub entries (github-autofix design 2.6), on the mock's Mavu space: one per
 * row of the design's table (Polvo never merges; github-loop design §5 answers a question here, with
 * its options, a note and a retry of the post on GitHub; every other entry can be dismissed, and a
 * stopped one, a failed fix or used rounds run again, #153), each opening its page on GitHub in a
 * new tab, and counted with everything else, so the page, the strip's badge and the sidebar's pill
 * agree. jsdom only: the look in light and dark and at 390px
 * is a browser check.
 */
const mavu = { spaceId: SPACE.mavu };
const github = () => screen.getAllByTestId("review-entry").filter((e) => e.dataset.kind === "github");
const entryOf = (t: string) => github().find((e) => e.textContent?.includes(t))!;

describe("GitHub on the review page", () => {
  it("lists each row of the table, opening GitHub in a new tab; each one that waits has a button that settles it", async () => {
    renderApp("/review", mavu);
    await screen.findAllByTestId("review-entry");
    // Oldest first, as every entry that holds nothing.
    expect(github().map((e) => e.querySelector("h2")?.textContent)).toEqual([
      "Stopped: Load the lyrics view",
      "Stopped: Tune the playlist cache",
      "Stopped: Rework the audio pipeline",
      "Needs your decision: Cache the playlist per device",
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
      // Nothing that waits on the owner is left without a way to settle it here.
      expect(names).not.toEqual([]);
      if (/Stopped:|Needs your decision|Fix did not pass its checks|Fix rounds used/.test(e.textContent ?? ""))
        expect(names).toEqual(["Try again", "Dismiss"]);
      else if (!e.textContent?.includes("Question for you")) expect(names).toEqual(["Dismiss"]);
      else {
        expect(names).toContain("Send answer");
        expect(names).not.toContain("Dismiss");
        expect(names).not.toContain("Try again");
      }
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
      "Today's 10 fix runs for this repo are used. More tomorrow.",
    );
    expect(entryOf("Answered, not started")).toHaveTextContent("Stuck");
    expect(entryOf("Fix did not pass its checks")).toHaveTextContent("Its checks failed.");
    expect(entryOf("Fix did not pass its checks").className).toContain("review-item--problem");
    expect(entryOf("Ready to merge")).toHaveTextContent("Needs you");
    // A finding that needs a person states the finding, and is not the loop's "nothing to do yet" (#542).
    const person = entryOf("Needs your decision");
    expect(person).toHaveTextContent("Cache entries outlive the signed-in account");
    expect(person).toHaveTextContent("only a person can decide");
    expect(person).not.toHaveTextContent("Nothing to do yet");
  });

  it("answers a question here: the recommended option chosen, a note, sent once", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/review", mavu);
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
    expect(github()).toHaveLength(9);
    // The Review page's decision log keeps the note with the answer (#754).
    await waitFor(() =>
      expect(
        server.db.table<{ id: string; action: string; note?: string | null; choice?: string | null }>("reviewDecisions").all(),
      ).toContainEqual(expect.objectContaining({ action: "answer", choice: "Per account", note: "Sync them later." }),
      ),
    );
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
    await user.click(within(stopped).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Trying again.")).toBeInTheDocument();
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
    await user.click(within(entryOf(`Stopped: ${CAP}`)).getByRole("button", { name: "Try again" }));
    // The entry's "Last stop" row says the same sentence, so the toast is the second one.
    await waitFor(() => expect(screen.getAllByText("This pull request had its 10 reviews.").length).toBeGreaterThan(1));
    expect(screen.queryByText("Trying again.")).not.toBeInTheDocument();
    await waitFor(() => expect(within(entryOf(`Stopped: ${CAP}`)).getByRole("button", { name: "Try again" })).toBeEnabled());
    expect(within(waitingList()).getByText(`Stopped: ${CAP}`)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Under way" })).not.toBeInTheDocument();
    expect(screen.getByTestId("review-count")).toHaveTextContent(`${total} wait on you`);
  });

  it("one by one: Try again there too, and the next entry takes its place", async () => {
    const user = userEvent.setup();
    renderApp("/review?focus=github:00000014-0000-4000-8000-000007400007", mavu);
    await waitFor(() => expect(within(waitingList()).getAllByTestId("review-entry")).toHaveLength(1));
    const focused = () => within(waitingList()).getByTestId("review-entry");
    expect(focused()).toHaveTextContent(`Stopped: ${LARGE}`);
    await user.click(within(focused()).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Trying again.")).toBeInTheDocument();
    await waitFor(() => expect(focused()).not.toHaveTextContent(LARGE));
    expect(focused()).not.toHaveTextContent(`In the loop: ${LARGE}`);
    expect(within(underWay()).getByTestId("review-entry")).toHaveTextContent(`In the loop: ${LARGE}`);
  });

  it("one by one: a review skipped again keeps the entry in front", async () => {
    const user = userEvent.setup();
    renderApp("/review?focus=github:00000014-0000-4000-8000-000007400008", mavu);
    await waitFor(() => expect(within(waitingList()).getAllByTestId("review-entry")).toHaveLength(1));
    const focused = () => within(waitingList()).getByTestId("review-entry");
    await user.click(within(focused()).getByRole("button", { name: "Try again" }));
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
    // The toast's button, not the entries' own "Try again".
    const toasts = screen.getByRole("status", { name: "Notifications" });
    await user.click(within(toasts).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Posted on GitHub.")).toBeInTheDocument();
  });

  /** The strip's Review badge, as a number. */
  const badgeCount = async () => {
    const strip = screen.getByRole("navigation", { name: "Main" });
    const badge = await within(strip).findByRole("link", { name: /^Review, \d+ to review$/ });
    return Number(/(\d+) to review/.exec(badge.getAttribute("aria-label") ?? "")?.[1]);
  };

  const FAILED = "Load the lyrics view";

  it("a failed automation run says why it stopped, and is dismissed: gone, the count and the badge drop", async () => {
    const user = userEvent.setup();
    renderApp("/review", mavu);
    const total = (await screen.findAllByTestId("review-entry")).length;
    await waitFor(async () => expect(await badgeCount()).toBe(total));
    const failed = entryOf(`Stopped: ${FAILED}`);
    expect(failed).toHaveTextContent("That agent does not exist.");
    await user.click(within(failed).getByRole("button", { name: "Dismiss" }));
    expect(await screen.findByText("Dismissed.")).toBeInTheDocument();
    await waitFor(() => expect(github().some((e) => e.textContent?.includes(FAILED))).toBe(false));
    expect(screen.getByTestId("review-count")).toHaveTextContent(`${total - 1} wait on you`);
    await waitFor(async () => expect(await badgeCount()).toBe(total - 1));
    // Gone for good: nothing of it is left under way either.
    expect(screen.queryByRole("region", { name: "Under way" })).not.toBeInTheDocument();
  });

  it("every other entry but the question is dismissed too, one after the other", async () => {
    const user = userEvent.setup();
    renderApp("/review", mavu);
    const total = (await screen.findAllByTestId("review-entry")).length;
    const dismissable = github().filter((e) => !e.textContent?.includes("Question for you"));
    const titles = dismissable.map((e) => e.querySelector("h2")!.textContent);
    expect(titles).toHaveLength(9);
    for (const [k, title] of titles.entries()) {
      await user.click(within(entryOf(title)).getByRole("button", { name: "Dismiss" }));
      await waitFor(() => expect(github().some((e) => e.querySelector("h2")?.textContent === title)).toBe(false));
      expect(screen.getByTestId("review-count")).toHaveTextContent(new RegExp(`^${total - k - 1} waits? on you`));
    }
    expect(github().map((e) => e.querySelector("h2")?.textContent)).toEqual([
      "Question for you: Keep chat tabs across reloads",
    ]);
    await waitFor(async () => expect(await badgeCount()).toBe(total - 9));
  });

  it("one by one: Dismiss leaves the queue and the next entry takes its place", async () => {
    const user = userEvent.setup();
    renderApp("/review?focus=github:00000014-0000-4000-8000-000007400009", mavu);
    await waitFor(() => expect(within(waitingList()).getAllByTestId("review-entry")).toHaveLength(1));
    const focused = () => within(waitingList()).getByTestId("review-entry");
    expect(focused()).toHaveTextContent(`Stopped: ${FAILED}`);
    const total = Number(/(\d+) wait on you/.exec(screen.getByTestId("review-count").textContent ?? "")?.[1]);
    await user.click(within(focused()).getByRole("button", { name: "Dismiss" }));
    expect(await screen.findByText("Dismissed.")).toBeInTheDocument();
    await waitFor(() => expect(focused()).not.toHaveTextContent(FAILED));
    expect(screen.getByTestId("review-count")).toHaveTextContent(`${total - 1} wait on you`);
    await waitFor(async () => expect(await badgeCount()).toBe(total - 1));
  });

  it("one by one: a fix to merge is dismissed there too", async () => {
    const user = userEvent.setup();
    renderApp("/review?focus=github:00000014-0000-4000-8000-000007400004", mavu);
    await waitFor(() => expect(within(waitingList()).getAllByTestId("review-entry")).toHaveLength(1));
    const focused = () => within(waitingList()).getByTestId("review-entry");
    expect(focused()).toHaveTextContent("Fix to merge: Sort the settings list");
    await user.click(within(focused()).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(focused()).not.toHaveTextContent("Fix to merge: Sort the settings list"));
    expect(github().some((e) => e.textContent?.includes("Sort the settings list"))).toBe(false);
  });

  it("a failed automation run and a failed fix are tried again: under way, not counted as decisions", async () => {
    const user = userEvent.setup();
    renderApp("/review", mavu);
    const total = (await screen.findAllByTestId("review-entry")).length;
    await user.click(within(entryOf(`Stopped: ${FAILED}`)).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Trying again.")).toBeInTheDocument();
    await waitFor(() => expect(within(waitingList()).queryByText(`Stopped: ${FAILED}`)).not.toBeInTheDocument());
    const moved = within(underWay()).getByTestId("review-entry");
    expect(moved).toHaveTextContent(`In the loop: ${FAILED}`);
    expect(moved).toHaveTextContent("In progress");
    expect(within(moved).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByTestId("review-count")).toHaveTextContent(`${total - 1} wait on you`);
    expect(screen.getByText(`0 of ${total - 1} decided`)).toBeInTheDocument();

    await user.click(within(entryOf("Fix did not pass its checks")).getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(within(underWay()).getByText("In the loop: Move sessions to Postgres")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("review-count")).toHaveTextContent(`${total - 2} wait on you`);
  });

  it("counts them: the page and the badge agree", async () => {
    renderApp("/review", mavu);
    const all = await screen.findAllByTestId("review-entry");
    expect(github()).toHaveLength(10);
    expect(screen.getByTestId("review-count")).toHaveTextContent(`${all.length} wait on you`);
    await waitFor(async () => expect(await badgeCount()).toBe(all.length));
  });

  it("counts them: the pill says the badge's number", async () => {
    renderApp("/", mavu);
    const pill = await screen.findByTestId("needs-you");
    const count = await badgeCount();
    expect(count).toBeGreaterThanOrEqual(9);
    expect(pill).toHaveTextContent(`${count} things need you`);
  });

  it("one by one steps through them too", async () => {
    renderApp("/review?focus=github:00000014-0000-4000-8000-000007400003", mavu);
    await waitFor(() => expect(screen.getAllByTestId("review-entry")).toHaveLength(1));
    expect(screen.getByTestId("review-entry")).toHaveTextContent("Ready to merge: Add the chat tabs");
  });
});
