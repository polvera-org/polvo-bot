import {
  childSchema,
  proposalSchema,
  queueEntrySchema,
  reviewItemSchema,
  workspaceSchema,
  type ChildDto,
  type QueueEntryDto,
  type ReviewItemDto,
} from "@polvo/shared";
import { ToastProvider } from "@polvo/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  CHILDREN_REFRESH_MS,
  decideReview,
  listChildren,
  listReview,
  mergeChild,
  stopChild,
  updateAgent,
  updateSpaceSettings,
  updateWorkspace,
  useChildren,
  useReview,
  type RunDto,
} from "../src/api";
import { createQueryClient } from "../src/api/queryClient";
import { PlaceStrip } from "../src/layout/MainDock";
import { refusalWords } from "../src/lib/children";
import { AGENT, SPACE } from "../src/mock/fixtures/ids";
import { CHILD, REVIEW } from "../src/mock/fixtures/orchestration";
import { blankForm, toPatch } from "../src/routes/agents/editor/form";
import { ChildrenStrip } from "../src/routes/chat/ChildrenStrip";
import { useLiveRun } from "../src/routes/chat/useLiveRun";
import { ReviewPage } from "../src/routes/review/ReviewPage";
import { LeadsSettings } from "../src/routes/settings/LeadsSettings";
import {
  PRS_UNASKED_HELP,
  PRS_UNASKED_LABEL,
  WorkspacesSettings,
} from "../src/routes/settings/WorkspacesSettings";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { user } from "./chat-helpers";
import { startMockServer } from "./helpers";

/*
 * The orchestration screens against the real API's shapes (`apps/api/src/modules/<domain>/`:
 * `children/children.routes.ts`, `review/review.routes.ts`, `settings/settings.routes.ts`,
 * `agents/agents.routes.ts`; design 4.2, 4.3, 12.6, 13.2): the network transport is
 * on (`VITE_MOCK=0`) and `fetch` answers as the server does. The mock appears at the end, where it
 * must refuse what the server refuses.
 */

const SPACE_ID = "00000000-0000-4000-8000-00000000aaaa";
const LEAD = "00000000-0000-4000-8000-0000000000a1";
const HELPER = "00000000-0000-4000-8000-0000000000b1";
const LEAD_CHAT = "00000000-0000-4000-8000-00000000c001";
const WS = "00000000-0000-4000-8000-00000000d001";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = (minutesAgo: number) =>
  new Date(Date.parse("2026-11-12T10:00:00.000Z") - minutesAgo * 60_000).toISOString();

/** A child as the server sends it. */
function kid(n: number, o: Partial<ChildDto> = {}): ChildDto {
  return childSchema.parse({
    id: id(n),
    leadThreadId: LEAD_CHAT,
    threadId: id(100 + n),
    agentId: HELPER,
    agentName: "Bram",
    title: `Task ${n}`,
    kind: "stacked",
    state: "reported",
    closed: false,
    branch: `agent/task-${n}`,
    workspaceId: WS,
    workspaceName: "book",
    files: 3,
    additions: 40,
    deletions: 2,
    commits: 0,
    canOpenPr: true,
    behind: 0,
    checks: "passed",
    checksStale: false,
    costMicrousd: 120_000,
    queueAhead: null,
    prUrl: null,
    mergedSha: null,
    reviewItemId: null,
    reportedAt: at(5),
    createdAt: at(60 - n),
    updatedAt: at(5),
    ...o,
  });
}

/** A review item as the server sends it. */
function item(n: number, o: Partial<ReviewItemDto> = {}): ReviewItemDto {
  return reviewItemSchema.parse({
    id: id(200 + n),
    kind: "child_merge",
    state: "open",
    reasons: ["lines", "owner"],
    files: 12,
    lines: 1430,
    note: null,
    child: {
      id: id(n),
      threadId: id(100 + n),
      title: `Task ${n}`,
      agentId: HELPER,
      agentName: "Bram",
      kind: "stacked",
      state: "in_review",
      branch: `agent/task-${n}`,
    },
    lead: { threadId: LEAD_CHAT, agentId: LEAD, agentName: "Polvo", title: "Chapter 4 sprint" },
    workspaceName: "book",
    prUrl: null,
    createdAt: at(30),
    decidedAt: null,
    ...o,
  });
}

const agentRow = (agentId: string, name: string) => ({
  id: agentId,
  name,
  avatarSeed: null,
  directChat: true,
  job: "",
  skills: [],
});

interface Call {
  method: string;
  path: string;
  body: unknown;
  space: string | null;
}
type Answer = { status?: number; body?: unknown };
type Handler = (c: Call) => Answer | undefined;

const refusal = (status: number, code: string, message: string, reason?: string): Answer => ({
  status,
  body: { error: { code, message, ...(reason ? { details: { reason } } : {}) } },
});

/** `fetch` that answers like the API; agents, chats and the queue are always there. */
function stubApi(handler: Handler): Call[] {
  vi.stubEnv("VITE_MOCK", "0");
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit = {}) => {
      const u = new URL(url, "http://polvo.test");
      const headers = (init.headers ?? {}) as Record<string, string>;
      const call: Call = {
        method: init.method ?? "GET",
        path: u.pathname,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
        space: headers["x-space-id"] ?? null,
      };
      calls.push(call);
      const res =
        handler(call) ??
        (call.path === "/api/agents"
          ? { body: { items: [agentRow(LEAD, "Polvo"), agentRow(HELPER, "Bram")] } }
          : call.path === "/api/threads"
            ? { body: { items: [] } }
            : call.path === "/api/review"
              ? { body: { entries: [], count: 0, items: [], ready: [], open: 0 } }
              : refusal(404, "not_found", `No ${call.method} ${call.path}`));
      const status = res.status ?? 200;
      return Promise.resolve(new Response(JSON.stringify(res.body ?? {}), { status }));
    }),
  );
  return calls;
}

