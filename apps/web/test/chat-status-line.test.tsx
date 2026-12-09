import { readFileSync } from "node:fs";
import { join } from "node:path";

import type {
  FinalReport,
  ProposalDto,
  SessionDto,
  SessionWorkDto,
  ThreadSegment,
  ThreadWorkspaceDto,
} from "@polvo/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@polvo/ui";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { spaceKey } from "../src/api/queryClient";
import { SPACE } from "../src/mock/fixtures/ids";
import type { Row } from "../src/routes/chat/history";
import { newRunView } from "../src/routes/chat/run";
import { ChangesSheet } from "../src/routes/chat/sheets";
import {
  conflictWords,
  FolderSync,
  resolveLabel,
  resolveMessage,
  SYNC_NOTE,
} from "../src/routes/chat/FolderSync";
import { StatusLine } from "../src/routes/chat/StatusLine";
import {
  branchFactsOf,
  gitSummary,
  statusLineOf,
  statusLineWords,
  type StatusLineInput,
} from "../src/routes/chat/workState";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { stubViewport } from "./helpers";

/*
 * The chat's status line: the setup (model, folders, how many are behind) and what the last
 * message left, in one quiet line under the message box. The setup opens its panel; the changes
 * open the Changes sheet, which says the branch. It replaced the cards that asked about changes
 * after a turn (chat-cards.test.tsx has the flow), the folder button of the top bar, the three
 * strips above the message box, and the "Thinks with" and "Works in" sheets.
 */

const THREAD = "00000000-0000-4000-8000-0000000000a1";
const SESSION = "00000000-0000-4000-8000-0000000000a2";
const FOLDER = "00000000-0000-4000-8000-0000000000a3";
const LEAD = "00000000-0000-4000-8000-0000000000a4";
const DOCS = "00000000-0000-4000-8000-0000000000a5";

const session = (over: Partial<SessionDto> = {}): SessionDto =>
  ({
    id: SESSION,
    workspaceId: FOLDER,
    branch: "agent/fix-title",
    changes: "none",
    prUrl: null,
    canOpenPr: true,
    ...over,
  }) as SessionDto;

const report = (files: number, additions = 0, deletions = 0) => ({
  files: Array.from({ length: files }, (_, i) => ({
    path: `src/f${i}.ts`,
    status: "modified" as const,
    additions: 1,
    deletions: 0,
    hidden: false,
  })),
  additions,
  deletions,
});

const input = (over: Partial<StatusLineInput> = {}): StatusLineInput => ({
  session: session(),
  workspaceName: "polvo-bot",
  baseBranch: "dev",
  report: null,
  proposals: [],
  work: [],
  threadId: THREAD,
  mergedInto: null,
  ...over,
});

const proposal = (over: Partial<ProposalDto> = {}): ProposalDto =>
  ({
    id: "00000000-0000-4000-8000-0000000000b1",
    leadThreadId: THREAD,
    source: { threadId: THREAD, title: "Fix title", agentId: null, agentName: null },
    workspaceId: FOLDER,
    branch: "agent/fix-title",
    remoteBranch: "polvo/fix-title",
    baseBranch: "dev",
    state: "proposed",
    draft: false,
    unpushed: false,
    prUrl: null,
    prNumber: null,
    ...over,
  }) as ProposalDto;

const work = (over: Partial<SessionWorkDto> = {}): SessionWorkDto =>
  ({
    sessionId: SESSION,
    threadId: THREAD,
    workspaceId: FOLDER,
    remoteBranch: "polvo/fix-title",
    unpushed: 0,
    pr: null,
    ...over,
  }) as SessionWorkDto;

/** The changes half as read: each part, then the open pull request. */
const texts = (a: StatusLineInput) => {
  const line = statusLineOf(a);
  return [...line.parts.map((p) => p.text), ...(line.pr ? [line.pr.text] : [])];
};
/** What the Changes sheet says about the branch: "branch → target", then each line. */
const facts = (a: StatusLineInput) => {
  const b = branchFactsOf(a);
  return b ? [b.target ? `${b.branch} → ${b.target}` : b.branch, ...b.lines] : null;
};
const fresh = (behind: number | null, ahead: number | null | undefined, baseBranch = "dev") => ({
  baseBranch,
  behind,
  ahead,
});

