import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { FinalReport, ProposalDto, SessionDto } from "@polvo/shared";
import { ToastProvider } from "@polvo/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it } from "vitest";

import { spaceKey } from "../src/api/queryClient";
import { UNKNOWN_AGENT } from "../src/lib/agents";
import { childNext, proposalStatus } from "../src/lib/children";
import { SPACE } from "../src/mock/fixtures/ids";
import { CHAT, CHILD_CHAT } from "../src/mock/fixtures/orchestration";
import { PROPOSALS } from "../src/mock/domains/proposals";
import { PROPOSAL, proposals } from "../src/mock/fixtures/proposals";
import { ChangesCard } from "../src/routes/chat/cards";
import { ChatEnvContext, type ChatEnv } from "../src/routes/chat/env";
import { newRunView, type RunView } from "../src/routes/chat/run";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";

/*
 * Pull request proposals in the web (pr-proposals design 2.8): the stack above a lead chat's
 * message box, the helpers' rows, a child's changes card and the review page, on the mock
 * (`mock/domains/proposals.ts`, fixtures in `mock/fixtures/proposals.ts`).
 */

const polvera = { spaceId: SPACE.polvera };

afterEach(() => setActiveSpaceId(null));

/**
 * The lead chat's stack: in the Changes sheet, which the line under the message box opens.
 * `summary` is that line: it no longer counts the stack (#650); it names the chat's own open
 * pull request, and the sheet under it holds the proposals until #675.
 */
async function openStack(threadId: string) {
  const u = user();
  renderApp(`/chat/${threadId}`, { ...polvera, resume: false });
  const summary = await screen.findByTestId("status-line", {}, { timeout: 3000 });
  await u.click(await screen.findByTestId("status-open", {}, { timeout: 3000 }));
  const stack = await screen.findByTestId("proposal-stack", {}, { timeout: 3000 });
  const card = (title: string) =>
    within(stack)
      .getAllByTestId("proposal")
      .find((c) => c.textContent?.includes(title))!;
  return { u, stack, summary, card };
}