function mount(element: React.ReactNode, path = "/") {
  const router = createMemoryRouter(
    [
      { path: "/", element },
      { path: "/review", element: <p>the review queue</p> },
      { path: "/chat/:threadId", element: <p>a chat</p> },
    ],
    { initialEntries: [path] },
  );
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({
    ...queryClient.getDefaultOptions(),
    queries: { ...queryClient.getDefaultOptions().queries, retry: false },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return router;
}

const posts = (calls: Call[]) => calls.filter((c) => c.method !== "GET");

beforeEach(() => setActiveSpaceId(SPACE_ID));
afterEach(() => {
  vi.useRealTimers();
  setActiveSpaceId(null);
});

describe("the orchestration calls, as the API takes them", () => {
  it("children: list, stop (discard false by default), merge with no body", async () => {
    const calls = stubApi((c) =>
      c.path.endsWith("/children")
        ? { body: { items: [kid(1)] } }
        : c.path.endsWith("/stop")
          ? { body: kid(1, { state: "stopped" }) }
          : c.path.endsWith("/merge")
            ? { body: { child: kid(1, { state: "merged", closed: true }), outcome: "merged" } }
            : undefined,
    );
    await expect(listChildren(LEAD_CHAT)).resolves.toHaveLength(1);
    await stopChild(id(1));
    await stopChild(id(1), true);
    await expect(mergeChild(id(1))).resolves.toMatchObject({ outcome: "merged" });
    expect(calls.map((c) => [c.method, c.path, c.body, c.space])).toEqual([
      ["GET", `/api/threads/${LEAD_CHAT}/children`, undefined, SPACE_ID],
      ["POST", `/api/children/${id(1)}/stop`, { discard: false }, SPACE_ID],
      ["POST", `/api/children/${id(1)}/stop`, { discard: true }, SPACE_ID],
      ["POST", `/api/children/${id(1)}/merge`, undefined, SPACE_ID],
    ]);
  });

  it("review: the list with its count, and each decision's body", async () => {
    const calls = stubApi((c) =>
      c.path === "/api/review"
        ? { body: { items: [item(1)], ready: [], open: 1 } }
        : { body: { item: item(1, { state: "approved" }), outcome: "merged" } },
    );
    await expect(listReview()).resolves.toMatchObject({ open: 1 });
    await decideReview(id(201), { decision: "approve" });
    await decideReview(id(201), { decision: "send_back", note: "Split it." });
    await decideReview(id(203), { decision: "done" });
    expect(posts(calls).map((c) => [c.path, c.body])).toEqual([
      [`/api/review/${id(201)}/decision`, { decision: "approve" }],
      [`/api/review/${id(201)}/decision`, { decision: "send_back", note: "Split it." }],
      [`/api/review/${id(203)}/decision`, { decision: "done" }],
    ]);
  });

  it("the check command, the four limits and Can lead go where the API takes them", async () => {
    const calls = stubApi(() => ({ body: {} }));
    await updateWorkspace(WS, { checkCommand: "pnpm test" });
    await updateWorkspace(WS, { checkCommand: null });
    await updateSpaceSettings({ maxChildren: 3, mergeMaxLines: 500 });
    await updateAgent(LEAD, { canLead: true });
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ["PATCH", `/api/workspaces/${WS}`, { checkCommand: "pnpm test" }],
      ["PATCH", `/api/workspaces/${WS}`, { checkCommand: null }],
      ["PATCH", "/api/space/settings", { maxChildren: 3, mergeMaxLines: 500 }],
      ["PATCH", `/api/agents/${LEAD}`, { canLead: true }],
    ]);
  });

  it("the editor sends canLead only when the switch moved", () => {
    const base = { ...blankForm(), name: "Polvo", job: "Leads." };
    expect(toPatch(base, { ...base, canLead: true })).toEqual({ canLead: true });
    expect(toPatch(base, base)).toEqual({});
  });

  it("a refusal reads as a plain sentence, never as the lead's tool words", async () => {
    stubApi((c) =>
      c.path.endsWith("/merge")
        ? refusal(
            409,
            "conflict",
            "Task 1 is still working. Wait for its report, or stop it with stop_child first.",
            "child_busy",
          )
        : refusal(409, "conflict", "This review item was already decided.", "not_open"),
    );
    const busy = await mergeChild(id(1)).catch((e: unknown) => e);
    expect(busy).toBeInstanceOf(ApiError);
    expect(refusalWords(busy, "x", "Task 1")).toBe(
      "Task 1 is still working. Wait for its report, or stop it first.",
    );
    const decided = await decideReview(id(201), { decision: "reject" }).catch((e: unknown) => e);
    expect(refusalWords(decided, "x")).toMatch(/^Someone already decided this one/);
  });
});