describe("what the line says about the changes", () => {
  it("is nothing for a clean folder and for a chat without one", () => {
    expect(texts(input())).toEqual([]);
    expect(texts(input({ freshness: fresh(2, 2) }))).toEqual([]);
    expect(texts(input({ workspaceName: null, session: session({ workspaceId: null }) }))).toEqual([]);
    expect(texts(input({ workspaceName: null, session: null }))).toEqual([]);
  });

  it("counts the uncommitted files with their lines, and that part alone is stronger", () => {
    const line = statusLineOf(
      input({ session: session({ changes: "uncommitted" }), report: report(3, 12, 4) }),
    );
    expect(line.parts.map((p) => p.text)).toEqual(["3 uncommitted files +12 −4"]);
    expect(line.parts.map((p) => p.tone)).toEqual(["waiting"]);
    // A phone says it shorter.
    expect(line.parts[0]!.diff).toEqual({
      words: "3 uncommitted files",
      short: "3 files",
      additions: 12,
      deletions: 4,
    });
    expect(statusLineWords(line)).toBe("3 uncommitted files: 12 lines added, 4 removed");
    expect(
      texts(input({ session: session({ changes: "uncommitted" }), report: report(1, 0, 0) })),
    ).toEqual(["1 uncommitted file"]);
  });

  it("says files are uncommitted without a number when no finished turn is on screen", () => {
    expect(texts(input({ session: session({ changes: "uncommitted" }) }))).toEqual([
      "Uncommitted files",
    ]);
  });

  it("does not count a turn's files once they were kept or discarded", () => {
    for (const changes of ["none", "discarded"] as const)
      expect(texts(input({ session: session({ changes }), report: report(3, 12, 4) }))).toEqual([]);
  });

  it("names another folder of the chat that has uncommitted files", () => {
    const folders = [
      { workspaceId: LEAD, name: "docs", branch: "agent/x", changes: "uncommitted", prUrl: null },
    ] as SessionDto["folders"];
    expect(texts(input({ session: session({ folders }) }))).toEqual(["Uncommitted files in docs"]);
  });

  it("says where a pull request on its way stands, in words", () => {
    const kept = session({ changes: "committed" });
    expect(texts(input({ session: kept, proposals: [proposal()] }))).toEqual([
      "Pull request waits for your OK",
    ]);
    // It waits on the owner, and it is answered in the Changes sheet: the stronger part.
    expect(statusLineOf(input({ session: kept, proposals: [proposal()] })).parts[0]!.tone).toBe(
      "waiting",
    );
    expect(texts(input({ session: kept, proposals: [proposal({ state: "publishing" })] }))).toEqual([
      "Pull request is being opened",
    ]);
    expect(texts(input({ session: kept, proposals: [proposal({ state: "failed" })] }))).toEqual([
      "Pull request could not be opened",
    ]);
    expect(texts(input({ session: kept, proposals: [proposal({ state: "blocked" })] }))).toEqual([
      "Pull request waits on another one",
    ]);
  });

  it("links the open pull request, and says nothing of one that was merged or closed", () => {
    const url = "https://github.com/a/b/pull/12";
    const open = proposal({ state: "open", prNumber: 12, prUrl: url });
    const sent = session({ changes: "pr_open" });
    expect(statusLineOf(input({ session: sent, proposals: [open] })).pr).toEqual({
      text: "Pull request #12 open",
      href: url,
    });
    expect(texts(input({ session: sent, proposals: [{ ...open, draft: true }] }))).toEqual([
      "Pull request #12 draft",
    ]);
    // An address that is not a plain link is never one.
    expect(
      statusLineOf(input({ session: sent, proposals: [{ ...open, prUrl: "javascript:alert(1)" }] }))
        .pr,
    ).toEqual({ text: "Pull request #12 open", href: undefined });
    for (const state of ["merged", "closed"] as const)
      expect(texts(input({ proposals: [proposal({ state, prNumber: 12, prUrl: url })] }))).toEqual(
        [],
      );
  });

  it("ignores another chat's proposal, another branch's, and one that was rejected or withdrawn", () => {
    const other = proposal({
      leadThreadId: LEAD,
      source: { threadId: LEAD, title: "Other", agentId: null, agentName: null },
    });
    const old = proposal({ branch: "agent/earlier", state: "merged", prNumber: 3 });
    const no = proposal({ state: "rejected" });
    expect(texts(input({ proposals: [other, old, no] }))).toEqual([]);
  });

  it("says how many pull requests of the chat's helpers wait for the owner's OK", () => {
    const helper = (n: number, over: Partial<ProposalDto> = {}) =>
      proposal({
        id: `00000000-0000-4000-8000-0000000000c${n}`,
        branch: `agent/helper-${n}`,
        source: { threadId: LEAD, title: `Helper ${n}`, agentId: null, agentName: null },
        ...over,
      });
    expect(statusLineOf(input({ proposals: [helper(1)] })).parts).toEqual([
      { key: "pr", text: "1 pull request waits for your OK", tone: "waiting" },
    ]);
    // With the chat's own: one count for all that wait. One on its way does not wait.
    expect(
      texts(
        input({
          session: session({ changes: "committed" }),
          proposals: [proposal(), helper(1), helper(2, { state: "publishing" })],
        }),
      ),
    ).toEqual(["2 pull requests wait for your OK"]);
    // A chat with no folder of its own still says so.
    expect(
      texts(input({ workspaceName: null, session: null, proposals: [helper(1), helper(2)] })),
    ).toEqual(["2 pull requests wait for your OK"]);
    // A child's chat is answered with its lead's stack: none of it is this chat's to approve.
    expect(texts(input({ proposals: [helper(1, { leadThreadId: LEAD })] }))).toEqual([]);
  });

  it("reads the pull request's number from its address when that is all there is", () => {
    const s = session({ changes: "pr_open", prUrl: "https://github.com/a/b/pull/77" });
    expect(texts(input({ session: s }))).toEqual(["Pull request #77 open"]);
    expect(texts(input({ session: session({ changes: "pr_open" }) }))).toEqual(["Pull request open"]);
  });

  it("a merged child says where its work went, and nothing about a branch that is gone", () => {
    const merged = input({
      session: session({ changes: "uncommitted" }),
      report: report(2, 1, 1),
      freshness: fresh(2, 2),
      mergedInto: { title: "Chapter 4 sprint" },
    });
    expect(texts(merged)).toEqual(["Merged into Chapter 4 sprint"]);
    expect(facts(merged)).toBeNull();
  });
});

