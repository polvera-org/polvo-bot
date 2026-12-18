import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { CHAT, CHILD, CHILD_CHAT, REVIEW } from "../src/mock/fixtures/orchestration";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";

const polvera = { spaceId: SPACE.polvera };
const roster = () => screen.findByRole("complementary", { name: "Agents" });

/** A JSON call to the mock, as the app makes it, in the polvera space. */
function api(server: ReturnType<typeof renderApp>["server"], path: string, init: RequestInit = {}) {
  return server.fetch(`/api${path}`, {
    ...init,
    headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
  });
}

describe("the chat list: chats grouped per agent", () => {
  it("has a closed fold per agent and no count on the row; opening it lists the chats", async () => {
    const u = user();
    renderApp("/", polvera);
    const list = await roster();
    const link = await within(list).findByRole("link", { name: /^Zine Editor/ });
    expect(within(list).queryByRole("button", { name: /other chats/ })).toBeNull();
    expect(within(list).queryByTestId("agent-chat-count")).toBeNull();
    expect(within(list).queryByRole("link", { name: /Cover ideas for issue 3/ })).toBeNull();
    const group = link.closest<HTMLElement>("[data-testid=roster-agent]")!;
    // Seven open chats besides the main one (and one archived): the fold shows the main chat and
    // the five newest, then the link to all of them.
    await u.click(within(group).getByRole("button", { name: "Zine Editor: show chats" }));
    expect(within(group).getAllByTestId("fold-chat")).toHaveLength(6);
    expect(within(group).getByRole("button", { name: "See all chats" })).toBeInTheDocument();
  });

  it("the agent's row opens its last chat, and links to its page", async () => {
    const u = user();
    const { router } = renderApp("/", polvera);
    const list = await roster();
    const link = await within(list).findByRole("link", { name: /^Zine Editor/ });
    expect(link).toHaveAttribute("href", `/agents/${AGENT.polZine}`);
    await u.click(link);
    // The newest chat the owner wrote in, not the main chat: "Cover ideas for issue 3", 40
    // minutes ago.
    expect(router.state.location.pathname).toBe(`/chat/${CHAT.zineCover}`);
  });

  it("shows how many runs are going, and how many wait", async () => {
    renderApp("/", polvera);
    const meter = await screen.findByTestId("slot-meter");
    expect(meter).toHaveTextContent("5 running · 2 waiting");
  });
});

describe("one agent's chats", () => {
  it("lists them with the main chat first, keeps the archived apart, and starts a new one", async () => {
    const u = user();
    const { router } = renderApp(`/chats/${AGENT.polZine}`, polvera);
    await screen.findByRole("heading", { level: 1, name: "Chats with Zine Editor" });
    const rows = await screen.findAllByTestId("agent-chat");
    expect(rows).toHaveLength(8);
    expect(rows[0]).toHaveTextContent("(main chat)");
    // The main chat has no options: it can be neither renamed nor archived.
    expect(within(rows[0]!).queryByRole("button", { name: /options/ })).toBeNull();

    await u.click(screen.getByRole("radio", { name: "Archived" }));
    await waitFor(() => expect(screen.getAllByTestId("agent-chat")).toHaveLength(1));
    expect(screen.getByTestId("agent-chat")).toHaveTextContent("Old tagline brainstorm");

    // The page's own button names the agent; the top bar's "+" is "New chat" and opens a menu.
    expect(screen.getAllByRole("button", { name: "New chat" })).toHaveLength(1);
    // A long agent name must not stretch the bar: the label can end in an ellipsis
    // (page-scaffold.css), and the full text stays in the name and the title.
    const start = screen.getByRole("button", { name: "New chat with Zine Editor" });
    expect(start).toHaveClass("page-primary");
    expect(start).toHaveAttribute("title", "New chat with Zine Editor");
    expect(start.querySelector(".page-primary__label")).toHaveTextContent(
      "New chat with Zine Editor",
    );
    await u.click(start);
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/chat\//));
    expect(await screen.findByText("Say hello to Zine Editor")).toBeInTheDocument();
  });

  it("the mock refuses to archive or rename a main chat", async () => {
    const { server } = renderApp("/", polvera);
    const res = await api(server, `/threads/${threadOf(AGENT.polZine)}`, {
      method: "PATCH",
      body: JSON.stringify({ archived: true }),
    });
    expect(res.status).toBe(409);
    expect(
      ((await res.json()) as { error: { details?: { reason?: string } } }).error.details?.reason,
    ).toBe("default_chat");
  });
});

