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
 * Pull request proposals against the real API's shapes (`apps/api/src/routes/proposals.ts`): the
 * network transport is on (`VITE_MOCK=0`) and `fetch` answers as the server does.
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
    files: 2,
    lines: 30,
    reasons: [],
    draft: false,
    state: "proposed",
    proposedBy: "agent",
    unpushed: false,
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
    await decideProposal(id(1), { decision: "reject", note: "No." });
    await decideProposal(id(1), { decision: "retry" });
    await approveProposalStack(id(1));
    await withdrawProposal(id(1));
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ["GET", `/api/threads/${LEAD_CHAT}/proposals`, undefined],
      ["POST", `/api/threads/${LEAD_CHAT}/proposals`, { workspaceId: WS, stack: "none" }],
      ["GET", `/api/proposals/${id(1)}`, undefined],
      ["PATCH", `/api/proposals/${id(1)}`, { title: "New", draft: true }],
      ["POST", `/api/proposals/${id(1)}/decision`, { decision: "reject", note: "No." }],
      ["POST", `/api/proposals/${id(1)}/decision`, { decision: "retry" }],
      ["POST", `/api/proposals/${id(1)}/approve-stack`, undefined],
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
    await u.click(within(stack).getByRole("button", { expanded: false }));
    return { u, stack };
  }

  it("a branch that moved since: says to look again", async () => {
    stubApi(
      (c) =>
        list([proposal(1)])(c) ??
        (c.path.endsWith("/decision")
          ? { body: { proposal: proposal(1, { note: "It changed." }), outcome: "changed" } }
          : undefined),
    );
    const { u, stack } = await open();
    await u.click(within(stack).getByRole("button", { name: "Approve" }));
    expect(
      await screen.findByText("It changed since you looked. Review it again."),
    ).toBeInTheDocument();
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

  it("a child's chat gets its lead's stack: the strip shows only on the lead", async () => {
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