describe("what the Changes sheet says about the branch", () => {
  it("sums git up against the base: behind, ahead, both, or nothing when level", () => {
    expect(gitSummary(2, 2, "dev")).toBe("2 commits behind, 2 commits ahead of dev");
    expect(gitSummary(1, 1, "main")).toBe("1 commit behind, 1 commit ahead of main");
    expect(gitSummary(3, 0, "dev")).toBe("3 commits behind dev");
    expect(gitSummary(0, 1, "dev")).toBe("1 commit ahead of dev");
    expect(gitSummary(0, 0, "dev")).toBeNull();

    expect(facts(input({ freshness: fresh(2, 2) }))).toEqual([
      "agent/fix-title → dev",
      "2 commits behind, 2 commits ahead of dev",
    ]);
    // A count the server could not tell is not guessed.
    expect(facts(input({ freshness: fresh(null, undefined) }))).toEqual(["agent/fix-title → dev"]);
    expect(facts(input({ baseBranch: null }))).toEqual(["agent/fix-title"]);
  });

  it("names the chat's picked target, not the folder's default branch, before any pull request", () => {
    // The folder's default is dev; the chat goes to release/1.2, as the server measured it.
    expect(facts(input({ baseBranch: "dev", freshness: fresh(2, 0, "release/1.2") }))).toEqual([
      "agent/fix-title → release/1.2",
      "2 commits behind release/1.2",
    ]);
    // Not measured yet: the target the line was given (the chat's pick, else the default).
    expect(facts(input({ baseBranch: "release/1.2", freshness: null }))).toEqual([
      "agent/fix-title → release/1.2",
    ]);
    // A proposal or an open pull request says where it really goes.
    expect(
      facts(input({ freshness: fresh(0, 0, "release/1.2"), proposals: [proposal({ baseBranch: "main" })] })),
    ).toEqual(["polvo/fix-title → main"]);
  });

  it("is nothing before the first message and for a chat without a folder", () => {
    expect(facts(input({ session: null }))).toBeNull();
    expect(facts(input({ session: session({ branch: null }) }))).toBeNull();
    expect(facts(input({ workspaceName: null }))).toBeNull();
  });

  it("says kept changes are ahead, and commits are not pushed only once the branch is on GitHub", () => {
    const kept = session({ changes: "committed" });
    expect(facts(input({ session: kept, freshness: fresh(0, 2) }))).toEqual([
      "agent/fix-title → dev",
      "2 commits ahead of dev",
    ]);
    expect(facts(input({ work: [work({ unpushed: 2 })] }))).toEqual([
      "polvo/fix-title → dev",
      "2 commits not pushed yet",
    ]);
    // A branch equal to its base has nothing to push, even with a count read against a stale head.
    expect(facts(input({ work: [work({ unpushed: 132 })], freshness: fresh(0, 0) }))).toEqual([
      "polvo/fix-title → dev",
    ]);
    expect(facts(input({ work: [work({ unpushed: 1 })], freshness: fresh(0, 1) }))).toEqual([
      "polvo/fix-title → dev",
      "1 commit ahead of dev",
      "1 commit not pushed yet",
    ]);
    // Nothing on GitHub yet: "ahead" already counts the same commits.
    expect(
      facts(input({ work: [work({ remoteBranch: null, unpushed: 2 })], freshness: fresh(0, 2) })),
    ).toEqual(["agent/fix-title → dev", "2 commits ahead of dev"]);
    // An open pull request's base is where it goes.
    const pr = { number: 40, url: "https://github.com/a/b/pull/40", state: "open", draft: true, title: "", base: "main" };
    expect(facts(input({ work: [work({ unpushed: 1, pr: pr as SessionWorkDto["pr"] })] }))).toEqual([
      "polvo/fix-title → main",
      "1 commit not pushed yet",
    ]);
    expect(
      facts(
        input({
          session: session({ changes: "pr_open" }),
          proposals: [proposal({ state: "open", unpushed: true, prNumber: 1 })],
        }),
      ),
    ).toEqual(["polvo/fix-title → dev", "New commits not sent yet"]);
    // A helper's row is not this chat's.
    expect(facts(input({ work: [work({ sessionId: LEAD, unpushed: 5 })] }))).toEqual([
      "agent/fix-title → dev",
    ]);
  });
});

