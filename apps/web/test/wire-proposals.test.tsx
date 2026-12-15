import { proposalSchema, type ProposalDto } from "@polvo/shared";
import { ToastProvider } from "@polvo/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  approveProposalStack,
  decideProposal,
  getProposal,
  listThreadProposals,
  proposeFromThread,
  updateProposal,
  withdrawProposal,
} from "../src/api";
import { createQueryClient } from "../src/api/queryClient";
import { ProposalStack } from "../src/routes/chat/ProposalStack";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { user } from "./chat-helpers";

/*
 * Pull request proposals against the API's old wire shapes: the proposal routes
 * (`apps/api/src/modules/proposals/`) were removed in #650, and the shared shapes stay until the
 * web's last readers go. The network transport is on (`VITE_MOCK=0`) and `fetch` answers as the
 * server did.
 */

const SPACE_ID = "00000000-0000-4000-8000-00000000aaaa";
const LEAD_CHAT = "00000000-0000-4000-8000-00000000c001";
const WS = "00000000-0000-4000-8000-00000000d001";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = "2026-11-12T10:00:00.000Z";

function proposal(n: number, o: Partial<ProposalDto> = {}): ProposalDto {
  return proposalSchema.parse({
    id: id(n),
    leadThreadId: LEAD_CHAT,
    source: { threadId: LEAD_CHAT, title: "Sprint", agentId: id(900), agentName: "Polvo" },
    childId: null,
    parentId: null,
    workspaceId: WS,
    workspaceName: "book",
    branch: `agent/task-${n}`,
    remoteBranch: `polvo/task-${n}`,
    baseKind: "folder",
    baseBranch: "main",
    tipSha: "a".repeat(40),
    baseSha: "b".repeat(40),
    title: `Task ${n}`,
    body: "What it does.",
    textVersion: `v${n}`,
    files: 2,
    lines: 30,
    reasons: [],
    draft: false,
    state: "proposed",
    proposedBy: "agent",
    textBy: "agent",
    unpushed: false,
    remoteAhead: false,
    prUrl: null,
    prNumber: null,
    error: null,
    note: null,
    createdAt: at,
    updatedAt: at,
    decidedAt: null,
    ...o,
  });
}

interface Call {
  method: string;
  path: string;
  body: unknown;
}
type Answer = { status?: number; body?: unknown };

function stubApi(handler: (c: Call) => Answer | undefined): Call[] {
  vi.stubEnv("VITE_MOCK", "0");
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit = {}) => {
      const u = new URL(url, "http://polvo.test");
      const call: Call = {
        method: init.method ?? "GET",
        path: u.pathname,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      const res = handler(call) ?? {
        status: 404,
        body: { error: { code: "not_found", message: `No ${call.method} ${call.path}` } },
      };
      return Promise.resolve(
        new Response(JSON.stringify(res.body ?? {}), { status: res.status ?? 200 }),
      );
    }),
  );
  return calls;
}

function mountStack() {
  const router = createMemoryRouter(
    [
      { path: "/", element: <ProposalStack threadId={LEAD_CHAT} /> },
      { path: "/chat/:id", element: <p>a chat</p> },
    ],
    { initialEntries: ["/"] },
  );
  const qc = createQueryClient();
  qc.setDefaultOptions({
    ...qc.getDefaultOptions(),
    queries: { ...qc.getDefaultOptions().queries, retry: false },
  });
  render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => setActiveSpaceId(SPACE_ID));
afterEach(() => setActiveSpaceId(null));

describe("the proposal calls, as the API takes them", () => {
  it("paths and bodies", async () => {
    const calls = stubApi((c) =>
      c.path.endsWith("/proposals") && c.method === "GET"
        ? { body: { items: [proposal(1)] } }
        : c.path.endsWith("/decision")
          ? { body: { proposal: proposal(1, { state: "publishing" }), outcome: "publishing" } }
          : c.path.endsWith("/approve-stack")
            ? { body: { items: [] } }
            : { body: proposal(1) },
    );
    await expect(listThreadProposals(LEAD_CHAT)).resolves.toHaveLength(1);
    await proposeFromThread(LEAD_CHAT, { workspaceId: WS, stack: "none" });
    await getProposal(id(1));
    await updateProposal(id(1), { title: "New", draft: true });
    const seen = { tipSha: "a".repeat(40), textVersion: "v1" };
    await decideProposal(id(1), { decision: "reject", note: "No." });
    await decideProposal(id(1), { decision: "retry", ...seen });
    await approveProposalStack(id(1), { items: [{ id: id(1), ...seen }] });
    await withdrawProposal(id(1));
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ["GET", `/api/threads/${LEAD_CHAT}/proposals`, undefined],
      ["POST", `/api/threads/${LEAD_CHAT}/proposals`, { workspaceId: WS, stack: "none" }],
      ["GET", `/api/proposals/${id(1)}`, undefined],
      ["PATCH", `/api/proposals/${id(1)}`, { title: "New", draft: true }],
      ["POST", `/api/proposals/${id(1)}/decision`, { decision: "reject", note: "No." }],
      ["POST", `/api/proposals/${id(1)}/decision`, { decision: "retry", ...seen }],
      ["POST", `/api/proposals/${id(1)}/approve-stack`, { items: [{ id: id(1), ...seen }] }],
      ["POST", `/api/proposals/${id(1)}/withdraw`, undefined],
    ]);
  });
});