describe("the children strip on the real API", () => {
  /** A lead chat with one working child, one reported, one over a limit, one closed. */
  function stripApi(extra: Handler = () => undefined) {
    let list = [
      kid(1, { state: "running", reportedAt: null, files: 0, additions: 0, deletions: 0 }),
      kid(2),
      kid(3, {
        state: "in_review",
        reviewItemId: id(203),
        files: 30,
        additions: 1400,
        deletions: 30,
      }),
      kid(4, { state: "merged", closed: true, mergedSha: "abc1234" }),
    ];
    const calls = stubApi((c) => {
      const own = extra(c);
      if (own) {
        // The server keeps what it answered: the next read of the list has it.
        const b = own.body as { child?: ChildDto; id?: string } | undefined;
        const changed =
          (own.status ?? 200) === 200 ? (b?.child ?? (b?.id ? (b as ChildDto) : null)) : null;
        if (changed) list = list.map((x) => (x.id === changed.id ? changed : x));
        return own;
      }
      if (c.path === `/api/threads/${LEAD_CHAT}/children`) return { body: { items: list } };
      return undefined;
    });
    return { calls, set: (next: ChildDto[]) => (list = next) };
  }

  /** The summary's accessible name starts with this sentence; who is in each count follows it. */
  const says = (sentence: string) =>
    new RegExp(`^${sentence.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.`);

  async function openStrip(summary = "3 helpers: 1 working, 1 waiting for you, 1 finished") {
    const u = user();
    const strip = await screen.findByTestId("children-strip");
    expect(within(strip).getByRole("button", { expanded: false })).toHaveAccessibleName(
      says(summary),
    );
    await u.click(within(strip).getByRole("button", { expanded: false }));
    const row = (title: string) =>
      within(strip)
        .getAllByTestId("child-row")
        .find((r) => r.textContent?.includes(title))!;
    return { u, strip, row };
  }

  it("draws a row per open child: stop while working, merge once reported, a link to the review; closed ones left out", async () => {
    stripApi();
    mount(<ChildrenStrip threadId={LEAD_CHAT} />);
    const { u, row } = await openStrip();
    expect(within(row("Task 1")).getByRole("button", { name: "Stop" })).toBeInTheDocument();
    expect(within(row("Task 1")).queryByRole("button", { name: "Merge" })).toBeNull();
    expect(within(row("Task 2")).getByRole("button", { name: "Merge" })).toBeInTheDocument();
    expect(within(row("Task 3")).queryByRole("button", { name: "Merge" })).toBeNull();
    expect(within(row("Task 3")).getByRole("link", { name: "Open the review" })).toHaveAttribute(
      "href",
      "/review",
    );
    // A closed child is neither counted nor listed: closed ones would pile up forever.
    expect(row("Task 4")).toBeUndefined();
    // Open goes to the child's own chat.
    await u.click(within(row("Task 2")).getByRole("button", { name: "Open" }));
    expect(await screen.findByText("a chat")).toBeInTheDocument();
  });

  it("the summary shows who: faces per count, three at most then +N, names in the label", async () => {
    const api = stripApi();
    const more = ["Ada", "Bo", "Cy", "Di"].map((name, i) => ({
      agentId: id(900 + i),
      agentName: name,
    }));
    api.set([
      // Bram has two helpers at work: one face for both.
      kid(1, { state: "running", reportedAt: null }),
      kid(2, { state: "running", reportedAt: null }),
      // Four agents wait for a slot: three faces, then +1.
      ...more.map((a, i) => kid(10 + i, { state: "queued", reportedAt: null, ...a })),
      kid(20, { state: "merged", closed: true }),
    ]);
    mount(<ChildrenStrip threadId={LEAD_CHAT} />);
    const strip = await screen.findByTestId("children-strip");
    const summary = within(strip).getByRole("button", { expanded: false });
    expect(summary).toHaveAccessibleName(
      "6 helpers: 2 working, 4 waiting for a slot. " +
        "Working: Bram. Waiting for a slot: Ada, Bo, Cy, Di.",
    );
    expect(within(strip).getAllByTestId("children-strip-count").map((c) => c.textContent)).toEqual([
      "2 working",
      "4 waiting for a slot",
    ]);
    const stacks = within(strip).getAllByTestId("children-strip-faces");
    expect(stacks).toHaveLength(2);
    const faces = (stack: HTMLElement) => stack.querySelectorAll(".children-strip__face");
    expect(faces(stacks[0]!)).toHaveLength(1);
    expect(stacks[0]).toHaveAttribute("title", "Bram");
    // Three faces and +1 (a phone's CSS shows two faces and no +N: the number says how many).
    expect(faces(stacks[1]!)).toHaveLength(3);
    expect(within(stacks[1]!).getByTestId("children-strip-more")).toHaveTextContent("+1");
    expect(stacks[1]).toHaveAttribute("title", "Ada, Bo, Cy, Di");
    // A phone shows the number alone: the words are their own element, which it hides.
    const [first] = within(strip).getAllByTestId("children-strip-count");
    expect(first!.querySelector(".children-strip__number")).toHaveTextContent(/^2$/);
    expect(first!.querySelector(".children-strip__label")).toHaveTextContent(/^working$/);
  });

  it("a stack of exactly three has no +N", async () => {
    const api = stripApi();
    api.set(
      ["Ada", "Bo", "Cy"].map((name, i) =>
        kid(10 + i, { state: "queued", reportedAt: null, agentId: id(900 + i), agentName: name }),
      ),
    );
    mount(<ChildrenStrip threadId={LEAD_CHAT} />);
    const strip = await screen.findByTestId("children-strip");
    const stack = within(strip).getByTestId("children-strip-faces");
    expect(stack.querySelectorAll(".children-strip__face")).toHaveLength(3);
    expect(within(stack).queryByTestId("children-strip-more")).toBeNull();
  });

  /**
   * Reads the strip's own children query beside it: how many children landed in the cache, and a
   * way to read the list again (a new helper while none is open, when the list no longer polls).
   */
  function ChildrenProbe() {
    const q = useChildren(LEAD_CHAT);
    return (
      <>
        <output data-testid="children-landed">{q.data ? String(q.data.length) : "none"}</output>
        <button type="button" onClick={() => void q.refetch()}>
          Read the helpers again
        </button>
      </>
    );
  }

  it("only closed children: no strip at all", async () => {
    const api = stripApi();
    api.set([
      kid(1, { state: "merged", closed: true, mergedSha: "abc1234" }),
      kid(2, { state: "stopped", closed: true }),
    ]);
    mount(
      <>
        <ChildrenStrip threadId={LEAD_CHAT} />
        <ChildrenProbe />
      </>,
    );
    // Both children are in the strip's cache and rendered: its absence is a choice, not a wait.
    await waitFor(() => expect(screen.getByTestId("children-landed")).toHaveTextContent(/^2$/));
    expect(screen.queryByTestId("children-strip")).toBeNull();
  });

  it("closing the last open helper hides the strip; the next helper brings it back collapsed", async () => {
    const api = stripApi((c) =>
      c.path.endsWith("/stop") ? { body: kid(2, { state: "stopped", closed: true }) } : undefined,
    );
    api.set([kid(2), kid(4, { state: "merged", closed: true, mergedSha: "abc1234" })]);
    mount(
      <>
        <ChildrenStrip threadId={LEAD_CHAT} />
        <ChildrenProbe />
      </>,
    );
    const { u, row } = await openStrip("1 helper finished");
    await u.click(within(row("Task 2")).getByRole("button", { name: "Close" }));
    const dialog = await screen.findByRole("dialog", { name: "Close Task 2?" });
    await u.click(within(dialog).getByRole("button", { name: "Close it" }));
    await waitFor(() => expect(screen.queryByTestId("children-strip")).toBeNull());
    // A new helper starts in this chat: the strip is one line again, not the rows it last showed.
    api.set([
      kid(2, { state: "stopped", closed: true }),
      kid(4, { state: "merged", closed: true, mergedSha: "abc1234" }),
      kid(5, { state: "running", reportedAt: null }),
    ]);
    await u.click(screen.getByRole("button", { name: "Read the helpers again" }));
    const strip = await screen.findByTestId("children-strip");
    expect(within(strip).getByRole("button", { name: says("1 helper working") })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(within(strip).queryAllByTestId("child-row")).toHaveLength(0);
  });

  it("shows a done child with no folder quietly: Done, no merge, no stop, no branch or checks", async () => {
    const api = stripApi();
    const noFolder = {
      kind: "scratch" as const,
      branch: null,
      workspaceId: null,
      workspaceName: null,
      files: 0,
      additions: 0,
      deletions: 0,
      checks: "not_run" as const,
    };
    api.set([
      kid(1, { state: "running", reportedAt: null, ...noFolder }),
      kid(2, { state: "done", ...noFolder }),
      kid(3, { state: "in_review", reviewItemId: id(203), files: 30, additions: 1400 }),
      kid(4, { state: "merged", closed: true, mergedSha: "abc1234" }),
    ]);
    mount(<ChildrenStrip threadId={LEAD_CHAT} />);
    const u = user();
    const strip = await screen.findByTestId("children-strip");
    expect(within(strip).getByRole("button", { expanded: false })).toHaveAccessibleName(
      says("3 helpers: 1 working, 1 waiting for you, 1 finished"),
    );
    await u.click(within(strip).getByRole("button", { expanded: false }));
    const done = within(strip)
      .getAllByTestId("child-row")
      .find((r) => r.textContent?.includes("Task 2"))!;
    expect(done).toHaveAttribute("data-state", "done");
    expect(within(done).getByText("Done")).toBeInTheDocument();
    expect(within(done).queryByRole("button", { name: /Stop|Merge/ })).toBeNull();
    expect(done.textContent).not.toContain("No checks yet");
    expect(done.textContent).not.toContain("agent/");
  });

  it("links a pull request only when its address is a web address (safeHref)", async () => {
    const api = stripApi();
    api.set([
      kid(1, { state: "running", reportedAt: null, files: 0, additions: 0, deletions: 0 }),
      kid(2, { prUrl: "javascript:alert(1)" }),
      kid(3, { state: "in_review", reviewItemId: id(203), files: 30, additions: 1400 }),
      kid(4, { state: "pr_open", prUrl: "https://github.com/o/r/pull/4" }),
    ]);
    mount(<ChildrenStrip threadId={LEAD_CHAT} />);
    const { row } = await openStrip(
      "4 helpers: 1 working, 1 waiting for you, 1 finished, 1 waiting for a merge",
    );
    expect(within(row("Task 2")).queryByRole("link", { name: "Pull request" })).toBeNull();
    expect(within(row("Task 4")).getByRole("link", { name: "Pull request" })).toHaveAttribute(
      "href",
      "https://github.com/o/r/pull/4",
    );
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
  });

  it("an open pull request waits for a merge, not for you, and its row can be closed (#499)", async () => {
    const { calls, set } = stripApi((c) =>
      c.path.endsWith("/stop")
        ? { body: kid(4, { kind: "independent", state: "stopped", closed: true }) }
        : undefined,
    );
    set([
      kid(4, {
        kind: "independent",
        state: "pr_open",
        prUrl: "https://github.com/o/r/pull/4",
        reviewItemId: id(204),
      }),
    ]);
    mount(<ChildrenStrip threadId={LEAD_CHAT} />);
    const { u, row } = await openStrip("1 helper waiting for a merge");
    expect(row("Task 4")).toHaveAccessibleName(/Waiting for a merge$/);
    expect(within(row("Task 4")).getByTestId("child-next")).toHaveTextContent(
      "Its pull request waits for a merge on GitHub. It closes by itself once merged.",
    );
    await u.click(within(row("Task 4")).getByRole("button", { name: "Close" }));
    const dialog = await screen.findByRole("dialog", { name: "Close Task 4?" });
    expect(dialog).toHaveTextContent("Its pull request stays as it is on GitHub.");
    await u.click(within(dialog).getByRole("button", { name: "Close it" }));
    await waitFor(() =>
      expect(posts(calls)).toEqual([
        expect.objectContaining({ path: `/api/children/${id(4)}/stop`, body: { discard: true } }),
      ]),
    );
  });

  it("a merged pull request is finished: no behind, no checks, and Close (#499)", async () => {
    const merged = proposalSchema.parse({
      id: id(304),
      leadThreadId: LEAD_CHAT,
      source: { threadId: id(104), title: "Task 4", agentId: HELPER, agentName: "Bram" },
      childId: id(4),
      parentId: null,
      workspaceId: WS,
      workspaceName: "book",
      branch: "agent/task-4",
      remoteBranch: "polvo/task-4",
      baseKind: "folder",
      baseBranch: "main",
      tipSha: "a".repeat(40),
      baseSha: "b".repeat(40),
      title: "Task 4",
      body: "What it does.",
      textVersion: "v1",
      files: 3,
      lines: 42,
      reasons: [],
      draft: false,
      state: "merged",
      proposedBy: "agent",
      textBy: "agent",
      unpushed: false,
      remoteAhead: false,
      prUrl: "https://github.com/o/r/pull/4",
      prNumber: 4,
      error: null,
      note: null,
      createdAt: at(30),
      updatedAt: at(1),
      decidedAt: at(20),
    });
    const { set } = stripApi((c) =>
      c.path === `/api/threads/${LEAD_CHAT}/proposals` ? { body: { items: [merged] } } : undefined,
    );
    set([
      kid(4, {
        kind: "independent",
        state: "pr_open",
        prUrl: "https://github.com/o/r/pull/4",
        reviewItemId: id(204),
        behind: 2,
        checks: "not_run",
      }),
    ]);
    mount(<ChildrenStrip threadId={LEAD_CHAT} />);
    const strip = await screen.findByTestId("children-strip");
    await waitFor(() =>
      expect(within(strip).getByRole("button", { expanded: false })).toHaveAccessibleName(
        says("1 helper finished"),
      ),
    );
    await user().click(within(strip).getByRole("button", { expanded: false }));
    const row = within(strip).getByTestId("child-row");
    expect(await within(row).findByTestId("child-proposal")).toHaveTextContent("Pull request: Merged");
    expect(row).not.toHaveTextContent("behind");
    expect(row).not.toHaveTextContent("No checks yet");
    expect(within(row).getByTestId("child-next")).toHaveTextContent(
      "Its pull request is merged. It closes by itself.",
    );
    expect(within(row).getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("stop posts discard false and says so", async () => {
    const { calls } = stripApi((c) =>
      c.path.endsWith("/stop") ? { body: kid(1, { state: "stopped" }) } : undefined,
    );
    mount(<ChildrenStrip threadId={LEAD_CHAT} />);
    const { u, row } = await openStrip();
    await u.click(within(row("Task 1")).getByRole("button", { name: "Stop" }));
    expect(await screen.findByText("Stopped Task 1.")).toBeInTheDocument();
    expect(posts(calls)).toEqual([
      expect.objectContaining({ path: `/api/children/${id(1)}/stop`, body: { discard: false } }),
    ]);
  });

  it("a merge over a limit says it is in the review queue, and the row links there at once", async () => {
    const answered = kid(2, { state: "in_review", reviewItemId: id(202) });
    const { calls } = stripApi((c) =>
      c.path.endsWith("/merge") ? { body: { child: answered, outcome: "in_review" } } : undefined,
    );
    const router = mount(<ChildrenStrip threadId={LEAD_CHAT} />);
    const { u, row } = await openStrip();
    await u.click(within(row("Task 2")).getByRole("button", { name: "Merge" }));
    expect(
      await screen.findByText("Over a limit: it is in your review queue."),
    ).toBeInTheDocument();
    // The row now links to the review and offers no merge.
    await waitFor(() =>
      expect(
        within(row("Task 2")).getByRole("link", { name: "Open the review" }),
      ).toBeInTheDocument(),
    );
    expect(within(row("Task 2")).queryByRole("button", { name: "Merge" })).toBeNull();
    await u.click(screen.getByRole("button", { name: "Open the review" }));
    expect(router.state.location.pathname).toBe("/review");
    expect(posts(calls)).toEqual([
      expect.objectContaining({ path: `/api/children/${id(2)}/merge`, body: undefined }),
    ]);
  });

  it.each([
    ["merged", "Merged into this chat's branch."],
    ["queued", "Approved. It merges when the lead finishes its turn."],
    ["conflicts", "It has conflicts. The child fixes them first."],
  ] as const)("a merge that answers %s says so", async (outcome, words) => {
    stripApi((c) => (c.path.endsWith("/merge") ? { body: { child: kid(2), outcome } } : undefined));
    mount(<ChildrenStrip threadId={LEAD_CHAT} />);
    const { u, row } = await openStrip();
    await u.click(within(row("Task 2")).getByRole("button", { name: "Merge" }));
    expect(await screen.findByText(words)).toBeInTheDocument();
  });

  it("a refused merge is a plain sentence, and the list is read again", async () => {
    const { calls } = stripApi((c) =>
      c.path.endsWith("/merge")
        ? refusal(
            409,
            "conflict",
            "Task 2 is closed: its copy is gone and it does not run again.",
            "closed",
          )
        : undefined,
    );
    mount(<ChildrenStrip threadId={LEAD_CHAT} />);
    const { u, row } = await openStrip();
    const before = calls.filter((c) => c.path.endsWith("/children")).length;
    await u.click(within(row("Task 2")).getByRole("button", { name: "Merge" }));
    expect(
      await screen.findByText("Task 2 is already closed: its copy is gone."),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(calls.filter((c) => c.path.endsWith("/children")).length).toBeGreaterThan(before),
    );
  });

  it("says what happens next per kind, and offers merge only for a stacked child with changes", async () => {
    const api = stripApi();
    const none = { files: 0, additions: 0, deletions: 0, commits: 0 };
    api.set([
      kid(1, { title: "Quill" }),
      kid(2, { title: "Lens", kind: "independent" }),
      kid(3, { title: "Atlas", kind: "independent", canOpenPr: false, workspaceName: "Research" }),
      // Reported before an unchanged copy meant `done` (the owner's Scout): reads as finished.
      kid(4, { title: "Scout", kind: "independent", ...none }),
      kid(5, { title: "Memo", kind: "stacked", state: "done", ...none, commits: 0 }),
      kid(6, { title: "Saved", ...none, commits: 2 }),
    ]);
    mount(<ChildrenStrip threadId={LEAD_CHAT} />);
    const u = user();
    const strip = await screen.findByTestId("children-strip");
    expect(within(strip).getByRole("button", { expanded: false })).toHaveAccessibleName(
      says("6 helpers finished"),
    );
    await u.click(within(strip).getByRole("button", { expanded: false }));
    const row = (title: string) =>
      within(strip)
        .getAllByTestId("child-row")
        .find((r) => r.textContent?.includes(title))!;
    const next = (title: string) => within(row(title)).getByTestId("child-next");
    const buttons = (title: string) =>
      within(row(title))
        .getAllByRole("button")
        .map((b) => b.textContent);

    expect(next("Quill")).toHaveTextContent("Finished · 3 files ready to merge into this chat");
    expect(buttons("Quill")).toEqual(["Open", "Close", "Merge"]);
    // Independent, changes and a remote: its lead has it pushed and opened (#517), no button here.
    expect(next("Lens")).toHaveTextContent("Finished · 3 files changed, not pushed yet");
    expect(buttons("Lens")).toEqual(["Open", "Close"]);
    expect(within(strip).queryByRole("button", { name: "Open pull request" })).toBeNull();
    expect(next("Atlas")).toHaveTextContent(
      "Research has no remote to push to, so no pull request: its work stays on agent/task-3.",
    );
    expect(buttons("Atlas")).toEqual(["Open", "Close"]);
    for (const quiet of ["Scout", "Memo"]) {
      expect(next(quiet)).toHaveTextContent(/^Finished · read its report$/);
      expect(next(quiet).textContent).not.toMatch(/merge/i);
      expect(within(row(quiet)).getByRole("link", { name: "read its report" })).toHaveAttribute(
        "href",
        expect.stringMatching(/^\/chat\//),
      );
      expect(buttons(quiet)).toEqual(["Open", "Close"]);
      expect(within(row(quiet)).getByText("Done")).toBeInTheDocument();
    }
    // Everything committed already: the count of unsaved files is 0, the work is still there.
    expect(next("Saved")).toHaveTextContent("Finished · its work ready to merge into this chat");
  });

  it("Close asks first, then drops the child with discard", async () => {
    const { calls } = stripApi((c) =>
      c.path.endsWith("/stop") ? { body: kid(2, { state: "stopped", closed: true }) } : undefined,
    );
    mount(<ChildrenStrip threadId={LEAD_CHAT} />);
    const { u, row } = await openStrip();
    await u.click(within(row("Task 2")).getByRole("button", { name: "Close" }));
    const dialog = await screen.findByRole("dialog", { name: "Close Task 2?" });
    expect(dialog).toHaveTextContent("Nothing is merged: its work stays on agent/task-2.");
    expect(posts(calls)).toEqual([]);
    await u.click(within(dialog).getByRole("button", { name: "Close it" }));
    expect(await screen.findByText("Closed Task 2.")).toBeInTheDocument();
    expect(posts(calls)).toEqual([
      expect.objectContaining({ path: `/api/children/${id(2)}/stop`, body: { discard: true } }),
    ]);
  });

  it(`polls every ${CHILDREN_REFRESH_MS / 1000} s while a child is open, and stops when all are closed`, async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { calls, set } = stripApi();
    mount(<ChildrenStrip threadId={LEAD_CHAT} />);
    await screen.findByTestId("children-strip");
    const reads = () => calls.filter((c) => c.path.endsWith("/children")).length;
    expect(reads()).toBe(1);
    set([kid(4, { state: "merged", closed: true })]);
    await act(() => vi.advanceTimersByTimeAsync(CHILDREN_REFRESH_MS + 50));
    await waitFor(() => expect(reads()).toBe(2));
    await act(() => vi.advanceTimersByTimeAsync(CHILDREN_REFRESH_MS * 3));
    expect(reads()).toBe(2);
  });
});

/** A queue entry as the server sends it (`GET /api/review`'s `entries`). */
function queued(
  o: Partial<QueueEntryDto> & Pick<QueueEntryDto, "kind" | "sourceId" | "title">,
): QueueEntryDto {
  return queueEntrySchema.parse({
    id: `${o.kind}:${o.sourceId}`,
    from: { kind: "child", threadId: id(103), agentId: HELPER, label: o.title },
    asks: "Approve merges its work into Chapter 4 sprint.",
    details: [],
    actions: ["open"],
    link: `/chat/${LEAD_CHAT}`,
    blocking: false,
    problem: null,
    since: at(30),
    expiresAt: null,
    state: "waiting",
    ...o,
  });
}

describe("the review queue on the real API", () => {
  const entries = (prUrl = "https://github.com/o/r/pull/9") => [
    queued({
      kind: "approval",
      sourceId: id(301),
      title: "Apply the notes",
      from: { kind: "automation", threadId: null, agentId: null, label: "Friday review" },
      asks: "Lesson Writer applies the three notes.",
      details: [{ label: "Notes", value: "One.\nTwo.\nThree." }],
      actions: ["approve", "deny", "open"],
      link: "/automations/a1",
      blocking: true,
      expiresAt: at(-60),
    }),
    queued({
      kind: "merge",
      sourceId: id(203),
      title: "Merge Task 3 into Chapter 4 sprint",
      from: { kind: "child", threadId: id(103), agentId: HELPER, label: "Task 3" },
      details: [
        { label: "Why", value: "Changes 1,430 lines, past the limit of 1,000; You pressed merge" },
        { label: "Changes", value: "12 files, 1430 lines" },
      ],
      actions: ["approve", "reject", "send_back", "open"],
    }),
    queued({
      kind: "merge",
      sourceId: id(207),
      title: "Merge Task 7 into Chapter 4 sprint",
      from: { kind: "child", threadId: id(107), agentId: HELPER, label: "Task 7" },
      details: [{ label: "Why", value: "Changes the scripts in package.json" }],
      actions: ["approve", "reject", "send_back", "open"],
    }),
    queued({
      kind: "pr_tick",
      sourceId: id(208),
      title: "Pull request for Task 8",
      asks: "Done closes the child once its pull request is merged or closed on GitHub.",
      details: [{ label: "Pull request", value: prUrl }],
      actions: ["done", "open"],
    }),
  ];
  function reviewApi(extra: Handler = () => undefined, list = entries()) {
    return stubApi((c) => {
      const own = extra(c);
      if (own) return own;
      // `open` is the old count: the web reads `count`.
      if (c.path === "/api/review")
        return { body: { entries: list, count: list.length, items: [], ready: [], open: 3 } };
      return undefined;
    });
  }
  const entry = (title: string) =>
    screen.getAllByTestId("review-entry").find((i) => i.textContent?.includes(title))!;
  const buttons = (el: HTMLElement) =>
    within(el)
      .queryAllByRole("button")
      .map((b) => b.textContent);

  it("lists each entry in the server's order with what it asks; each kind has its own buttons", async () => {
    reviewApi();
    mount(<ReviewPage />);
    const list = await screen.findAllByTestId("review-entry");
    expect(list.map((e) => e.dataset.kind)).toEqual([
      "approval",
      "merge",
      "merge",
      "pr_tick",
    ]);
    const approval = entry("Apply the notes");
    expect(within(approval).getByTestId("review-blocking")).toHaveTextContent(
      "Holding an automation",
    );
    expect(approval).toHaveTextContent("From the automation Friday review");
    expect(approval).toHaveTextContent("Lesson Writer applies the three notes.");
    expect(within(approval).getByRole("region", { name: "Notes" })).toHaveTextContent("One.");
    expect(buttons(approval)).toEqual(["Allow", "Not now"]);
    expect(within(approval).getByRole("link", { name: /Open the automation/ })).toHaveAttribute(
      "href",
      "/automations/a1",
    );
    expect(entry("Task 3")).toHaveTextContent("Changes 1,430 lines, past the limit of 1,000");
    expect(buttons(entry("Task 3"))).toEqual(["Approve and merge", "Send back…", "Reject"]);
    expect(buttons(entry("Task 8"))).toEqual(["Done"]);
    expect(
      within(entry("Task 8")).getByRole("link", { name: "https://github.com/o/r/pull/9" }),
    ).toHaveAttribute("href", "https://github.com/o/r/pull/9");
    expect(screen.getByTestId("review-count")).toHaveTextContent("4 wait on you");
  });

  it("a pull request address that is not a web address is no link (safeHref)", async () => {
    reviewApi(undefined, entries("javascript:alert(1)"));
    mount(<ReviewPage />);
    await screen.findAllByTestId("review-entry");
    expect(entry("Task 8")).toHaveTextContent("javascript:alert(1)");
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
  });

  it("nothing waiting: the empty state names what lands here", async () => {
    reviewApi(undefined, []);
    mount(<ReviewPage />);
    expect(await screen.findByText("Nothing waits on you")).toBeInTheDocument();
    expect(screen.getByText(/request for your OK/)).toBeInTheDocument();
  });

  it("the strip's badge is the server's count", async () => {
    reviewApi();
    mount(<PlaceStrip />);
    const dock = await screen.findByRole("navigation");
    await waitFor(() =>
      expect(within(dock).getByRole("link", { name: /Review/ })).toHaveTextContent("4"),
    );
  });

  it("each decision goes to the route of its kind, with the entry's source id", async () => {
    const calls = reviewApi((c) => {
      if (c.method !== "POST") return undefined;
      if (c.path.startsWith("/api/approvals/"))
        return {
          body: {
            id: id(301),
            kind: "tool",
            status: (c.body as { decision: string }).decision === "approve" ? "approved" : "denied",
            action: "Apply the notes",
            summary: "",
            details: [],
            runId: null,
            sessionId: null,
            threadId: null,
            requestedAt: at(5),
            expiresAt: at(-60),
            decidedAt: at(0),
          },
        };
      return {
        body: {
          item: item(3, { state: "approved" }),
          outcome: (c.body as { decision: string }).decision === "approve" ? "queued" : null,
        },
      };
    });
    const u = user();
    mount(<ReviewPage />);
    await screen.findAllByTestId("review-entry");
    await u.click(within(entry("Apply the notes")).getByRole("button", { name: "Allow" }));
    expect(await screen.findByText("Allowed.")).toBeInTheDocument();
    await u.click(within(entry("Apply the notes")).getByRole("button", { name: "Not now" }));
    await u.click(within(entry("Task 3")).getByRole("button", { name: "Approve and merge" }));
    expect(
      await screen.findByText("Approved. It merges when the lead finishes its turn."),
    ).toBeInTheDocument();
    await u.click(within(entry("Task 7")).getByRole("button", { name: "Reject" }));
    expect(await screen.findByText("Rejected. The branch is kept.")).toBeInTheDocument();
    await u.click(within(entry("Task 8")).getByRole("button", { name: "Done" }));
    expect(await screen.findByText("Marked as done.")).toBeInTheDocument();
    expect(posts(calls).map((c) => [c.path, c.body])).toEqual([
      [`/api/approvals/${id(301)}/decision`, { decision: "approve" }],
      [`/api/approvals/${id(301)}/decision`, { decision: "deny" }],
      [`/api/review/${id(203)}/decision`, { decision: "approve" }],
      [`/api/review/${id(207)}/decision`, { decision: "reject" }],
      [`/api/review/${id(208)}/decision`, { decision: "done" }],
    ]);
  });

  it("send back asks for a note first and posts it", async () => {
    const calls = reviewApi((c) =>
      c.method === "POST"
        ? { body: { item: item(3, { state: "sent_back" }), outcome: null } }
        : undefined,
    );
    const u = user();
    mount(<ReviewPage />);
    await screen.findAllByTestId("review-entry");
    await u.click(within(entry("Task 3")).getByRole("button", { name: "Send back…" }));
    const dialog = await screen.findByRole("dialog");
    await u.click(within(dialog).getByRole("button", { name: "Send back" }));
    expect(
      within(dialog).getByText("Write what should change. The child reads it."),
    ).toBeInTheDocument();
    expect(posts(calls)).toHaveLength(0);
    await u.type(within(dialog).getByLabelText("What should change?"), "  Split it in two.  ");
    await u.click(within(dialog).getByRole("button", { name: "Send back" }));
    expect(await screen.findByText("Sent back to Bram.")).toBeInTheDocument();
    expect(posts(calls)[0]).toMatchObject({
      path: `/api/review/${id(203)}/decision`,
      body: { decision: "send_back", note: "Split it in two." },
    });
  });

  it("one by one: deciding an entry shows the next one still waiting", async () => {
    reviewApi((c) =>
      c.method === "POST"
        ? { body: { item: item(7, { state: "rejected" }), outcome: null } }
        : undefined,
    );
    const u = user();
    const router = mount(<ReviewPage />, `/?focus=merge:${id(207)}`);
    await waitFor(() => expect(screen.getAllByTestId("review-entry")).toHaveLength(1));
    expect(screen.getByTestId("review-entry")).toHaveTextContent("Task 7");
    expect(screen.getByText("3 of 4")).toBeInTheDocument();
    await u.click(within(entry("Task 7")).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(screen.getByTestId("review-entry")).toHaveTextContent("Task 8"));
    expect(router.state.location.search).toBe(`?focus=${encodeURIComponent(`pr_tick:${id(208)}`)}`);
  });

  it("refusals read as sentences: already decided (and the queue is read again), wrong kind, a note the server wants", async () => {
    let answer: Answer = refusal(
      409,
      "conflict",
      "This review item was already decided.",
      "not_open",
    );
    const calls = reviewApi((c) => (c.method === "POST" ? answer : undefined));
    const u = user();
    mount(<ReviewPage />);
    await screen.findAllByTestId("review-entry");
    const reads = () => calls.filter((c) => c.path === "/api/review").length;
    const before = reads();
    await u.click(within(entry("Task 7")).getByRole("button", { name: "Reject" }));
    expect(
      await screen.findByText(
        "Someone already decided this one. The list now shows where it stands.",
      ),
    ).toBeInTheDocument();
    await waitFor(() => expect(reads()).toBeGreaterThan(before));

    answer = refusal(
      409,
      "conflict",
      "A pull request item is only ticked off with done.",
      "wrong_kind",
    );
    await u.click(within(entry("Task 3")).getByRole("button", { name: "Approve and merge" }));
    expect(
      await screen.findByText(
        "That answer doesn't fit this item. The list now shows what it needs.",
      ),
    ).toBeInTheDocument();

    answer = refusal(400, "validation_error", "The request is not valid.");
    await u.click(within(entry("Task 3")).getByRole("button", { name: "Send back…" }));
    const dialog = await screen.findByRole("dialog");
    await u.type(within(dialog).getByLabelText("What should change?"), "x");
    await u.click(within(dialog).getByRole("button", { name: "Send back" }));
    expect(
      await screen.findByText("Write what should change. The child reads your note."),
    ).toBeInTheDocument();
  });
});

describe("lead settings on the real API", () => {
  const saved = {
    timezone: "UTC",
    mergeMaxLines: 1000,
    mergeMaxFiles: 25,
    mergeMaxConflictFiles: 5,
    maxChildren: 5,
  };

  it("the four limits: only changed numbers are sent, bounds are checked here, the server's refusal shows", async () => {
    let answer: Answer = { body: { ...saved, maxChildren: 0 } };
    const calls = stubApi((c) =>
      c.path === "/api/space/settings"
        ? c.method === "GET"
          ? { body: saved }
          : answer
        : undefined,
    );
    const u = user();
    mount(<LeadsSettings />);
    const helpers = await screen.findByLabelText("Helpers per lead chat");
    expect(helpers).toHaveValue("5");
    await u.clear(helpers);
    await u.type(helpers, "21");
    expect(await screen.findByText("At most 20.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
    const lines = screen.getByLabelText("Most changed lines a lead merges on its own");
    await u.clear(lines);
    await u.type(lines, "100001");
    expect(await screen.findByText("At most 100,000.")).toBeInTheDocument();
    await u.clear(lines);
    await u.type(lines, "1000");
    // 0 is allowed: it turns starting children off.
    await u.clear(helpers);
    await u.type(helpers, "0");
    await u.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(posts(calls).map((c) => c.body)).toEqual([{ maxChildren: 0 }]);

    answer = refusal(400, "validation_error", "The request is not valid.");
    await u.clear(helpers);
    await u.type(helpers, "4");
    await u.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("The request is not valid.")).toBeInTheDocument();
  });

  it("the check command: saves, clears to null, refuses past 500 characters", async () => {
    const folder = (checkCommand: string | null) =>
      workspaceSchema.parse({
        id: WS,
        name: "book",
        source: { kind: "path", path: "/srv/book" },
        defaultBranch: "main",
        status: "ready",
        checkCommand,
        createdAt: at(600),
        updatedAt: at(60),
      });
    let current = folder("pnpm test");
    const calls = stubApi((c) => {
      if (c.path === "/api/workspaces") return { body: { items: [current] } };
      if (c.method === "PATCH" && c.path === `/api/workspaces/${WS}`) {
        current = folder((c.body as { checkCommand: string | null }).checkCommand || null);
        return { body: current };
      }
      return undefined;
    });
    const u = user();
    mount(<WorkspacesSettings />);
    // The folder's checks wait under its Advanced.
    await u.click(await screen.findByRole("button", { name: /^Advanced/ }));
    expect(await screen.findByTestId("check-command")).toHaveTextContent(
      "Checks before merging: pnpm test",
    );
    const edit = async () => {
      await u.click(screen.getByRole("button", { name: "More for book" }));
      await u.click(await screen.findByRole("menuitem", { name: "Check command…" }));
      return screen.findByRole("dialog", { name: "Checks for book" });
    };

    let dialog = await edit();
    const field = within(dialog).getByLabelText("Check command");
    await u.clear(field);
    await u.type(field, "  pnpm turbo run typecheck  ");
    await u.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(screen.getByTestId("check-command")).toHaveTextContent(
        "Checks before merging: pnpm turbo run typecheck",
      ),
    );

    dialog = await edit();
    await u.clear(within(dialog).getByLabelText("Check command"));
    await u.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(screen.getByTestId("check-command")).toHaveTextContent("No checks before merging"),
    );

    dialog = await edit();
    const long = within(dialog).getByLabelText("Check command");
    await u.click(long);
    await u.paste("x".repeat(501));
    expect(within(dialog).getByText("At most 500 characters.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled();

    expect(posts(calls).map((c) => c.body)).toEqual([
      { checkCommand: "pnpm turbo run typecheck" },
      { checkCommand: null },
    ]);
  });

  it("open pull requests without asking: off by default, says what it means, saves the switch", async () => {
    let current = workspaceSchema.parse({
      id: WS,
      name: "book",
      source: { kind: "path", path: "/srv/book" },
      defaultBranch: "main",
      status: "ready",
      createdAt: at(600),
      updatedAt: at(60),
    });
    let answer: Answer | null = null;
    const calls = stubApi((c) => {
      if (c.path === "/api/workspaces") return { body: { items: [current] } };
      if (c.method === "PATCH" && c.path === `/api/workspaces/${WS}`) {
        if (answer) return answer;
        current = { ...current, openPrsUnasked: (c.body as { openPrsUnasked: boolean }).openPrsUnasked };
        return { body: current };
      }
      return undefined;
    });
    const u = user();
    mount(<WorkspacesSettings />);
    await u.click(await screen.findByRole("button", { name: "Advanced · nothing changed" }));
    const toggle = await screen.findByRole("switch", { name: `${PRS_UNASKED_LABEL} for book` });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText(PRS_UNASKED_HELP)).toBeInTheDocument();
    expect(PRS_UNASKED_HELP).toContain("it goes out with no approval card: polvo pushes the branch and opens the pull request.");
    expect(PRS_UNASKED_HELP).not.toContain("the agent pushes");
    expect(PRS_UNASKED_HELP).toContain("You review it on GitHub or in the review queue");
    expect(PRS_UNASKED_HELP).toContain("polvo never merges it");

    await u.click(toggle);
    // On removes an approval: it asks first.
    const ask = await screen.findByRole("dialog", { name: /without asking/ });
    await u.click(within(ask).getByRole("button", { name: "Turn it on" }));
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    // A member is refused by the server; the screen says why and the switch stays as it was.
    answer = refusal(403, "forbidden", "Only the space's owner can change whether pull requests open without asking.");
    await u.click(toggle);
    expect(
      await screen.findByText("Only the space's owner can change whether pull requests open without asking."),
    ).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(posts(calls).map((c) => c.body)).toEqual([{ openPrsUnasked: true }, { openPrsUnasked: false }]);
  });
});

describe("a lead's live run", () => {
  /** Follows run `r` like a chat screen, and shows the dock's review count. */
  function Probe() {
    const { live } = useLiveRun({ id: "r", status: "running" } as RunDto, () => Promise.resolve(), {
      at: 0,
      statusOf: () => undefined,
    });
    const open = useReview().data?.open ?? 0;
    return (
      <p>
        {live?.parts.length ?? 0} parts, {open} to review
      </p>
    );
  }

  it("child.* and review.requested draw cards and read the children and the queue again", async () => {
    let open = 0;
    const calls = stubApi((c) =>
      c.path === "/api/review" ? { body: { items: [], ready: [], open } } : undefined,
    );
    const sources: { listeners: Map<string, (e: MessageEvent<unknown>) => void> }[] = [];
    vi.stubGlobal(
      "EventSource",
      class {
        onerror = null;
        onopen = null;
        listeners = new Map<string, (e: MessageEvent<unknown>) => void>();
        constructor() {
          sources.push(this);
        }
        addEventListener(type: string, fn: (e: MessageEvent<unknown>) => void) {
          this.listeners.set(type, fn);
        }
        close() {}
      },
    );
    mount(<Probe />);
    await screen.findByText("0 parts, 0 to review");
    await waitFor(() => expect(sources).toHaveLength(1));
    const emit = (seq: number, body: Record<string, unknown>) =>
      act(() =>
        sources[0]!.listeners.get(body.type as string)?.(
          new MessageEvent(body.type as string, {
            data: JSON.stringify({ runId: "r", seq, at: at(0), ...body }),
          }),
        ),
      );
    const reviewReads = () => calls.filter((c) => c.path === "/api/review").length;
    const before = reviewReads();

    emit(1, {
      type: "child.started",
      childId: id(1),
      childThreadId: id(101),
      agentId: HELPER,
      title: "Task 1",
      kind: "stacked",
      branch: "agent/task-1",
      task: "Do it.",
    });
    open = 1;
    emit(2, {
      type: "review.requested",
      reviewItemId: id(201),
      childId: id(1),
      childThreadId: id(101),
      title: "Task 1",
      kind: "child_merge",
      reasons: ["lines"],
      files: 30,
      lines: 1400,
    });
    expect(await screen.findByText("2 parts, 1 to review")).toBeInTheDocument();
    expect(reviewReads()).toBeGreaterThan(before);
  });
});

describe("the mock refuses what the server refuses", () => {
  const polvera = { "x-space-id": SPACE.polvera, "content-type": "application/json" };
  type ErrorJson = { error: { code: string; details?: { reason?: string } } };

  function mockApi() {
    const server = startMockServer();
    return (path: string, method = "GET", body?: unknown) =>
      server.fetch(`/api${path}`, {
        method,
        headers: polvera,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
  }

  it("review decisions: 400 without a note, 409 wrong_kind, then not_open once decided", async () => {
    const call = mockApi();
    const decide = (rid: string, body: unknown) => call(`/review/${rid}/decision`, "POST", body);
    expect((await decide(REVIEW.overLimit, { decision: "send_back" })).status).toBe(400);
    const wrong = await decide(REVIEW.overLimit, { decision: "done" });
    expect(wrong.status).toBe(409);
    expect(((await wrong.json()) as ErrorJson).error.details?.reason).toBe("wrong_kind");
    const pr = await decide(REVIEW.pullRequest, { decision: "approve" });
    expect(((await pr.json()) as ErrorJson).error.details?.reason).toBe("wrong_kind");
    expect((await decide(REVIEW.overLimit, { decision: "reject" })).status).toBe(200);
    const again = await decide(REVIEW.overLimit, { decision: "reject" });
    expect(again.status).toBe(409);
    expect(((await again.json()) as ErrorJson).error.details?.reason).toBe("not_open");
  });

  it("merge on a child with an open item approves it and merges, as the engine does", async () => {
    const call = mockApi();
    const res = await call(`/children/${CHILD.overLimit}/merge`, "POST");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ outcome: "merged", child: { closed: true } });
    const queue = (await (await call("/review")).json()) as { items: ReviewItemDto[] };
    expect(queue.items.some((i) => i.id === REVIEW.overLimit)).toBe(false);
  });

  it("stop of a closed child is 409 closed; check command and limits keep the API's bounds", async () => {
    const call = mockApi();
    const closed = await call(`/children/${CHILD.merged}/stop`, "POST", {});
    expect(closed.status).toBe(409);
    expect(((await closed.json()) as ErrorJson).error.details?.reason).toBe("closed");

    const folders = (await (await call("/workspaces")).json()) as { items: { id: string }[] };
    const wid = folders.items[0]!.id;
    expect(
      (await call(`/workspaces/${wid}`, "PATCH", { checkCommand: "x".repeat(501) })).status,
    ).toBe(400);
    const cleared = await call(`/workspaces/${wid}`, "PATCH", { checkCommand: "" });
    expect(await cleared.json()).toMatchObject({ checkCommand: null });

    expect((await call("/space/settings", "PATCH", { maxChildren: 21 })).status).toBe(400);
    expect((await call("/space/settings", "PATCH", { mergeMaxLines: -1 })).status).toBe(400);
    expect(await (await call("/space/settings", "PATCH", { maxChildren: 0 })).json()).toMatchObject(
      {
        maxChildren: 0,
      },
    );
  });

  it("Can lead is saved on an agent", async () => {
    const call = mockApi();
    const res = await call(`/agents/${AGENT.polZine}`, "PATCH", { canLead: true });
    expect(await res.json()).toMatchObject({ canLead: true });
  });
});