describe("the line on screen", () => {
  afterEach(() => {
    setActiveSpaceId(null);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const turn = (sessionId: string, r: ReturnType<typeof report> | null, id: string): Row =>
    ({
      kind: "turn",
      id: `turn:${id}`,
      at: "2026-01-01T00:00:00.000Z",
      run: { ...newRunView(id, r ? "succeeded" : "running"), report: r as FinalReport | null },
      live: !r,
      prompt: null,
      sessionId,
      memory: null,
    });

  const NOTES = "00000000-0000-4000-8000-0000000000a6";
  const HARNESSES = [
    {
      id: "claude",
      pluginId: "claude",
      name: "Claude Code",
      reportsCost: true,
      models: [
        { id: "opus", name: "Opus 4.5" },
        { id: "sonnet", name: "Sonnet 4.5" },
      ],
    },
    { id: "codex", pluginId: "codex", name: "Codex", reportsCost: true, models: [{ id: "gpt", name: "GPT-5.1 Codex" }] },
  ];
  type Folder = ThreadWorkspaceDto["folders"][number];
  const chatFolder = (over: Partial<Folder> & Pick<Folder, "workspaceId" | "name">): Folder => ({
    kind: "git",
    primary: false,
    baseBranch: "main",
    defaultBaseBranch: "main",
    branch: "agent/fix-title",
    remoteBranch: null,
    behind: 0,
    ahead: 0,
    changes: "none",
    status: "ready",
    ...over,
  });
  const WS: ThreadWorkspaceDto = {
    harness: "claude",
    model: "opus",
    folders: [
      chatFolder({ workspaceId: FOLDER, name: "polvo-bot", primary: true, baseBranch: "dev", defaultBaseBranch: "dev", behind: 60 }),
      chatFolder({ workspaceId: DOCS, name: "docs", behind: 3 }),
    ],
    agentDefaults: [],
    maxFolders: 5,
  };
  const SEGMENT: ThreadSegment = {
    index: 0,
    sessionId: SESSION,
    harness: "claude",
    model: "opus",
    pickedBy: "owner",
    workspaceId: FOLDER,
    workspaceName: "polvo-bot",
    branch: "agent/fix-title",
  };

  function show(p: {
    session?: SessionDto | null;
    segment?: Partial<ThreadSegment>;
    ws?: ThreadWorkspaceDto | null;
    rows?: Row[];
    mergedInto?: { title: string } | null;
    onOpen?: (() => void) | null;
    proposals?: ProposalDto[];
  } = {}) {
    setActiveSpaceId(SPACE.polvera);
    const qc = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });
    qc.setQueryData(spaceKey(SPACE.polvera, "workspaces"), [
      { id: FOLDER, name: "polvo-bot", defaultBranch: "dev" },
      { id: DOCS, name: "docs", defaultBranch: "main" },
      { id: NOTES, name: "notes", defaultBranch: "main" },
    ]);
    qc.setQueryData(spaceKey(SPACE.polvera, "harnesses"), HARNESSES);
    if (p.ws !== null) qc.setQueryData(spaceKey(SPACE.polvera, "threads", THREAD, "workspace"), p.ws ?? WS);
    qc.setQueryData(spaceKey(SPACE.polvera, "proposals", "thread", THREAD), p.proposals ?? []);
    qc.setQueryData(spaceKey(SPACE.polvera, "work", "thread", THREAD), []);
    qc.setQueryData(spaceKey(SPACE.polvera, "sessions", SESSION, "freshness"), { items: [] });
    // A notes folder that is not git: its branches answer 409 not_git.
    qc.setQueryData(spaceKey(SPACE.polvera, "workspaces", DOCS, "branches"), {
      defaultBranch: "main",
      items: [
        { name: "main", sha: "a", committedAt: null },
        { name: "dev", sha: "b", committedAt: null },
      ],
      fetchedAt: null,
    });
    const onOpen = p.onOpen === undefined ? vi.fn() : p.onOpen;
    const view = render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <ToastProvider>
            <StatusLine
              threadId={THREAD}
              segment={{ ...SEGMENT, ...p.segment }}
              session={p.session === undefined ? session() : p.session}
              rows={p.rows ?? []}
              mergedInto={p.mergedInto ?? null}
              onOpen={onOpen}
              agentName="Ori"
            />
          </ToastProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
    return { ...view, onOpen, qc };
  }

  /** Answer every request; keep what was sent with PATCH. `answer` may answer a change otherwise. */
  function serve(answer: (body: unknown) => { status: number; body: unknown } | undefined = () => undefined) {
    const sent: { method: string; path: string; body: unknown }[] = [];
    vi.stubEnv("VITE_MOCK", "0");
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string | URL | Request, init?: RequestInit) => {
        const path = new URL(String(url instanceof Request ? url.url : url), "http://x").pathname;
        const method = init?.method ?? "GET";
        const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null;
        if (method !== "GET") sent.push({ method, path, body });
        // Reads are not this test's: what the cache holds stays.
        if (method === "GET")
          return Promise.resolve(
            new Response(JSON.stringify({ error: { code: "not_found", message: "" } }), { status: 404 }),
          );
        const a = answer(body);
        if (a) return Promise.resolve(new Response(JSON.stringify(a.body), { status: a.status }));
        return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
      }),
    );
    return sent;
  }

  const panel = () => within(screen.getByRole("dialog", { name: "Thinks with, works in" }));
  const openPanel = () => fireEvent.click(screen.getByTestId("status-setup"));

  it("says the setup on every chat: the model, the start folder and how many more, how many are behind", () => {
    show();
    const setup = screen.getByTestId("status-setup");
    expect(setup).toHaveTextContent(/^Opus 4\.5polvo-bot \+12 folders behind$/);
    expect(setup).toHaveAccessibleName(
      "Claude Code · Opus 4.5. polvo-bot +1. 2 folders behind. Change model and folders",
    );
    // No branch on the line: the panel's rows and the Changes sheet say it.
    expect(screen.getByTestId("status-line")).not.toHaveTextContent(/agent\/|→/);
  });

  it("reads `<model> · No folder` for a chat that only chats, and Auto with its program", () => {
    show({ ws: { ...WS, model: null, folders: [] }, segment: { workspaceId: null, workspaceName: null } });
    expect(screen.getByTestId("status-setup")).toHaveTextContent(/^Claude Code · AutoNo folder$/);
  });

  it("says no setup until the server tells the chat's workspace; the changes still show", () => {
    show({ ws: null, session: session({ changes: "uncommitted" }), rows: [turn(SESSION, report(3, 12, 4), "00000000-0000-4000-8000-0000000000d2")] });
    expect(screen.queryByTestId("status-setup")).toBeNull();
    expect(screen.getByTestId("status-open")).toHaveTextContent(/^3 uncommitted files \+12 −4$/);
  });

  it("is shorter on a phone, still one line", () => {
    stubViewport("phone");
    show({
      session: session({ changes: "uncommitted" }),
      rows: [turn(SESSION, report(3, 12, 4), "00000000-0000-4000-8000-0000000000d2")],
    });
    expect(screen.getByTestId("status-setup")).toHaveTextContent(/^Opus 4\.5polvo-bot \+12 behind$/);
    expect(screen.getByTestId("status-open")).toHaveTextContent(/^3 files \+12 −4$/);
  });

  it("counts from the newest finished turn of this conversation, and opens the changes from there", () => {
    const other = "00000000-0000-4000-8000-0000000000c1";
    const { onOpen } = show({
      session: session({ changes: "uncommitted" }),
      rows: [
        turn(SESSION, report(1, 1, 0), "00000000-0000-4000-8000-0000000000d1"),
        turn(SESSION, report(3, 12, 4), "00000000-0000-4000-8000-0000000000d2"),
        // An earlier conversation of the chat, and a run still going: neither is counted.
        turn(other, report(9, 9, 9), "00000000-0000-4000-8000-0000000000d3"),
        turn(SESSION, null, "00000000-0000-4000-8000-0000000000d4"),
      ],
    });
    const line = screen.getByTestId("status-line");
    expect(line).toHaveClass("status-line--waiting");
    const open = screen.getByTestId("status-open");
    expect(open).toHaveTextContent(/^3 uncommitted files \+12 −4$/);
    expect(open).toHaveAccessibleName(
      "3 uncommitted files: 12 lines added, 4 removed. Open the changes",
    );
    // The two counts are elements of their own (each in its diff colour); the words are not.
    const part = line.querySelector('[data-part="uncommitted"]')!;
    expect(part.querySelector(".status-line__add")).toHaveTextContent(/^\+12$/);
    expect(part.querySelector(".status-line__del")).toHaveTextContent(/^−4$/);
    expect(part).toHaveClass("is-waiting");
    fireEvent.click(open);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("offers the Changes sheet for kept or sent changes, and nothing for a clean folder", () => {
    const clean = show();
    expect(screen.queryByTestId("status-open")).toBeNull();
    clean.unmount();
    for (const changes of ["committed", "pr_open"] as const) {
      const { onOpen, unmount } = show({ session: session({ changes }) });
      const open = screen.getByRole("button", { name: "Open the changes" });
      expect(open).toHaveTextContent(/^Changes$/);
      fireEvent.click(open);
      expect(onOpen).toHaveBeenCalledTimes(1);
      unmount();
    }
  });

  it("shows the open pull request as a link to GitHub, outside the buttons", () => {
    const url = "https://github.com/a/b/pull/53";
    show({
      session: session({ changes: "pr_open" }),
      proposals: [proposal({ state: "open", prNumber: 53, prUrl: url })],
    });
    const link = screen.getByRole("link", { name: /Pull request #53 open/ });
    expect(link).toHaveAttribute("href", url);
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.getByTestId("status-setup")).not.toContainElement(link);
  });

  it("is words only on a merged child and where nothing can be changed", () => {
    const merged = show({ mergedInto: { title: "Chapter 4 sprint" } });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByTestId("status-line")).toHaveTextContent("Merged into Chapter 4 sprint");
    merged.unmount();
    // An archived chat, or one whose agent was deleted: it still says the state, read-only.
    show({ session: session({ changes: "uncommitted" }), onOpen: null });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByTestId("status-line")).toHaveTextContent(/Uncommitted files$/);
  });

  describe("the setup panel", () => {
    it("opens above the line with the program, Auto first, and every folder ticked or not", () => {
      show();
      openPanel();
      expect(screen.getByTestId("status-setup")).toHaveAttribute("aria-expanded", "true");
      const p = panel();
      expect(p.getByRole("radiogroup", { name: "Program" })).toBeInTheDocument();
      expect(p.getByRole("radio", { name: "Claude Code" })).toHaveAttribute("aria-checked", "true");
      const models = p.getByRole("radiogroup", { name: "Model" });
      expect(within(models).getAllByRole("radio").map((r) => r.textContent)).toEqual([
        "Auto",
        "Opus 4.5",
        "Sonnet 4.5",
      ]);
      expect(within(models).getByRole("radio", { name: "Opus 4.5" })).toHaveAttribute("aria-checked", "true");
      const boxes = p.getAllByRole("checkbox");
      expect(boxes.map((b) => (b as HTMLInputElement).checked)).toEqual([true, true, false]);
      // The start folder says so; the other ticked one offers it.
      expect(p.getByText("Starts here")).toBeInTheDocument();
      expect(p.getByRole("button", { name: "Start in docs" })).toBeInTheDocument();
      // Each git folder: its branch, where it goes, how far behind, Sync.
      // A long name may end in an ellipsis: its tooltip gives it whole.
      expect(p.getByRole("button", { name: "polvo-bot goes to dev. Change" })).toContainElement(p.getByTitle("dev"));
      expect(p.getByRole("button", { name: "Fetch and sync polvo-bot" })).toBeInTheDocument();
      expect(p.getAllByText("agent/fix-title")).toHaveLength(2);
      expect(p.getAllByTitle("agent/fix-title").length).toBeGreaterThan(0);
      // Nothing changed: only Done.
      expect(p.getByTestId("setup-foot")).toHaveTextContent(/^Done$/);
      fireEvent.click(p.getByRole("button", { name: "Done" }));
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("asks before another model of the same program (it hands over too), then sends only that", async () => {
      const sent = serve();
      show();
      openPanel();
      fireEvent.click(panel().getByRole("radio", { name: "Sonnet 4.5" }));
      expect(panel().getByTestId("setup-foot")).toHaveTextContent("Applies from your next message.");
      fireEvent.click(panel().getByRole("button", { name: "Apply" }));
      expect(panel().getByTestId("setup-foot")).toHaveTextContent(
        "Ori will continue on Claude Code · Sonnet 4.5.We'll carry the conversation over as a summary",
      );
      expect(sent).toHaveLength(0);
      fireEvent.click(panel().getByRole("button", { name: "Switch" }));
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]).toEqual({
        method: "PATCH",
        path: `/api/threads/${THREAD}`,
        body: { harness: "claude", model: "sonnet" },
      });
    });

    it("ticks a folder and moves a base without a question; the folder set goes whole", async () => {
      const sent = serve();
      show();
      openPanel();
      fireEvent.click(panel().getByRole("checkbox", { name: /notes/ }));
      fireEvent.click(panel().getByRole("button", { name: "docs goes to main. Change" }));
      fireEvent.click(await panel().findByRole("radio", { name: "dev" }));
      fireEvent.click(panel().getByRole("button", { name: "Apply" }));
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]!.body).toEqual({
        folders: [
          { workspaceId: FOLDER, baseBranch: null },
          { workspaceId: DOCS, baseBranch: "dev" },
          { workspaceId: NOTES, baseBranch: null },
        ],
      });
    });

    it("finds a branch past the newest fifty by the start of its name, says the list is cut short, and fetches once", async () => {
      const sent = serve();
      const { qc } = show();
      const list = (items: { name: string }[]) => ({
        defaultBranch: "main",
        items: items.map((b, i) => ({ ...b, sha: `s${i}`, committedAt: null })),
        fetchedAt: null,
      });
      qc.setQueryData(
        spaceKey(SPACE.polvera, "workspaces", DOCS, "branches"),
        list(Array.from({ length: 50 }, (_, i) => ({ name: `feature/${i}` }))),
      );
      qc.setQueryData(
        spaceKey(SPACE.polvera, "workspaces", DOCS, "branches", { q: "release" }),
        list([{ name: "release/1.2" }]),
      );
      openPanel();
      fireEvent.click(panel().getByRole("button", { name: "docs goes to main. Change" }));
      const goesTo = () => within(panel().getByRole("radiogroup", { name: "Goes to" }));
      expect(goesTo().getAllByRole("radio")).toHaveLength(50);
      expect(panel().getByText("The 50 newest branches. Type the start of a name for another.")).toBeInTheDocument();
      // Opening the list fetches the folder once, so a branch pushed since shows too.
      const refreshes = () =>
        vi
          .mocked(globalThis.fetch)
          .mock.calls.map(([u]) => String(u instanceof Request ? u.url : u))
          .filter((u) => u.includes(`/workspaces/${DOCS}/branches`) && u.includes("refresh=true"));
      await waitFor(() => expect(refreshes()).toHaveLength(1));
      fireEvent.change(panel().getByRole("textbox", { name: "Find a branch" }), {
        target: { value: "release" },
      });
      fireEvent.click(await panel().findByRole("radio", { name: "release/1.2" }));
      expect(panel().queryByRole("radiogroup", { name: "Goes to" })).toBeNull();
      expect(refreshes()).toHaveLength(1);
      fireEvent.click(panel().getByRole("button", { name: "Apply" }));
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]!.body).toEqual({
        folders: [
          { workspaceId: FOLDER, baseBranch: null },
          { workspaceId: DOCS, baseBranch: "release/1.2" },
        ],
      });
    });

    it("asks calmly before another program: Switch or Cancel, the choices held, Escape goes back", async () => {
      const sent = serve();
      show();
      openPanel();
      fireEvent.click(panel().getByRole("radio", { name: "Codex" }));
      // Another program lands on Auto.
      expect(panel().getByRole("radio", { name: "Auto" })).toHaveAttribute("aria-checked", "true");
      fireEvent.click(panel().getByRole("button", { name: "Apply" }));
      const foot = panel().getByTestId("setup-foot");
      expect(foot).toHaveTextContent(
        "Ori will continue on Codex · Auto.We'll carry the conversation over as a summary, so some detail may not make it.",
      );
      expect(within(foot).getAllByRole("button").map((b) => b.textContent)).toEqual(["Cancel", "Switch"]);
      expect(screen.getByRole("dialog").querySelector(".setup-panel__body")).toHaveAttribute("inert");
      // Escape steps back to the choices; the panel stays open.
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
      expect(panel().getByRole("button", { name: "Apply" })).toBeInTheDocument();
      fireEvent.click(panel().getByRole("button", { name: "Apply" }));
      fireEvent.click(panel().getByRole("button", { name: "Switch" }));
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]!.body).toEqual({ harness: "codex" });
      // It never says a new conversation starts.
      expect(document.body).not.toHaveTextContent(/new conversation/i);
    });

    it("asks about changes nobody settled when the server says so, after the panel closes, and repeats with the answer", async () => {
      const unsaved = {
        reason: "unsaved_work",
        files: 2,
        additions: 5,
        deletions: 1,
        appCommits: 0,
        options: ["commit", "discard"],
      };
      const sent = serve((body) =>
        (body as { decision?: string } | null)?.decision
          ? undefined
          : { status: 409, body: { error: { code: "conflict", message: "Unsaved work", details: unsaved } } },
      );
      show({ session: session({ changes: "uncommitted" }) });
      openPanel();
      fireEvent.click(panel().getByRole("radio", { name: "Codex" }));
      fireEvent.click(panel().getByRole("button", { name: "Apply" }));
      fireEvent.click(panel().getByRole("button", { name: "Switch" }));
      const ask = await screen.findByRole("dialog", { name: "First, the changes" });
      // The panel closed on Apply: the question stands alone.
      expect(screen.queryByRole("dialog", { name: "Thinks with, works in" })).toBeNull();
      expect(ask).toHaveTextContent("2 files changed (+5 −1).");
      fireEvent.click(within(ask).getByRole("button", { name: "Keep changes and switch" }));
      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[0]).toEqual({ method: "PATCH", path: `/api/threads/${THREAD}`, body: { harness: "codex" } });
      expect(sent[1]).toEqual({
        method: "PATCH",
        path: `/api/threads/${THREAD}`,
        body: { harness: "codex", decision: "commit" },
      });
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "First, the changes" })).toBeNull());
    });

    it("asks the same before another start folder, and Cancel keeps the choices", () => {
      serve();
      show();
      openPanel();
      fireEvent.click(panel().getByRole("button", { name: "Start in docs" }));
      fireEvent.click(panel().getByRole("button", { name: "Apply" }));
      expect(panel().getByTestId("setup-foot")).toHaveTextContent("Ori will continue in docs.");
      fireEvent.click(within(panel().getByTestId("setup-foot")).getByRole("button", { name: "Cancel" }));
      expect(panel().getByRole("button", { name: "Apply" })).toBeInTheDocument();
      expect(panel().getByText("Starts here").closest("li")).toHaveTextContent("docs");
    });

    it("asks nothing before the first message", async () => {
      const sent = serve();
      show({ segment: { sessionId: null, branch: null } });
      openPanel();
      fireEvent.click(panel().getByRole("radio", { name: "Codex" }));
      fireEvent.click(panel().getByRole("button", { name: "Apply" }));
      await waitFor(() => expect(sent).toHaveLength(1));
    });

    it("is a sheet from the bottom on a phone", () => {
      stubViewport("phone");
      show();
      openPanel();
      const sheet = screen.getByRole("dialog", { name: "Thinks with, works in" });
      expect(sheet).toHaveClass("polvo-sheet__panel");
      expect(within(sheet).getByRole("button", { name: "Done" })).toBeInTheDocument();
    });
  });
});