describe("a lead's chat and its children", () => {
  it("sums the children up in the status line, and opens a row each with what it changed", async () => {
    const u = user();
    // `resume: false`: the working child stays at work, as the fixture left it.
    renderApp(`/chat/${CHAT.leadSprint}`, { ...polvera, resume: false });
    const summary = await screen.findByTestId("status-helpers", {}, { timeout: 3000 });
    expect(summary).toHaveAccessibleName(/^6 helpers: /);
    // The merged, closed child is left out of the count and the rows.
    expect(summary).not.toHaveAccessibleName(/closed/);
    expect(summary).toHaveTextContent("6 helpers · 1 waiting for you");
    expect(summary.closest(".thread-foot")?.querySelector(":scope > section.children-strip")).toBeNull();
    await u.click(summary);
    const strip = await screen.findByRole("dialog", { name: "Helpers" });
    const rows = within(strip).getAllByTestId("child-row");
    expect(rows).toHaveLength(6);
    expect(rows.some((r) => r.textContent?.includes("Fix image paths in chapter 4"))).toBe(false);
    const byTitle = (t: string) => rows.find((r) => r.textContent?.includes(t))!;
    // Working: can be stopped, not merged.
    const running = byTitle("Check the sources in chapter 3");
    expect(within(running).getByRole("button", { name: "Stop" })).toBeInTheDocument();
    expect(within(running).queryByRole("button", { name: "Merge" })).toBeNull();
    // Reported: the owner can merge it from here.
    expect(
      within(byTitle("Proofread chapter 4")).getByRole("button", { name: "Merge" }),
    ).toBeInTheDocument();
    // Over the limit: waits in the review queue, and says so.
    expect(
      within(byTitle("Restructure chapter 2")).getByRole("link", { name: "Open the review" }),
    ).toHaveAttribute("href", "/review");
    // Conflicts: how far behind it is, in the facts.
    expect(byTitle("Rewrite the glossary")).toHaveTextContent(/behind/);
  });

  it("stopping a working child stops it", async () => {
    const u = user();
    // `resume: false`: the working child stays at work, as the fixture left it.
    renderApp(`/chat/${CHAT.leadSprint}`, { ...polvera, resume: false });
    await u.click(await screen.findByTestId("status-helpers", {}, { timeout: 3000 }));
    const strip = await screen.findByRole("dialog", { name: "Helpers" });
    const running = within(strip)
      .getAllByTestId("child-row")
      .find((r) => r.textContent?.includes("Check the sources in chapter 3"))!;
    await u.click(within(running).getByRole("button", { name: "Stop" }));
    expect(await screen.findByText("Stopped Check the sources in chapter 3.")).toBeInTheDocument();
  });

  it("closes a finished child after its confirmation, without losing the desktop list", async () => {
    const u = user();
    renderApp(`/chat/${CHAT.leadSprint}`, { ...polvera, resume: false });
    await u.click(await screen.findByTestId("status-helpers", {}, { timeout: 3000 }));
    const strip = await screen.findByRole("dialog", { name: "Helpers" });
    const row = within(strip)
      .getAllByTestId("child-row")
      .find((r) => r.textContent?.includes("Proofread chapter 4"))!;
    await u.click(within(row).getByRole("button", { name: "Close" }));
    const confirm = await screen.findByRole("dialog", { name: "Close Proofread chapter 4?" });
    expect(strip).toBeInTheDocument();
    // The popover's layer sits above the modal's: it steps down while its confirmation is open.
    expect(strip).toHaveClass("is-confirming");
    // By keyboard: focus starts on Cancel, Tab reaches "Close it".
    expect(within(confirm).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await u.tab();
    expect(within(confirm).getByRole("button", { name: "Close it" })).toHaveFocus();
    await u.keyboard("{Enter}");
    expect(await screen.findByText("Closed Proofread chapter 4.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Close Proofread chapter 4?" })).toBeNull());
    await waitFor(() => expect(within(strip).queryByText("Proofread chapter 4")).toBeNull());
    expect(within(strip).getAllByTestId("child-row")).toHaveLength(5);
    expect(strip).not.toHaveClass("is-confirming");
    // The row and its Close button are gone: focus goes back to the trigger, not to the page.
    await waitFor(() => expect(screen.getByTestId("status-helpers")).toHaveFocus());
  });

  it("prints the lead's news about its children in the conversation", async () => {
    renderApp(`/chat/${CHAT.leadSprint}`, polvera);
    expect(
      (await screen.findAllByTestId("child-note", {}, { timeout: 3000 })).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByTestId("child-started-card").length).toBeGreaterThan(0);
  });

  it("a child's chat links back to the chat that started it, and a queued one says its place", async () => {
    renderApp(`/chat/${CHILD_CHAT.queued}`, polvera);
    const parent = await screen.findByTestId("parent-link", {}, { timeout: 3000 });
    // In the top bar, named after the lead's chat (child-chat-header.test.tsx clicks it).
    expect(parent).toHaveTextContent("Chapter 4 sprint");
    expect(parent).toHaveAccessibleName(/^Back to .*Chapter 4 sprint/);
    expect((await screen.findAllByText(/Queued, 2 ahead/)).length).toBeGreaterThan(0);
    // A child's chat has no helpers affordance of its own.
    expect(screen.queryByTestId("status-helpers")).toBeNull();
  });

  it("the mock will not merge a child that is still working", async () => {
    const { server } = renderApp("/", polvera);
    const res = await api(server, `/children/${CHILD.running}/merge`, { method: "POST" });
    expect(res.status).toBe(409);
    expect(
      ((await res.json()) as { error: { details?: { reason?: string } } }).error.details?.reason,
    ).toBe("child_busy");
  });
});