describe("the stack against the API's answers", () => {
  const list = (items: ProposalDto[]) => (c: Call) =>
    c.method === "GET" && c.path === `/api/threads/${LEAD_CHAT}/proposals`
      ? { body: { items } }
      : undefined;

  async function open() {
    const u = user();
    mountStack();
    const stack = await screen.findByTestId("proposal-stack");
    return { u, stack };
  }

  it("approve sends what the card showed; changed since: reads it again and says to look again", async () => {
    let shown = proposal(1);
    const calls = stubApi(
      (c) =>
        list([shown])(c) ??
        (c.path.endsWith("/decision")
          ? { body: { proposal: proposal(1, { title: "Task 1, rewritten" }), outcome: "changed" } }
          : undefined),
    );
    const { u, stack } = await open();
    // The agent rewrote it after this card was drawn: the next read shows the new text.
    shown = proposal(1, { title: "Task 1, rewritten", textVersion: "v1b" });
    await u.click(within(stack).getByRole("button", { name: "Approve" }));
    expect(
      await screen.findByText(
        "It changed since you looked, so nothing went out. Look at it again.",
      ),
    ).toBeInTheDocument();
    expect(calls.find((c) => c.path.endsWith("/decision"))?.body).toEqual({
      decision: "approve",
      tipSha: "a".repeat(40),
      textVersion: "v1",
    });
    await waitFor(() => expect(within(stack).getByText("Task 1, rewritten")).toBeInTheDocument());
  });

  it("approve stack sends each card's commit and text, bottom first", async () => {
    const calls = stubApi(
      (c) =>
        list([
          proposal(1),
          proposal(2, {
            parentId: id(1),
            baseKind: "stack",
            baseBranch: "polvo/task-1",
            tipSha: "c".repeat(40),
          }),
        ])(c) ?? (c.path.endsWith("/approve-stack") ? { body: { items: [] } } : undefined),
    );
    const { u, stack } = await open();
    await u.click(within(stack).getByRole("button", { name: "Approve stack" }));
    const dialog = await screen.findByRole("dialog", { name: "Approve these 2 pull requests?" });
    await u.click(within(dialog).getByRole("button", { name: "Approve 2" }));
    await waitFor(() =>
      expect(calls.find((c) => c.path.endsWith("/approve-stack"))?.body).toEqual({
        items: [
          { id: id(1), tipSha: "a".repeat(40), textVersion: "v1" },
          { id: id(2), tipSha: "c".repeat(40), textVersion: "v2" },
        ],
      }),
    );
  });

  it("an upper one approved before the lower one is open: says it waits", async () => {
    stubApi(
      (c) =>
        list([
          proposal(1, { state: "open", prUrl: "https://github.com/o/r/pull/3", prNumber: 3 }),
          proposal(2, { parentId: id(1), baseKind: "stack", baseBranch: "polvo/task-1" }),
        ])(c) ??
        (c.path.endsWith("/decision")
          ? { body: { proposal: proposal(2, { state: "approved" }), outcome: "waiting_parent" } }
          : undefined),
    );
    const { u, stack } = await open();
    await u.click(within(stack).getByRole("button", { name: "Approve" }));
    expect(
      await screen.findByText("Approved. It goes out once the pull request under it is open."),
    ).toBeInTheDocument();
  });

  it("an upper on a lower with commits not sent yet: says it waits for those, and why", async () => {
    stubApi(
      (c) =>
        list([
          proposal(1, {
            state: "open",
            unpushed: true,
            prUrl: "https://github.com/o/r/pull/3",
            prNumber: 3,
          }),
          proposal(2, { parentId: id(1), baseKind: "stack", baseBranch: "polvo/task-1" }),
        ])(c) ??
        (c.path.endsWith("/decision")
          ? { body: { proposal: proposal(2, { state: "approved" }), outcome: "waiting_parent" } }
          : undefined),
    );
    const { u, stack } = await open();
    const upper = within(stack)
      .getAllByTestId("proposal")
      .find((x) => x.textContent?.includes("Task 2"))!;
    expect(upper).toHaveTextContent(
      "It goes out after the new commits of Task 1 are sent: approve those first.",
    );
    await u.click(within(upper).getByRole("button", { name: "Approve" }));
    expect(
      await screen.findByText(
        "Approved. It goes out after the new commits of Task 1 are sent: approve those first.",
      ),
    ).toBeInTheDocument();
  });

  it("labels the text by who wrote it, not by who asked", async () => {
    stubApi(
      list([
        proposal(1, { proposedBy: "owner", textBy: "agent" }),
        proposal(2, { proposedBy: "owner", textBy: "owner" }),
        proposal(3, { proposedBy: "agent", textBy: "owner" }),
      ]),
    );
    const { stack } = await open();
    const cards = within(stack).getAllByTestId("proposal");
    expect(cards[0]).toHaveTextContent(/Written by .+\. Unverified\./);
    expect(cards[1]).toHaveTextContent("Proposed by you.");
    expect(cards[1]).not.toHaveTextContent("Unverified");
    expect(cards[2]).toHaveTextContent(/Proposed by .+, with your text\./);
    expect(cards[2]).not.toHaveTextContent("Unverified");
  });

  it("View changes shows the pinned range file by file", async () => {
    const diff = (tipSha: string) => ({
      proposalId: id(1),
      branch: "polvo/task-1",
      base: "main",
      baseSha: "b".repeat(40),
      tipSha,
      files: [
        {
          path: "src/parser.ts",
          status: "modified",
          additions: 1,
          deletions: 1,
          hidden: false,
          patch: "@@ -1 +1 @@\n-old line\n+new line\n",
        },
        { path: ".env", status: "added", additions: 0, deletions: 0, hidden: true, patch: "" },
      ],
      additions: 1,
      deletions: 1,
      truncated: false,
    });
    const calls = stubApi(
      (c) =>
        list([proposal(1)])(c) ??
        (c.path === `/api/proposals/${id(1)}/diff` ? { body: diff("a".repeat(40)) } : undefined),
    );
    const { u, stack } = await open();
    await u.click(within(stack).getByRole("button", { name: "View changes" }));
    const sheet = await screen.findByRole("dialog", { name: "Changes in Task 1" });
    expect(await within(sheet).findByText("+new line")).toBeInTheDocument();
    expect(within(sheet).getAllByTestId("diff-file")).toHaveLength(2);
    expect(within(sheet).queryByText(/changed since its card was drawn/)).toBeNull();
    expect(calls.some((c) => c.path === `/api/proposals/${id(1)}/diff`)).toBe(true);
  });

  it("View changes says when the proposal moved after its card was drawn", async () => {
    stubApi(
      (c) =>
        list([proposal(1)])(c) ??
        (c.path === `/api/proposals/${id(1)}/diff`
          ? {
              body: {
                proposalId: id(1),
                branch: "polvo/task-1",
                base: "main",
                baseSha: "b".repeat(40),
                tipSha: "c".repeat(40),
                files: [],
                additions: 0,
                deletions: 0,
                truncated: false,
              },
            }
          : undefined),
    );
    const { u, stack } = await open();
    await u.click(within(stack).getByRole("button", { name: "View changes" }));
    const sheet = await screen.findByRole("dialog", { name: "Changes in Task 1" });
    expect(
      await within(sheet).findByText("This proposal changed since its card was drawn."),
    ).toBeInTheDocument();
  });

  it("a refusal shows the server's sentence", async () => {
    stubApi(
      (c) =>
        list([proposal(1)])(c) ??
        (c.path.endsWith("/decision")
          ? {
              status: 409,
              body: {
                error: {
                  code: "conflict",
                  message: "Someone else decided this proposal first.",
                  details: { reason: "not_open" },
                },
              },
            }
          : undefined),
    );
    const { u, stack } = await open();
    await u.click(within(stack).getByRole("button", { name: "Approve" }));
    expect(
      await screen.findByText("Someone else decided this proposal first."),
    ).toBeInTheDocument();
  });

  it("a pull request address that is not plain https is no link", async () => {
    stubApi(
      list([
        proposal(1, { state: "open", prUrl: "javascript:alert(1)", prNumber: 7 }),
        proposal(2, { state: "open", prUrl: "http://github.com/o/r/pull/8", prNumber: 8 }),
        proposal(3, { state: "merged", prUrl: "https://github.com/o/r/pull/9", prNumber: 9 }),
      ]),
    );
    const { stack } = await open();
    await waitFor(() => expect(within(stack).getAllByTestId("proposal")).toHaveLength(3));
    expect(within(stack).queryByRole("link", { name: /#7/ })).toBeNull();
    expect(within(stack).queryByRole("link", { name: /#8/ })).toBeNull();
    expect(within(stack).getByRole("link", { name: /#9/ })).toHaveAttribute(
      "href",
      "https://github.com/o/r/pull/9",
    );
  });

  it("a child's chat gets its lead's stack: it shows only on the lead", async () => {
    const other = "00000000-0000-4000-8000-00000000c999";
    stubApi((c) =>
      c.path === `/api/threads/${LEAD_CHAT}/proposals`
        ? { body: { items: [proposal(1, { leadThreadId: other })] } }
        : undefined,
    );
    mountStack();
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    expect(screen.queryByTestId("proposal-stack")).toBeNull();
  });
});
