import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { FinalReport, ProposalDto, SessionDto, SessionWorkDto } from "@polvo/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@polvo/ui";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
import { folderSwitchWords, StatusLine, type LineFolder } from "../src/routes/chat/StatusLine";
import {
  gitSummary,
  statusLineOf,
  statusLineWords,
  type StatusLineInput,
} from "../src/routes/chat/workState";
import { setActiveSpaceId } from "../src/state/activeSpace";

/*
 * The chat's status line: the folder's working state in one quiet line under the message box,
 * and the only place it is said. It replaced the cards that asked about changes after a turn
 * (chat-cards.test.tsx has the flow), and then the folder button of the top bar and the three
 * strips above the message box (behind its base, work on GitHub, pull requests).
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

/** The line as read: the branch, where it goes, then each part, then the open pull request. */
const texts = (a: StatusLineInput) => {
  const line = statusLineOf(a);
  if (!line) return null;
  return [
    line.target ? `${line.head.text} → ${line.target}` : line.head.text,
    ...line.parts.map((p) => p.text),
    ...(line.pr ? [line.pr.text] : []),
  ];
};
const fresh = (behind: number | null, ahead: number | null | undefined, baseBranch = "dev") => ({
  baseBranch,
  behind,
  ahead,
});

describe("what the status line says", () => {
  it("is nothing for a chat without a folder", () => {
    expect(statusLineOf(input({ workspaceName: null, session: session({ workspaceId: null }) }))).toBeNull();
    expect(statusLineOf(input({ workspaceName: null, session: null }))).toBeNull();
  });

  it("clean and level: the branch and where it goes, and nothing else", () => {
    const line = statusLineOf(input({ freshness: fresh(0, 0) }))!;
    expect(line.head).toEqual({ text: "agent/fix-title", spoken: "Branch agent/fix-title", branch: true });
    expect(line.target).toBe("dev");
    expect(line.parts).toEqual([]);
    expect(line.pr).toBeNull();
    expect(statusLineWords(line)).toBe("Branch agent/fix-title, going into dev");
  });

  it("is the branch alone when the base is not known", () => {
    expect(texts(input({ baseBranch: null }))).toEqual(["agent/fix-title"]);
  });

  it("says there is no branch yet before the first message and for a folder without one", () => {
    expect(texts(input({ session: null }))).toEqual(["polvo-bot · no branch yet"]);
    expect(texts(input({ session: session({ branch: null }) }))).toEqual([
      "polvo-bot · no branch yet",
    ]);
    expect(statusLineOf(input({ session: null }))!.head.branch).toBe(false);
  });

  it("sums git up against the base: behind, ahead, both, or nothing when level", () => {
    expect(gitSummary(2, 2, "dev")).toBe("2 commits behind, 2 commits ahead of dev");
    expect(gitSummary(1, 1, "main")).toBe("1 commit behind, 1 commit ahead of main");
    expect(gitSummary(3, 0, "dev")).toBe("3 commits behind dev");
    expect(gitSummary(0, 1, "dev")).toBe("1 commit ahead of dev");
    expect(gitSummary(0, 0, "dev")).toBeNull();

    expect(texts(input({ freshness: fresh(2, 2) }))).toEqual([
      "agent/fix-title → dev",
      "2 commits behind, 2 commits ahead of dev",
    ]);
    // A count the server could not tell (or an older server that does not send it) is not guessed.
    expect(texts(input({ freshness: fresh(null, undefined) }))).toEqual(["agent/fix-title → dev"]);
    expect(texts(input({ freshness: fresh(4, null) }))).toEqual([
      "agent/fix-title → dev",
      "4 commits behind dev",
    ]);
    expect(statusLineOf(input({ freshness: fresh(2, 2) }))!.parts[0]).toMatchObject({
      key: "git",
      tone: "plain",
    });
  });

  it("counts the uncommitted files with their lines, and that part alone is stronger", () => {
    const line = statusLineOf(
      input({
        session: session({ changes: "uncommitted" }),
        report: report(3, 12, 4),
        freshness: fresh(1, 0),
      }),
    )!;
    expect(line.parts.map((p) => p.text)).toEqual(["1 commit behind dev", "3 uncommitted files +12 −4"]);
    expect(line.parts.map((p) => p.tone)).toEqual(["plain", "waiting"]);
    expect(statusLineWords(line)).toBe(
      "Branch agent/fix-title, going into dev. 1 commit behind dev. 3 uncommitted files: 12 lines added, 4 removed",
    );
    expect(
      texts(input({ session: session({ changes: "uncommitted" }), report: report(1, 0, 0) })),
    ).toEqual(["agent/fix-title → dev", "1 uncommitted file"]);
  });

  it("says files are uncommitted without a number when no finished turn is on screen", () => {
    expect(texts(input({ session: session({ changes: "uncommitted" }) }))).toEqual([
      "agent/fix-title → dev",
      "Uncommitted files",
    ]);
  });

  it("does not count a turn's files once they were kept or discarded", () => {
    for (const changes of ["none", "discarded"] as const)
      expect(texts(input({ session: session({ changes }), report: report(3, 12, 4) }))).toEqual([
        "agent/fix-title → dev",
      ]);
  });

  it("names another folder of the chat that has uncommitted files", () => {
    const folders = [
      { workspaceId: LEAD, name: "docs", branch: "agent/x", changes: "uncommitted", prUrl: null },
    ] as SessionDto["folders"];
    expect(texts(input({ session: session({ folders }) }))).toEqual([
      "agent/fix-title → dev",
      "Uncommitted files in docs",
    ]);
  });

  it("says nothing more about kept changes than that the branch is ahead", () => {
    const kept = session({ changes: "committed" });
    expect(texts(input({ session: kept, freshness: fresh(0, 2) }))).toEqual([
      "agent/fix-title → dev",
      "2 commits ahead of dev",
    ]);
    expect(JSON.stringify(statusLineOf(input({ session: kept })))).not.toMatch(/not sent anywhere/);
  });

  it("says where a pull request on its way stands, in words", () => {
    const kept = session({ changes: "committed" });
    expect(texts(input({ session: kept, proposals: [proposal()] }))).toEqual([
      "polvo/fix-title → dev",
      "Pull request waits for your OK",
    ]);
    // It waits on the owner, and it is answered in the Changes sheet: the stronger part.
    expect(statusLineOf(input({ session: kept, proposals: [proposal()] }))!.parts[0]!.tone).toBe(
      "waiting",
    );
    expect(
      texts(input({ session: kept, proposals: [proposal({ state: "publishing" })] })),
    ).toEqual(["polvo/fix-title → dev", "Pull request is being opened"]);
    expect(texts(input({ session: kept, proposals: [proposal({ state: "failed" })] }))).toEqual([
      "polvo/fix-title → dev",
      "Pull request could not be opened",
    ]);
    expect(texts(input({ session: kept, proposals: [proposal({ state: "blocked" })] }))).toEqual([
      "polvo/fix-title → dev",
      "Pull request waits on another one",
    ]);
  });

  it("links the open pull request, and says nothing of one that was merged or closed", () => {
    const url = "https://github.com/a/b/pull/12";
    const open = proposal({ state: "open", prNumber: 12, prUrl: url });
    const sent = session({ changes: "pr_open" });
    expect(statusLineOf(input({ session: sent, proposals: [open] }))!.pr).toEqual({
      text: "Pull request #12 open",
      href: url,
    });
    expect(
      texts(input({ session: sent, proposals: [{ ...open, draft: true, unpushed: true }] })),
    ).toEqual(["polvo/fix-title → dev", "New commits not sent yet", "Pull request #12 draft"]);
    // An address that is not a plain link is never one.
    expect(
      statusLineOf(input({ session: sent, proposals: [{ ...open, prUrl: "javascript:alert(1)" }] }))!
        .pr,
    ).toEqual({ text: "Pull request #12 open", href: undefined });
    for (const state of ["merged", "closed"] as const)
      expect(texts(input({ proposals: [proposal({ state, prNumber: 12, prUrl: url })] }))).toEqual([
        "polvo/fix-title → dev",
      ]);
  });

  it("ignores another chat's proposal, another branch's, and one that was rejected or withdrawn", () => {
    const other = proposal({
      leadThreadId: LEAD,
      source: { threadId: LEAD, title: "Other", agentId: null, agentName: null },
    });
    const old = proposal({ branch: "agent/earlier", state: "merged", prNumber: 3 });
    const no = proposal({ state: "rejected" });
    expect(texts(input({ proposals: [other, old, no] }))).toEqual(["agent/fix-title → dev"]);
  });

  it("says how many pull requests of the chat's helpers wait for the owner's OK", () => {
    const helper = (n: number, over: Partial<ProposalDto> = {}) =>
      proposal({
        id: `00000000-0000-4000-8000-0000000000c${n}`,
        branch: `agent/helper-${n}`,
        source: { threadId: LEAD, title: `Helper ${n}`, agentId: null, agentName: null },
        ...over,
      });
    const one = statusLineOf(input({ proposals: [helper(1)] }))!;
    expect(one.parts).toEqual([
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
    ).toEqual(["polvo/fix-title → dev", "2 pull requests wait for your OK"]);
    // A chat with no folder of its own still says so, and says nothing else.
    const bare = statusLineOf(
      input({ workspaceName: null, session: null, proposals: [helper(1), helper(2)] }),
    )!;
    expect(bare.head.text).toBe("");
    expect(bare.parts.map((p) => p.text)).toEqual(["2 pull requests wait for your OK"]);
    // A child's chat is answered with its lead's stack: none of it is this chat's to approve.
    expect(texts(input({ proposals: [helper(1, { leadThreadId: LEAD })] }))).toEqual([
      "agent/fix-title → dev",
    ]);
  });

  it("says commits are not pushed only once the branch is on GitHub", () => {
    expect(texts(input({ work: [work({ unpushed: 2 })] }))).toEqual([
      "polvo/fix-title → dev",
      "2 commits not pushed yet",
    ]);
    // Nothing on GitHub yet: "ahead" already counts the same commits.
    expect(
      texts(input({ work: [work({ remoteBranch: null, unpushed: 2 })], freshness: fresh(0, 2) })),
    ).toEqual(["agent/fix-title → dev", "2 commits ahead of dev"]);
    const pr = { number: 40, url: "https://github.com/a/b/pull/40", state: "open", draft: true, title: "", base: "main" };
    const line = statusLineOf(
      input({ work: [work({ unpushed: 1, pr: pr as SessionWorkDto["pr"] })] }),
    )!;
    expect(line.target).toBe("main");
    expect(line.parts.map((p) => p.text)).toEqual(["1 commit not pushed yet"]);
    expect(line.pr).toEqual({ text: "Pull request #40 draft", href: pr.url });
    // Merged on GitHub: not said.
    expect(
      statusLineOf(
        input({ work: [work({ pr: { ...pr, state: "merged" } })] }),
      )!.pr,
    ).toBeNull();
    // A helper's row is not this chat's.
    expect(texts(input({ work: [work({ sessionId: LEAD, unpushed: 5 })] }))).toEqual([
      "agent/fix-title → dev",
    ]);
  });

  it("reads the pull request's number from its address when that is all there is", () => {
    const s = session({ changes: "pr_open", prUrl: "https://github.com/a/b/pull/77" });
    expect(texts(input({ session: s }))).toEqual(["agent/fix-title → dev", "Pull request #77 open"]);
    expect(texts(input({ session: session({ changes: "pr_open" }) }))).toEqual([
      "agent/fix-title → dev",
      "Pull request open",
    ]);
  });

  it("a merged child says where its work went, and nothing about a branch that is gone", () => {
    expect(
      texts(
        input({
          session: session({ changes: "uncommitted" }),
          report: report(2, 1, 1),
          freshness: fresh(2, 2),
          mergedInto: { title: "Chapter 4 sprint" },
        }),
      ),
    ).toEqual(["Merged into Chapter 4 sprint"]);
  });
});

describe("the status line on screen", () => {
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

  const FOLDERS: LineFolder[] = [
    { id: FOLDER, name: "polvo-bot" },
    { id: DOCS, name: "docs" },
  ];

  function show(p: {
    session?: SessionDto | null;
    workspaceName?: string | null;
    rows?: Row[];
    mergedInto?: { title: string } | null;
    onOpen?: (() => void) | null;
    folders?: LineFolder[];
    started?: boolean;
    freshness?: { behind: number | null; ahead: number | null };
    proposals?: ProposalDto[];
  }) {
    setActiveSpaceId(SPACE.polvera);
    const qc = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });
    qc.setQueryData(spaceKey(SPACE.polvera, "workspaces"), [
      { id: FOLDER, name: "polvo-bot", defaultBranch: "dev" },
      { id: DOCS, name: "docs", defaultBranch: "main" },
    ]);
    qc.setQueryData(spaceKey(SPACE.polvera, "proposals", "thread", THREAD), p.proposals ?? []);
    qc.setQueryData(spaceKey(SPACE.polvera, "work", "thread", THREAD), []);
    qc.setQueryData(spaceKey(SPACE.polvera, "sessions", SESSION, "freshness"), {
      items: [
        {
          workspaceId: FOLDER,
          name: "polvo-bot",
          baseBranch: "dev",
          ...(p.freshness ?? { behind: 0, ahead: 0 }),
        },
      ],
    });
    const onOpen = p.onOpen === undefined ? vi.fn() : p.onOpen;
    const view = render(
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <StatusLine
            threadId={THREAD}
            session={p.session === undefined ? session() : p.session}
            workspaceName={p.workspaceName === undefined ? "polvo-bot" : p.workspaceName}
            rows={p.rows ?? []}
            mergedInto={p.mergedInto ?? null}
            onOpen={onOpen}
            folders={p.folders ?? []}
            started={p.started ?? true}
          />
        </ToastProvider>
      </QueryClientProvider>,
    );
    return { ...view, onOpen, qc };
  }

  it("draws nothing for a chat without a folder", () => {
    show({ workspaceName: null, session: session({ workspaceId: null, branch: null }) });
    expect(screen.queryByTestId("status-line")).toBeNull();
  });

  it("clean: the branch as words, and a calm button that opens the changes", () => {
    const { onOpen } = show({});
    const line = screen.getByTestId("status-line");
    expect(line).toHaveTextContent(/^agent\/fix-title→ dev$/);
    expect(line).not.toHaveClass("status-line--waiting");
    // One folder: nowhere else to go, so the branch is not a button.
    expect(screen.getByTestId("status-branch").tagName).toBe("SPAN");
    const open = screen.getByRole("button", {
      name: "Branch agent/fix-title, going into dev. Open the changes",
    });
    expect(open).toHaveTextContent(/^→ dev$/);
    fireEvent.click(open);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("says how far the branch is from its base, and opens the changes from there", () => {
    const { onOpen } = show({ freshness: { behind: 2, ahead: 2 } });
    const open = screen.getByTestId("status-open");
    expect(open).toHaveTextContent(/^→ dev2 commits behind, 2 commits ahead of dev$/);
    expect(open).toHaveAccessibleName(
      "Branch agent/fix-title, going into dev. 2 commits behind, 2 commits ahead of dev. Open the changes",
    );
    fireEvent.click(open);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("counts from the newest finished turn of this conversation, and a running turn changes nothing", () => {
    const other = "00000000-0000-4000-8000-0000000000c1";
    show({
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
    expect(line).toHaveTextContent(/^agent\/fix-title→ dev3 uncommitted files \+12 −4$/);
    expect(line).toHaveClass("status-line--waiting");
    // The two counts are elements of their own (each in its diff colour); the words are not.
    const part = line.querySelector('[data-part="uncommitted"]')!;
    expect(part.querySelector(".status-line__add")).toHaveTextContent(/^\+12$/);
    expect(part.querySelector(".status-line__del")).toHaveTextContent(/^−4$/);
    expect(part.querySelectorAll("span")).toHaveLength(2);
    expect(line.querySelector('[data-part="uncommitted"]')).toHaveClass("is-waiting");
    expect(line.querySelector('[data-part="target"]')).not.toHaveClass("is-waiting");
  });

  it("shows the open pull request as a link to GitHub, outside the button", () => {
    const url = "https://github.com/a/b/pull/53";
    show({
      session: session({ changes: "pr_open" }),
      proposals: [proposal({ state: "open", prNumber: 53, prUrl: url })],
    });
    const link = screen.getByRole("link", { name: /Pull request #53 open/ });
    expect(link).toHaveAttribute("href", url);
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.getByTestId("status-open")).not.toContainElement(link);
  });

  it("is words only before the first message with one folder, on a merged child and where nothing can be changed", () => {
    const first = show({ session: null });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByTestId("status-line")).toHaveTextContent("polvo-bot · no branch yet");
    first.unmount();

    const merged = show({ mergedInto: { title: "Chapter 4 sprint" }, folders: FOLDERS });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByTestId("status-line")).toHaveTextContent("Merged into Chapter 4 sprint");
    merged.unmount();

    // An archived chat, or one whose agent was deleted: it still says the state, read-only.
    show({ session: session({ changes: "uncommitted" }), onOpen: null, folders: FOLDERS });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByTestId("status-line")).toHaveTextContent(
      /^agent\/fix-title→ devUncommitted files$/,
    );
  });

  describe("the branch as the way to another folder", () => {
    /** Every request the line sends, answered by `answer` (default: 200 with the thread). */
    function stubApi(answer?: (body: unknown) => { status: number; body: unknown } | undefined) {
      const sent: { method: string; path: string; body: unknown }[] = [];
      vi.stubEnv("VITE_MOCK", "0");
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string | URL | Request, init?: RequestInit) => {
          const body =
            typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
          const path = new URL(String(url instanceof Request ? url.url : url), "http://x").pathname;
          sent.push({ method: init?.method ?? "GET", path, body });
          const res = answer?.(body) ?? { status: 200, body: {} };
          return Promise.resolve(new Response(JSON.stringify(res.body), { status: res.status }));
        }),
      );
      return sent;
    }
    const changes = <T extends { method: string }>(sent: T[]) =>
      sent.filter((c) => c.method !== "GET");

    it("lists the agent's folders with the current one marked; picking it changes nothing", () => {
      const sent = stubApi();
      show({ folders: FOLDERS });
      const branch = screen.getByRole("button", {
        name: "Branch agent/fix-title. Work in another folder",
      });
      expect(branch).toHaveTextContent(/^agent\/fix-title$/);
      fireEvent.click(branch);
      const menu = screen.getByRole("menu", { name: "Folders this agent can work in" });
      const items = within(menu).getAllByRole("menuitem");
      expect(items.map((i) => i.textContent)).toEqual(["polvo-bot, in use", "docs"]);
      expect(items[0]).toHaveAttribute("aria-current", "true");
      expect(items[1]).not.toHaveAttribute("aria-current");
      fireEvent.click(items[0]!);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(changes(sent)).toEqual([]);
    });

    it("asks before switching, says it starts a new conversation, and Cancel changes nothing", () => {
      const sent = stubApi();
      show({ folders: FOLDERS });
      fireEvent.click(screen.getByTestId("status-branch"));
      fireEvent.click(screen.getByRole("menuitem", { name: "docs" }));
      const words = folderSwitchWords("docs", true);
      const dialog = screen.getByRole("dialog", { name: "Start a new conversation in docs?" });
      expect(words.title).toBe("Start a new conversation in docs?");
      expect(dialog).toHaveTextContent(words.description);
      expect(words.description).toMatch(/This conversation ends here/);
      expect(words.description).toMatch(/starts a new one in docs/);
      expect(words.description).toMatch(/you are asked what to do with them first/);
      expect(changes(sent)).toEqual([]);
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(changes(sent)).toEqual([]);
    });

    it("switches on confirm with the same call the folder sheet makes", async () => {
      const sent = stubApi();
      show({ folders: FOLDERS });
      fireEvent.click(screen.getByTestId("status-branch"));
      fireEvent.click(screen.getByRole("menuitem", { name: "docs" }));
      fireEvent.click(screen.getByRole("button", { name: "Start new conversation" }));
      await waitFor(() => expect(changes(sent)).toHaveLength(1));
      expect(changes(sent)[0]).toMatchObject({
        method: "PATCH",
        path: `/api/threads/${THREAD}`,
        body: { workspaceId: DOCS },
      });
      expect(await screen.findByText("Now working in docs")).toBeInTheDocument();
    });

    it("asks about changes nobody settled when the server says so, and repeats with the answer", async () => {
      const unsaved = {
        reason: "unsaved_work",
        files: 2,
        additions: 5,
        deletions: 1,
        appCommits: 0,
        options: ["commit", "discard"],
      };
      const sent = stubApi((body) =>
        (body as { decision?: string } | undefined)?.decision
          ? undefined
          : body
            ? {
                status: 409,
                body: { error: { code: "conflict", message: "Unsaved work", details: unsaved } },
              }
            : undefined,
      );
      show({ folders: FOLDERS, session: session({ changes: "uncommitted" }) });
      fireEvent.click(screen.getByTestId("status-branch"));
      fireEvent.click(screen.getByRole("menuitem", { name: "docs" }));
      fireEvent.click(screen.getByRole("button", { name: "Start new conversation" }));
      const ask = await screen.findByRole("dialog", { name: "First, the changes" });
      expect(ask).toHaveTextContent("2 files changed (+5 −1).");
      fireEvent.click(within(ask).getByRole("button", { name: "Keep changes and switch" }));
      await waitFor(() => expect(changes(sent)).toHaveLength(2));
      expect(changes(sent)[1]!.body).toEqual({ workspaceId: DOCS, decision: "commit" });
    });

    it("offers the folders before the first message too, and says nothing is left behind", () => {
      stubApi();
      show({ session: null, folders: FOLDERS, started: false });
      const branch = screen.getByRole("button", {
        name: "polvo-bot · no branch yet. Work in another folder",
      });
      fireEvent.click(branch);
      fireEvent.click(screen.getByRole("menuitem", { name: "docs" }));
      expect(screen.getByRole("dialog")).toHaveTextContent(
        "Nothing has been said in this conversation yet, so nothing is left behind. It starts in docs.",
      );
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
    // The open menu's button is a fill, and hover an overlay on top: hovered, it still reads open.
    expect(block).toMatch(/\.status-line__branch\[aria-expanded="true"\] \{[^}]*--_bg: var\(--polvo-surface-2\)/);
    expect(block).toMatch(/\.status-line > \.polvo-button:hover \{[^}]*background-image: linear-gradient\(var\(--polvo-hover-overlay\)/);
    expect(block).not.toMatch(/--_bg-hover/);
  });

  it("never scrolls sideways: the line wraps, and a long branch name is cut with an ellipsis", () => {
    expect(block).toMatch(/\.status-line \{[^}]*flex-wrap: wrap/);
    expect(block).toMatch(/\.status-line \{[^}]*max-width: 100%/);
    expect(block).toMatch(/\.status-line > \.polvo-button \{[^}]*min-width: 0/);
    expect(block).toMatch(/\.status-line__name \{[^}]*text-overflow: ellipsis/);
    expect(block).toMatch(/\.status-line__part \{[^}]*overflow-wrap: anywhere/);
    expect(block).not.toMatch(/overflow-x/);
  });

  it("never reads as an error or as a question: no flame and no lime", () => {
    expect(block).not.toMatch(/danger|flame|lime|warning/);
  });
});