describe("the review queue", () => {
  // What waits on the owner: an open pull request is listed apart, under way (#499).
  const entries = () =>
    screen.getAllByTestId("review-entry").filter((e) => !e.closest(".review-underway"));
  const entryOf = (t: string) => entries().find((e) => e.textContent?.includes(t));
  const kindsOf = (list: HTMLElement[]) => list.map((e) => e.dataset.kind);

  it("lists one queue of every kind, blocking first, and the badge and the pill show its count", async () => {
    renderApp("/review", polvera);
    await screen.findByRole("heading", { level: 1, name: "Review" });
    const list = await screen.findAllByTestId("review-entry");
    expect(new Set(kindsOf(list))).toEqual(new Set(["approval", "merge", "pr_tick"]));
    // What holds a run or an automation step comes first, and says so.
    const blocking = list.filter((e) => within(e).queryByTestId("review-blocking"));
    expect(blocking.length).toBeGreaterThanOrEqual(2);
    expect(list.slice(0, blocking.length)).toEqual(blocking);
    const auto = entryOf("Apply Reviewer's notes")!;
    expect(auto).toHaveTextContent("From the automation Friday lesson review");
    expect(within(auto).getByTestId("review-blocking")).toHaveTextContent("Holding an automation");

    const over = entryOf("Merge Restructure chapter 2 into Chapter 4 sprint")!;
    expect(over).toHaveTextContent(/past the limit of 1,000/);
    expect(entryOf("Merge Add a link check to the book build")).toHaveTextContent(
      "Changes the scripts in package.json",
    );
    // Every entry waits on the owner, but an open pull request: it waits for its merge on
    // GitHub, under way (#499).
    const below = within(screen.getByRole("region", { name: "Under way" })).getAllByTestId(
      "review-entry",
    );
    expect(kindsOf(below)).toEqual(["pr_tick"]);
    expect(below[0]).toHaveTextContent("Waiting for a merge");
    const count = list.length - below.length;
    expect(screen.getByTestId("review-count")).toHaveTextContent(`${count} wait on you`);
    const dock = screen.getByRole("navigation", { name: "Main" });
    await waitFor(() =>
      expect(within(dock).getByRole("link", { name: /Review/ })).toHaveTextContent(String(count)),
    );
    // The sidebar's pill counts the same, and steps aside on the page it would open.
    expect(within(await roster()).queryByTestId("needs-you")).toBeNull();
  });

  it("a child that ended with changes and no pull request is its lead's: no entry for it (#517)", async () => {
    renderApp("/review", polvera);
    await screen.findAllByTestId("review-entry");
    // Stacked and ready to merge, stacked and failed with changes, a copy nobody could read, and
    // an independent one with changes and a remote: none of them asks the owner anything.
    for (const title of [
      "Proofread chapter 4",
      "Speed up the book build",
      "List the broken references",
      "Add the publisher's citation examples",
    ])
      expect(entryOf(title)).toBeUndefined();
    const page = document.body;
    expect(page).not.toHaveTextContent("Ready for a pull request");
    expect(page).not.toHaveTextContent("Ask for its pull request");
    expect(screen.queryByRole("button", { name: "Ask for its pull request" })).toBeNull();
  });

  it("an automation's approval: Allow answers it and it leaves the queue", async () => {
    const u = user();
    renderApp("/review", polvera);
    await screen.findAllByTestId("review-entry");
    await u.click(
      within(entryOf("Apply Reviewer's notes")!).getByRole("button", { name: "Allow" }),
    );
    await waitFor(() => expect(entryOf("Apply Reviewer's notes")).toBeUndefined());
  });

  it("send back needs a note; approve merges and the entry leaves the queue", async () => {
    const u = user();
    renderApp("/review", polvera);
    await screen.findAllByTestId("review-entry");
    const over = entryOf("Restructure chapter 2")!;
    await u.click(within(over).getByRole("button", { name: "Send back…" }));
    const dialog = await screen.findByRole("dialog", {
      name: /Send "Restructure chapter 2" back\?/,
    });
    await u.click(within(dialog).getByRole("button", { name: "Send back" }));
    expect(
      within(dialog).getByText("Write what should change. The child reads it."),
    ).toBeInTheDocument();
    await u.type(within(dialog).getByLabelText("What should change?"), "Split it in two.");
    await u.click(within(dialog).getByRole("button", { name: "Send back" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(entryOf("Restructure chapter 2")).toBeUndefined());

    const sensitive = entryOf("Add a link check to the book build")!;
    await u.click(within(sensitive).getByRole("button", { name: "Approve and merge" }));
    await waitFor(() => expect(entryOf("Add a link check to the book build")).toBeUndefined());
  });

  it("one by one: one entry at a time, Next and the arrow keys step, a decision moves on", async () => {
    const u = user();
    const { router } = renderApp("/review", polvera);
    await screen.findAllByTestId("review-entry");
    const total = entries().length;
    await u.click(screen.getByRole("radio", { name: "One by one" }));
    await waitFor(() => expect(entries()).toHaveLength(1));
    const where = () => screen.getByText(/^\d+ of \d+$/);
    expect(where()).toHaveTextContent(`1 of ${total}`);
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    await u.click(screen.getByRole("button", { name: "Next" }));
    expect(where()).toHaveTextContent(`2 of ${total}`);
    await u.keyboard("{ArrowRight}");
    expect(where()).toHaveTextContent(`3 of ${total}`);
    await u.keyboard("{ArrowLeft}");
    expect(where()).toHaveTextContent(`2 of ${total}`);

    // Straight to an entry, by its address: deciding it shows the next one.
    await router.navigate(`/review?focus=merge:${REVIEW.sensitive}`);
    await waitFor(() => expect(entries()[0]).toHaveTextContent("Add a link check to the book build"));
    await u.click(within(entries()[0]!).getByRole("button", { name: "Approve and merge" }));
    await waitFor(() =>
      expect(entries()[0]).not.toHaveTextContent("Add a link check to the book build"),
    );
    expect(entries()).toHaveLength(1);
    expect(router.state.location.search).toMatch(/^\?focus=/);
    expect(router.state.location.search).not.toContain(REVIEW.sensitive);

    await u.click(screen.getByRole("radio", { name: "List" }));
    await waitFor(() => expect(entries().length).toBe(total - 1));
  });
});

describe("settings for leads", () => {
  it("shows the four numbers and saves a change", async () => {
    const u = user();
    renderApp("/settings/leads", polvera);
    const helpers = await screen.findByLabelText("Helpers per lead chat");
    expect(helpers).toHaveValue("5");
    expect(screen.getByLabelText("Most changed lines a lead merges on its own")).toHaveValue(
      "1000",
    );
    expect(screen.getByLabelText("Most changed files a lead merges on its own")).toHaveValue("25");
    expect(screen.getByLabelText("Most conflicted files a lead fixes itself")).toHaveValue("5");
    await u.clear(helpers);
    await u.type(helpers, "x");
    expect(await screen.findByText("Use a whole number, like 5.")).toBeInTheDocument();
    await u.clear(helpers);
    await u.type(helpers, "3");
    await u.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();
  });

  it("a folder shows its check command and edits it", async () => {
    const u = user();
    renderApp("/settings/workspaces", polvera);
    // Each folder's checks wait under its own Advanced.
    await screen.findByRole("button", { name: "More for book" });
    for (const toggle of screen.getAllByRole("button", { name: /^Advanced/ })) await u.click(toggle);
    const lines = await screen.findAllByTestId("check-command");
    expect(
      lines.some((l) => l.textContent === "Checks before merging: pnpm turbo run typecheck test"),
    ).toBe(true);
    await u.click(screen.getByRole("button", { name: "More for book" }));
    await u.click(await screen.findByRole("menuitem", { name: "Check command…" }));
    const dialog = await screen.findByRole("dialog", { name: "Checks for book" });
    const field = within(dialog).getByLabelText("Check command");
    expect(field).toHaveValue("pnpm turbo run typecheck test");
    await u.clear(field);
    await u.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId("check-command")
          .filter((l) => l.textContent === "No checks before merging"),
      ).toHaveLength(screen.getAllByTestId("check-command").length),
    );
  });

  it("the agent editor has a Can lead switch, on for a lead", async () => {
    const u = user();
    renderApp(`/agents/${AGENT.polLesson}/edit`, polvera);
    await screen.findByRole("heading", { level: 1, name: /^Edit / });
    await u.click(await screen.findByRole("button", { name: /Advanced/ }));
    expect(await screen.findByRole("switch", { name: /Can lead/ })).toBeChecked();
  });
});

it("requires explicit approval when the proposal target changed", async () => {
  const { server } = renderApp("/review", { spaceId: SPACE.mavu });
  const rows = server.db.table<{ id: string; kind: string; drifted: boolean; state: string }>(
    "change_proposals",
  );
  // A hire has no target to drift: take the first proposal that has one.
  const proposal = rows.all().find((r) => r.kind !== "agent_hire")!;
  rows.update(proposal.id, { drifted: true });
  const u = user();
  await u.click(await screen.findByRole("button", { name: /^Changes/ }));
  expect(
    await screen.findByText("The target changed since this proposal was opened."),
  ).toBeVisible();
  await u.click(screen.getByRole("button", { name: "Apply anyway" }));
  await waitFor(() => expect(rows.get(proposal.id)?.state).toBe("approved"));
});