describe("what moved into the Changes sheet", () => {
  afterEach(() => {
    setActiveSpaceId(null);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function sheet(
    freshness: { behind: number | null; ahead: number | null }[],
    busy = false,
    onAsk: ((text: string) => void) | null = null,
  ) {
    setActiveSpaceId(SPACE.polvera);
    const qc = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });
    qc.setQueryData(spaceKey(SPACE.polvera, "sessions", SESSION, "freshness"), {
      items: freshness.map((f, i) => ({
        workspaceId: i === 0 ? FOLDER : DOCS,
        name: i === 0 ? "polvo-bot" : "docs",
        baseBranch: "dev",
        ...f,
      })),
    });
    render(
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <ChangesSheet
            open
            onClose={() => undefined}
            session={session()}
            workspaceName="polvo-bot"
            onKeep={() => undefined}
            onDiscard={() => undefined}
            onRequestPr={() => undefined}
            keeping={false}
            sync={
              <FolderSync sessionId={SESSION} busy={busy} agentName="Shop Assistant" onAsk={onAsk} />
            }
            more={<section data-testid="more">Pull requests</section>}
          />
        </ToastProvider>
      </QueryClientProvider>,
    );
    return within(await screen.findByRole("dialog", { name: "Changes" }));
  }

  it("offers Fetch and sync there while the folder is behind, and syncs that folder", async () => {
    const sent: { path: string; body: unknown }[] = [];
    vi.stubEnv("VITE_MOCK", "0");
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string | URL | Request, init?: RequestInit) => {
        const path = new URL(String(url instanceof Request ? url.url : url), "http://x").pathname;
        if (init?.method === "POST" && typeof init.body === "string")
          sent.push({ path, body: JSON.parse(init.body) as unknown });
        return Promise.resolve(
          new Response(JSON.stringify(init?.method === "POST" ? { status: "synced", behind: 0 } : { items: [] }), {
            status: 200,
          }),
        );
      }),
    );
    const s = await sheet([{ behind: 2, ahead: 1 }]);
    const sync = s.getByTestId("folder-sync");
    expect(sync).toHaveTextContent("polvo-bot is 2 commits behind dev");
    expect(sync).toHaveTextContent(SYNC_NOTE);
    fireEvent.click(within(sync).getByRole("button", { name: "Fetch and sync" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ path: `/api/sessions/${SESSION}/sync`, body: { workspaceId: FOLDER } });
    expect(await screen.findByText("polvo-bot is up to date")).toBeInTheDocument();
  });

  it("does not offer it when the folder is level; the quiet sections come last", async () => {
    const level = await sheet([{ behind: 0, ahead: 3 }]);
    expect(level.queryByTestId("folder-sync")).toBeNull();
    expect(level.queryByRole("button", { name: "Fetch and sync" })).toBeNull();
    // The quiet sections come last, after the files and the notes.
    expect(level.getByTestId("more")).toBeInTheDocument();
    expect(
      level.getByTestId("changes-none").compareDocumentPosition(level.getByTestId("more")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  /** Every sync answers that these files would conflict. */
  function conflicting(files: string[]) {
    vi.stubEnv("VITE_MOCK", "0");
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string | URL | Request, init?: RequestInit) =>
        Promise.resolve(
          new Response(
            JSON.stringify(
              init?.method === "POST"
                ? { status: "conflicts", behind: 2, conflicts: files }
                : {
                    items: [
                      { workspaceId: FOLDER, name: "polvo-bot", baseBranch: "dev", behind: 2, ahead: 1 },
                    ],
                  },
            ),
            { status: 200 },
          ),
        ),
      ),
    );
  }

  it("pins what is sent to the agent when a sync would conflict", () => {
    const f = { name: "polvo-bot", baseBranch: "dev" };
    expect(resolveLabel("Shop Assistant")).toBe("Ask Shop Assistant to resolve");
    expect(conflictWords(f, ["README.md", "src/a.ts"])).toBe(
      "README.md and src/a.ts changed in dev too, so polvo-bot can't be synced by itself. Nothing was changed.",
    );
    expect(resolveMessage(f, ["README.md", "src/a.ts"])).toBe(
      "Fetch and sync could not bring polvo-bot up to date: merging dev into your branch conflicts in README.md and src/a.ts. Merge the latest dev into your branch, resolve the conflicts in those files so that both sides' changes are kept where they can be, check that it still builds, and tell me what you decided in each file.",
    );
    // Every file is named, up to twenty; past that the rest are counted.
    const many = Array.from({ length: 23 }, (_, i) => `f${i}.ts`);
    expect(resolveMessage(f, many)).toContain("f19.ts and 3 more.");
    expect(resolveMessage(f, many)).not.toContain("f20.ts");
  });

  it("a sync that would conflict names the files and hands them to the agent, as a message", async () => {
    conflicting(["README.md", "src/a.ts"]);
    const onAsk = vi.fn();
    const s = await sheet([{ behind: 2, ahead: 1 }], false, onAsk);
    expect(s.queryByTestId("sync-conflicts")).toBeNull();
    fireEvent.click(s.getByRole("button", { name: "Fetch and sync" }));
    const block = await s.findByTestId("sync-conflicts");
    expect(block).toHaveTextContent(
      "README.md and src/a.ts changed in dev too, so polvo-bot can't be synced by itself. Nothing was changed.",
    );
    // One way out, and no merge or rebase controls anywhere in the sheet.
    expect(
      s
        .getAllByRole("button")
        .map((b) => b.textContent)
        .filter((t) => /merge|rebase/i.test(t ?? "")),
    ).toEqual([]);
    expect(s.getByRole("button", { name: "Fetch and sync" })).toBeInTheDocument();
    fireEvent.click(within(block).getByRole("button", { name: "Ask Shop Assistant to resolve" }));
    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(onAsk).toHaveBeenCalledWith(
      resolveMessage({ name: "polvo-bot", baseBranch: "dev" }, ["README.md", "src/a.ts"]),
    );
  });

  it("holds the hand-off while the agent works, and says why", async () => {
    conflicting(["README.md"]);
    const onAsk = vi.fn();
    setActiveSpaceId(SPACE.polvera);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(spaceKey(SPACE.polvera, "sessions", SESSION, "freshness"), {
      items: [{ workspaceId: FOLDER, name: "polvo-bot", baseBranch: "dev", behind: 2, ahead: 1 }],
    });
    const ui = (busy: boolean) => (
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <FolderSync sessionId={SESSION} busy={busy} agentName="Shop Assistant" onAsk={onAsk} />
        </ToastProvider>
      </QueryClientProvider>
    );
    const view = render(ui(false));
    fireEvent.click(screen.getByRole("button", { name: "Fetch and sync" }));
    await screen.findByTestId("sync-conflicts");
    // A run starts: the button waits and its title says why.
    view.rerender(ui(true));
    const ask = screen.getByRole("button", { name: "Ask Shop Assistant to resolve" });
    expect(ask).toBeDisabled();
    expect(ask).toHaveAttribute("title", "Wait until the agent is done.");
    fireEvent.click(ask);
    expect(onAsk).not.toHaveBeenCalled();
  });

  it("holds Fetch and sync while the agent works", async () => {
    const s = await sheet([{ behind: 1, ahead: 0 }], true);
    expect(s.getByRole("button", { name: "Fetch and sync" })).toBeDisabled();
  });
});