describe("the stack in a lead's chat", () => {
  it("shows the stack bottom first, what goes where, and the agent's text as plain text", async () => {
    const { stack, summary, card } = await openStack(CHAT.leadSprint);
    // The line no longer counts the stack (#650): it names this chat's own open pull request.
    expect(summary).toHaveTextContent("Pull request #42 open");
    expect(summary).not.toHaveTextContent(/wait for your OK/);
    // Nothing about pull requests stands above the message box any more.
    expect(stack.closest('[role="dialog"]')).toHaveAccessibleName("Changes");
    const cards = within(stack).getAllByTestId("proposal");
    expect(cards).toHaveLength(2);
    const [lower, upper] = cards as [HTMLElement, HTMLElement];
    expect(lower).toHaveTextContent("Chapter 4: proofreading, glossary and image paths");
    expect(lower).toHaveTextContent("polvo/chapter-4-sprint → main");
    expect(lower).toHaveTextContent("Written by Lesson Writer. Unverified.");
    expect(lower).toHaveTextContent("10 files, 277 lines");
    expect(upper).toBe(card("Chapter 4 exercises: one right answer each"));
    expect(upper).toHaveTextContent(
      "polvo/tighten-the-chapter-4-exercises → polvo/chapter-4-sprint · on top of Chapter 4: proofreading",
    );
    expect(upper).toHaveTextContent(
      /When Chapter 4: proofreading.* merges, this one switches its base to main/,
    );
    expect(upper).toHaveTextContent("Written by Reviewer. Unverified.");
    // Where it came from: a link to the child's chat.
    expect(
      within(upper).getByRole("link", { name: "Tighten the chapter 4 exercises" }),
    ).toHaveAttribute("href", `/chat/${CHILD_CHAT.exercises}`);
    // The markdown link an agent wrote stays text: no link to follow.
    const body = within(upper).getByRole("region", { name: /Description of/ });
    expect(body).toHaveTextContent("[the answer key](https://example.com/answer-key)");
    expect(within(upper).queryByRole("link", { name: /answer key/ })).toBeNull();
    // Its lines are kept as written: the newlines reach the page, and the style keeps them.
    expect(body.textContent).toBe(
      "Every exercise in chapter 4 has one right answer and a worked solution.\n\nSee [the answer key](https://example.com/answer-key) for the reasoning.",
    );
    const css = readFileSync(
      join(import.meta.dirname, "../src/routes/chat/proposals.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "");
    expect(/\.proposal__body\s*\{([^}]*)\}/.exec(css)?.[1]).toMatch(/white-space:\s*pre-wrap/);
  });

  it("Approve stack lists what goes out, asks first, then sends both bottom-up", async () => {
    const { u, stack } = await openStack(CHAT.leadSprint);
    await u.click(within(stack).getByRole("button", { name: "Approve stack" }));
    const dialog = await screen.findByRole("dialog", { name: "Approve these 2 pull requests?" });
    const items = within(dialog).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("Chapter 4: proofreading, glossary and image paths");
    expect(items[0]).toHaveTextContent("polvo/chapter-4-sprint → main");
    expect(items[1]).toHaveTextContent("Chapter 4 exercises: one right answer each");
    expect(dialog).toHaveTextContent("switches its base to where the lower one went, by itself");
    await u.click(within(dialog).getByRole("button", { name: "Approve 2" }));
    expect(await screen.findByText("Approved 2. They go out bottom first.")).toBeInTheDocument();
    await waitFor(() =>
      expect(within(stack).queryAllByRole("button", { name: "Approve" })).toHaveLength(0),
    );
  });

  it("edit changes the title; reject takes a note and blocks the one on top", async () => {
    const { u, stack, card } = await openStack(CHAT.leadSprint);
    await u.click(within(card("Chapter 4: proofreading")).getByRole("button", { name: "Edit" }));
    const edit = await screen.findByRole("dialog", { name: "Edit the pull request" });
    const title = within(edit).getByLabelText("Title");
    await u.clear(title);
    await u.click(within(edit).getByRole("button", { name: "Save" }));
    expect(within(edit).getByText("Write a title.")).toBeInTheDocument();
    await u.type(title, "Chapter 4 for Friday");
    await u.click(within(edit).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Edit the pull request" })).toBeNull(),
    );
    expect(
      await within(stack).findByRole("heading", { name: "Chapter 4 for Friday" }),
    ).toBeInTheDocument();

    await u.click(within(card("Chapter 4 for Friday")).getByRole("button", { name: "Reject…" }));
    const reject = await screen.findByRole("dialog", { name: "Reject Chapter 4 for Friday?" });
    await u.type(within(reject).getByLabelText("Note (optional)"), "Not before the exercises.");
    await u.click(within(reject).getByRole("button", { name: "Reject" }));
    expect(await screen.findByText("Rejected. Nothing was pushed.")).toBeInTheDocument();
    // The exercises sat on it: blocked now, with the way out on its card.
    await waitFor(() => expect(card("Chapter 4 exercises").dataset.state).toBe("blocked"));
    expect(
      within(card("Chapter 4 exercises")).getByRole("button", {
        name: "Propose on the base instead",
      }),
    ).toBeInTheDocument();
  });

  it("approving the lower one alone publishes it, and the one on top waits for it", async () => {
    const { u, card } = await openStack(CHAT.leadSprint);
    await u.click(within(card("Chapter 4: proofreading")).getByRole("button", { name: "Approve" }));
    expect(await screen.findByText("Approved. It is being pushed now.")).toBeInTheDocument();
  });

  it("failed retries, blocked proposes on the base, open sends its new commits", async () => {
    const { u, stack, summary, card } = await openStack(CHAT.leadChecks);
    // The open one with new commits, the failed one and the blocked one wait; the ended one does
    // not. The line no longer counts them (#650): its own pull request was merged, so it says
    // only that there are changes to read.
    expect(summary).toHaveTextContent("Changes");
    expect(summary).not.toHaveTextContent(/wait for your OK|Pull request/);
    const failed = card("Book build: link check and image cache");
    expect(failed).toHaveTextContent("GitHub refused the push");
    expect(failed).toHaveTextContent("Changes how the project is built or checked (CI)");
    await u.click(within(failed).getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Approved. It is being pushed now.")).toBeInTheDocument();

    const blocked = card("Cache the resized images between builds");
    expect(blocked).toHaveTextContent("The pull request under it will not land");
    await u.click(within(blocked).getByRole("button", { name: "Propose on the base instead" }));
    expect(await screen.findByText("Proposed on main. It waits for your OK.")).toBeInTheDocument();
    await waitFor(() =>
      expect(card("Cache the resized images between builds").dataset.state).toBe("proposed"),
    );
    expect(card("Cache the resized images between builds")).toHaveTextContent(
      "polvo/cache-the-book-s-images → main",
    );

    const open = card("Citation style guide in the publisher's format");
    expect(within(open).getByRole("link", { name: /Pull request #42/ })).toHaveAttribute(
      "href",
      "https://github.com/example/book/pull/42",
    );
    await u.click(within(open).getByRole("button", { name: "Send the new commits" }));
    expect(await screen.findAllByText("Approved. It is being pushed now.")).not.toHaveLength(0);

    // The ended one: how it ended and its pull request, no buttons.
    const ended = within(stack)
      .getAllByTestId("proposal")
      .find((c) => c.dataset.state === "closed")!;
    expect(ended).toHaveTextContent("Book build: link check");
    expect(ended).toHaveTextContent("Closed");
    expect(within(ended).queryAllByRole("button")).toHaveLength(0);
    expect(within(stack).getByRole("heading", { name: "Ended" })).toBeInTheDocument();
  });
});

describe("a pull request whose branch moved on GitHub", () => {
  it("says so on its card and offers Sync with GitHub instead of a push that would be refused", async () => {
    const u = user();
    const { server } = renderApp(`/chat/${CHAT.leadChecks}`, { ...polvera, resume: false });
    // A fix landed on its branch on GitHub: the server's watcher marks it (github-autofix 2.2).
    const note = "New commits landed on its branch on GitHub (a fix merged into it). Sync with GitHub so this chat has them, then the next update goes out on top of them.";
    server.db
      .table<ProposalDto & { id: string }>(PROPOSALS)
      .update(PROPOSAL.citations, { remoteAhead: true, unpushed: false, note });
    await u.click(await screen.findByTestId("status-open", {}, { timeout: 3000 }));
    const stack = await screen.findByTestId("proposal-stack", {}, { timeout: 3000 });
    const card = () =>
      within(stack)
        .getAllByTestId("proposal")
        .find((c) => c.textContent?.includes("Citation style guide in the publisher's format"))!;
    expect(card()).toHaveTextContent(note);
    expect(within(card()).queryByRole("button", { name: "Send the new commits" })).toBeNull();
    await u.click(within(card()).getByRole("button", { name: "Sync with GitHub" }));
    expect(await screen.findByText("Synced with GitHub. This chat has what landed there.")).toBeInTheDocument();
    await waitFor(() => expect(within(card()).queryByRole("button", { name: "Sync with GitHub" })).toBeNull());
    expect(card()).not.toHaveTextContent(note);
  });
});

describe("a child whose work is proposed on its lead", () => {
  it("its helper row says where its pull request stands and offers no merge", async () => {
    const u = user();
    renderApp(`/chat/${CHAT.leadSprint}`, { ...polvera, resume: false });
    const strip = await screen.findByTestId("children-strip", {}, { timeout: 3000 });
    await u.click(within(strip).getByRole("button", { expanded: false }));
    const row = within(strip)
      .getAllByTestId("child-row")
      .find((r) => r.textContent?.includes("Tighten the chapter 4 exercises"))!;
    expect(await within(row).findByTestId("child-proposal")).toHaveTextContent(
      "Pull request: Waits for your OK",
    );
    expect(within(row).getByTestId("child-next")).toHaveTextContent(
      "Decide on its pull request in Changes, under Pull requests.",
    );
    expect(within(row).queryByRole("button", { name: "Merge" })).toBeNull();
  });

  it("a helper row says its pull request's state once", async () => {
    const u = user();
    renderApp(`/chat/${CHAT.leadChecks}`, { ...polvera, resume: false });
    const strip = await screen.findByTestId("children-strip", {}, { timeout: 3000 });
    await u.click(within(strip).getByRole("button", { expanded: false }));
    const row = within(strip)
      .getAllByTestId("child-row")
      .find((r) => r.textContent?.includes("Update the citation style guide"))!;
    expect(await within(row).findByTestId("child-proposal")).toHaveTextContent(
      "Pull request: New commits to send",
    );
    // Its own state (pull request open) only mirrors the proposal's: not said a second time.
    expect(row).not.toHaveTextContent("Pull request open");
    expect(row).toHaveAccessibleName(/pull request: New commits to send/);
  });

  it("in the demo, its own chat shows where its work went", async () => {
    renderApp(`/chat/${CHILD_CHAT.exercises}`, { ...polvera, resume: false });
    await screen.findByTestId("changes-card", {}, { timeout: 3000 });
    // The lead's stack is read after the card is drawn: the card turns into where the work went.
    await waitFor(() =>
      expect(screen.getByTestId("changes-card")).toHaveTextContent(
        "Proposed as a pull request in Chapter 4 sprint.",
      ),
    );
    const card = screen.getByTestId("changes-card");
    expect(within(card).getByRole("link", { name: /Open the pull requests in Chapter 4 sprint/ })).toHaveAttribute(
      "href",
      `/chat/${CHAT.leadSprint}?prs=open`,
    );
  });

  it("its changes card says so and links to the lead's stack", () => {
    setActiveSpaceId(SPACE.polvera);
    const exercises = proposals().find((p) => p.id === PROPOSAL.exercises)!;
    const { spaceId: _space, ...dto } = exercises;
    const qc = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });
    qc.setQueryData(spaceKey(SPACE.polvera, "proposals", "thread", CHILD_CHAT.exercises), [
      dto satisfies ProposalDto,
    ]);
    qc.setQueryData(spaceKey(SPACE.polvera, "threads", CHAT.leadSprint), {
      id: CHAT.leadSprint,
      title: "Chapter 4 sprint",
    });
    const env: ChatEnv = {
      threadId: CHILD_CHAT.exercises,
      agent: UNKNOWN_AGENT,
      asker: null,
      lookOf: () => UNKNOWN_AGENT,
      session: {
        id: "00000000-0000-4000-8000-000000000001",
        changes: "committed",
        canOpenPr: true,
        prUrl: null,
      } as SessionDto,
      workspaceName: "book",
      readOnly: false,
      say: null,
    };
    const run: RunView = {
      ...newRunView("00000000-0000-4000-8000-000000000002", "succeeded"),
      report: {
        files: [
          { path: "chapter-4.md", status: "modified", additions: 3, deletions: 1, hidden: false },
        ],
      } as FinalReport,
    };
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: (
            <ChatEnvContext.Provider value={env}>
              <ChangesCard run={run} actionable />
            </ChatEnvContext.Provider>
          ),
        },
      ],
      { initialEntries: ["/"] },
    );
    render(
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    const c = within(screen.getByTestId("changes-card"));
    expect(
      c.getByText("Proposed as a pull request in Chapter 4 sprint. It waits for your OK there."),
    ).toBeInTheDocument();
    expect(
      c.getByRole("link", { name: /Open the pull requests in Chapter 4 sprint/ }),
    ).toHaveAttribute("href", `/chat/${CHAT.leadSprint}?prs=open`);
    expect(c.queryByRole("button", { name: /pull request/ })).toBeNull();
  });
});