describe("the status line's look", () => {
  const css = readFileSync(join(import.meta.dirname, "../src/routes/chat/chat.css"), "utf8");
  const block = css
    .slice(css.indexOf(".status-line {"), css.indexOf("/* the kit's picker"))
    .replace(/\/\*[\s\S]*?\*\//g, "");

  it("uses the theme's tokens only, so it is right in light and in dark", () => {
    expect(block).toContain(".status-line__part.is-waiting");
    // No colour of its own: every colour is a token that both themes define.
    expect(block).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
    const colours = [...block.matchAll(/color:\s*([^;]+);/g)].map((m) => m[1]);
    // Words in the three inks; the two diff tokens are for the pair of counts and nothing else.
    expect(new Set(colours)).toEqual(
      new Set([
        "var(--polvo-text-muted)",
        "var(--polvo-text-subtle)",
        "var(--polvo-text)",
        "var(--polvo-diff-add)",
        "var(--polvo-diff-del)",
      ]),
    );
    expect(block).toMatch(/\.status-line__add \{\s*color: var\(--polvo-diff-add\);\s*\}/);
    expect(block).toMatch(/\.status-line__del \{\s*color: var\(--polvo-diff-del\);\s*\}/);
    // The open panel's button is a fill, and hover an overlay on top: hovered, it still reads open.
    expect(block).toMatch(/\.status-line__setup\[aria-expanded="true"\] \{[^}]*--_bg: var\(--polvo-surface-2\)/);
    expect(block).toMatch(/\.status-line > \.polvo-button:hover \{[^}]*background-image: linear-gradient\(var\(--polvo-hover-overlay\)/);
    expect(block).not.toMatch(/--_bg-hover/);
  });

  it("never scrolls sideways: the line wraps (one line on a phone), and a long name is cut with an ellipsis", () => {
    expect(block).toMatch(/\.status-line \{[^}]*flex-wrap: wrap/);
    expect(block).toMatch(/\.status-line \{[^}]*max-width: 100%/);
    expect(block).toMatch(/\.status-line > \.polvo-button \{[^}]*min-width: 0/);
    expect(block).toMatch(/\.status-line__name \{[^}]*text-overflow: ellipsis/);
    expect(block).toMatch(/\.status-line__part \{[^}]*overflow-wrap: anywhere/);
    expect(block).not.toMatch(/overflow-x/);
    expect(block).toMatch(/@media \(max-width: 767px\) \{\s*\.status-line \{\s*flex-wrap: nowrap/);
    expect(block).toMatch(/\.status-line__part--folders \{\s*flex: 0 1 auto/);
  });

  it("never reads as an error or as a question: no flame and no lime", () => {
    expect(block).not.toMatch(/danger|flame|lime|warning/);
  });
});

describe("the setup panel's look", () => {
  const css = readFileSync(join(import.meta.dirname, "../src/routes/chat/chat.css"), "utf8");
  const block = css
    .slice(css.indexOf("/* the setup panel:"))
    .replace(/\/\*[\s\S]*?\*\//g, "");

  it("uses the theme's tokens only, so it is right in light and in dark", () => {
    expect(block).toContain(".setup-panel__body");
    expect(block).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
    expect(block).not.toMatch(/box-shadow/);
  });

  it("restates every selected state on hover, so hover never repaints it", () => {
    for (const sel of ['.setup-base__item[aria-checked="true"]', '.setup-folder__target[aria-expanded="true"]']) {
      const rule = block.slice(block.indexOf(`${sel} {`));
      const bg = /--_bg: ([^;]+);/.exec(rule)![1];
      expect(rule).toMatch(new RegExp(`--_bg-hover: ${bg!.replace(/[()]/g, "\\$&")};`));
      expect(block).toContain(`${sel}:hover {`);
    }
  });

  it("never reads as an error or as a question: no flame and no lime", () => {
    expect(block).not.toMatch(/danger|flame|lime|warning/);
  });

  it("never scrolls sideways, and its body has the thin scrollbar", () => {
    expect(block).toMatch(/\.setup-panel__body \{[^}]*overflow-x: hidden/);
    // On a phone the sheet would grow to the longest branch name; it keeps the screen's width.
    expect(block).toMatch(/\.setup-panel--sheet\.polvo-sheet__panel \{\s*min-width: 0;/);
    const tsx = readFileSync(join(import.meta.dirname, "../src/routes/chat/SetupPanel.tsx"), "utf8");
    expect(tsx).toContain('className="setup-panel__body polvo-scroll"');
    expect(tsx).toContain('className="setup-base polvo-scroll"');
    expect(tsx).not.toMatch(/<select|<input/);
  });
});