describe("proposals on the review page", () => {
  // What waits on the owner: an open pull request is listed apart, under way (#499).
  const entries = () =>
    screen.getAllByTestId("review-entry").filter((e) => !e.closest(".review-underway"));
  const entryOf = (t: string) => entries().find((e) => e.textContent?.includes(t));

  it("each has the card's buttons, and every one counts", async () => {
    renderApp("/review", polvera);
    const list = await screen.findAllByTestId("review-entry");
    const props = list.filter((e) => e.dataset.kind === "proposal");
    expect(props).toHaveLength(5);
    const upper = entryOf("Pull request: Chapter 4 exercises")!;
    expect(await within(upper).findByRole("button", { name: "Approve" })).toBeInTheDocument();
    expect(within(upper).getByRole("button", { name: "Edit" })).toBeInTheDocument();
    expect(upper).toHaveTextContent("Written by Reviewer. Unverified.");
    expect(
      await within(entryOf("Pull request: Cache the resized images")!).findByRole("button", {
        name: "Propose on the base instead",
      }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("review-count")).toHaveTextContent(`${entries().length} wait on you`);
  });

  it("one whose card cannot be read can still be rejected from its entry (#224)", async () => {
    const u = user();
    const app = renderApp("/review", polvera);
    const through = app.server.fetch;
    app.server.fetch = (url, init) =>
      String(url).endsWith(`/proposals/${PROPOSAL.checks}`) && (init?.method ?? "GET") === "GET"
        ? Promise.resolve(new Response(JSON.stringify({ error: "boom" }), { status: 500 }))
        : through(url, init);
    await screen.findAllByTestId("review-entry");
    const failed = entryOf("Pull request: Book build: link check")!;
    // The entry's facts stand in for the card, with the way out it offers.
    expect(failed).toHaveTextContent("polvo/book-build-checks-2 → main");
    await u.click(await within(failed).findByRole("button", { name: "Reject" }));
    await waitFor(() => expect(entryOf("Pull request: Book build: link check")).toBeUndefined());
    expect(
      await within(screen.getByRole("status", { name: "Notifications" })).findByText(/Rejected/),
    ).toBeInTheDocument();
  });

  it("one by one: a decision on a proposal moves on to the next", async () => {
    const u = user();
    const { router } = renderApp(`/review?focus=proposal:${PROPOSAL.citations}`, polvera);
    await waitFor(() => expect(entries()).toHaveLength(1));
    expect(entries()[0]).toHaveTextContent("Citation style guide");
    await u.click(
      await within(entries()[0]!).findByRole("button", { name: "Send the new commits" }),
    );
    await waitFor(() => expect(entries()[0]).not.toHaveTextContent("Citation style guide"));
    expect(router.state.location.search).not.toContain(PROPOSAL.citations);
  });
});

describe("proposal words", () => {
  it("say where a proposal stands, and take over a child's next step", () => {
    expect(proposalStatus({ state: "proposed", unpushed: false })).toEqual({
      label: "Waits for your OK",
      tone: "needs",
    });
    expect(proposalStatus({ state: "open", unpushed: true }).tone).toBe("needs");
    expect(proposalStatus({ state: "open", unpushed: false }).tone).toBe("done");
    expect(proposalStatus({ state: "blocked", unpushed: false }).tone).toBe("failed");
    expect(proposalStatus({ state: "publishing", unpushed: false }).tone).toBe("working");
    const kid = {
      kind: "stacked" as const,
      state: "reported" as const,
      closed: false,
      files: 2,
      commits: 1,
      canOpenPr: true,
      branch: "agent/x",
      workspaceName: "book",
      reviewItemId: null,
    };
    expect(childNext(kid).merge).toBe(true);
    expect(childNext(kid, { state: "proposed", unpushed: false })).toMatchObject({
      merge: false,
      close: false,
    });
    // An ended proposal leaves the child as it was.
    expect(childNext(kid, { state: "rejected", unpushed: false }).merge).toBe(true);
  });
});
