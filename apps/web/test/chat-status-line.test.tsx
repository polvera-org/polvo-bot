import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { FinalReport, ProposalDto, SessionDto, SessionWorkDto } from "@polvo/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { spaceKey } from "../src/api/queryClient";
import { SPACE } from "../src/mock/fixtures/ids";
import type { Row } from "../src/routes/chat/history";
import { newRunView } from "../src/routes/chat/run";
import { StatusLine } from "../src/routes/chat/StatusLine";
import {
  statusLineOf,
  statusLineWords,
  type StatusLineInput,
} from "../src/routes/chat/workState";
import { setActiveSpaceId } from "../src/state/activeSpace";

/*
 * The chat's status line: the folder's working state in one quiet line under the message box. It
 * replaced the cards that asked about changes after a turn (chat-cards.test.tsx has the flow).
 */

const THREAD = "00000000-0000-4000-8000-0000000000a1";
const SESSION = "00000000-0000-4000-8000-0000000000a2";
const FOLDER = "00000000-0000-4000-8000-0000000000a3";
const LEAD = "00000000-0000-4000-8000-0000000000a4";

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

const texts = (a: StatusLineInput) => statusLineOf(a)?.map((p) => p.text);

describe("what the status line says", () => {
  it("is nothing for a chat without a folder", () => {
    expect(statusLineOf(input({ workspaceName: null, session: session({ workspaceId: null }) }))).toBeNull();
    expect(statusLineOf(input({ workspaceName: null, session: null }))).toBeNull();
  });

  it("clean: the branch and where it goes, and nothing else", () => {
    const parts = statusLineOf(input())!;
    expect(parts.map((p) => p.text)).toEqual(["agent/fix-title → dev"]);
    expect(parts.every((p) => p.tone === "plain")).toBe(true);
    expect(statusLineWords(parts)).toBe("Branch agent/fix-title, going into dev");
  });

  it("is the branch alone when the base is not known", () => {
    expect(texts(input({ baseBranch: null }))).toEqual(["agent/fix-title"]);
  });

  it("says there is no branch yet before the first message and for a folder without one", () => {
    expect(texts(input({ session: null }))).toEqual(["polvo-bot · no branch yet"]);
    expect(texts(input({ session: session({ branch: null }) }))).toEqual([
      "polvo-bot · no branch yet",
    ]);
  });

  it("counts the uncommitted files with their lines, and that part alone is stronger", () => {
    const parts = statusLineOf(
      input({ session: session({ changes: "uncommitted" }), report: report(3, 12, 4) }),
    )!;
    expect(parts.map((p) => p.text)).toEqual([
      "agent/fix-title → dev",
      "3 uncommitted files +12 −4",
    ]);
    expect(parts.map((p) => p.tone)).toEqual(["plain", "waiting"]);
    expect(statusLineWords(parts)).toBe(
      "Branch agent/fix-title, going into dev. 3 uncommitted files: 12 lines added, 4 removed",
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

  it("says kept changes were not sent anywhere yet", () => {
    expect(texts(input({ session: session({ changes: "committed" }) }))).toEqual([
      "agent/fix-title → dev",
      "Kept changes not sent anywhere yet",
    ]);
  });

  it("shows a proposal: its branch on GitHub, its base and its state", () => {
    const kept = session({ changes: "committed" });
    expect(texts(input({ session: kept, proposals: [proposal()] }))).toEqual([
      "polvo/fix-title → dev",
      "Pull request waits for your OK",
    ]);
    expect(
      texts(input({ session: kept, proposals: [proposal({ state: "publishing" })] })),
    ).toEqual(["polvo/fix-title → dev", "Pull request is being opened"]);
    expect(texts(input({ session: kept, proposals: [proposal({ state: "failed" })] }))).toEqual([
      "polvo/fix-title → dev",
      "Pull request could not be opened",
    ]);
    const open = proposal({ state: "open", prNumber: 12 });
    expect(texts(input({ session: session({ changes: "pr_open" }), proposals: [open] }))).toEqual([
      "polvo/fix-title → dev",
      "Pull request #12 open",
    ]);
    expect(
      texts(
        input({
          session: session({ changes: "pr_open" }),
          proposals: [{ ...open, draft: true, unpushed: true }],
        }),
      ),
    ).toEqual(["polvo/fix-title → dev", "New commits not sent yet", "Pull request #12 draft"]);
    expect(
      texts(input({ proposals: [proposal({ state: "merged", prNumber: 12 })] })),
    ).toEqual(["polvo/fix-title → dev", "Pull request #12 merged"]);
  });

  it("ignores another chat's proposal, another branch's, and one that was rejected or withdrawn", () => {
    const other = proposal({
      source: { threadId: LEAD, title: "Other", agentId: null, agentName: null },
    });
    const old = proposal({ branch: "agent/earlier", state: "merged", prNumber: 3 });
    const no = proposal({ state: "rejected" });
    expect(texts(input({ proposals: [other, old, no] }))).toEqual(["agent/fix-title → dev"]);
  });

  it("shows the work as GitHub has it: commits not pushed yet and the pull request", () => {
    expect(texts(input({ work: [work({ unpushed: 2 })] }))).toEqual([
      "polvo/fix-title → dev",
      "2 commits not pushed yet",
    ]);
    const pr = { number: 40, url: "", state: "open", draft: true, title: "", base: "main" };
    expect(
      texts(input({ work: [work({ unpushed: 1, pr: pr as SessionWorkDto["pr"] })] })),
    ).toEqual(["polvo/fix-title → main", "1 commit not pushed yet", "Pull request #40 draft"]);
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
          mergedInto: { title: "Chapter 4 sprint" },
        }),
      ),
    ).toEqual(["Merged into Chapter 4 sprint"]);
  });
});

describe("the status line on screen", () => {
  afterEach(() => setActiveSpaceId(null));

  const turn = (sessionId: string, r: ReturnType<typeof report> | null, id: string): Row =>
    ({
      kind: "turn",
      id: `turn:${id}`,
      at: "2026-01-01T00:00:00.000Z",
      run: { ...newRunView(id, r ? "succeeded" : "running"), report: r as FinalReport | null },
      live: !r,
      prompt: null,
      sessionId,
    }) as Row;

  function show(p: {
    session?: SessionDto | null;
    workspaceName?: string | null;
    rows?: Row[];
    mergedInto?: { title: string } | null;
    onOpen?: (() => void) | null;
  }) {
    setActiveSpaceId(SPACE.polvera);
    const qc = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });
    qc.setQueryData(spaceKey(SPACE.polvera, "workspaces"), [{ id: FOLDER, defaultBranch: "dev" }]);
    qc.setQueryData(spaceKey(SPACE.polvera, "proposals", "thread", THREAD), []);
    qc.setQueryData(spaceKey(SPACE.polvera, "work", "thread", THREAD), []);
    const onOpen = p.onOpen === undefined ? vi.fn() : p.onOpen;
    const view = render(
      <QueryClientProvider client={qc}>
        <StatusLine
          threadId={THREAD}
          session={p.session === undefined ? session() : p.session}
          workspaceName={p.workspaceName === undefined ? "polvo-bot" : p.workspaceName}
          rows={p.rows ?? []}
          mergedInto={p.mergedInto ?? null}
          onOpen={onOpen}
        />
      </QueryClientProvider>,
    );
    return { ...view, onOpen };
  }

  it("draws nothing for a chat without a folder", () => {
    show({ workspaceName: null, session: session({ workspaceId: null, branch: null }) });
    expect(screen.queryByTestId("status-line")).toBeNull();
  });

  it("clean: a calm button with the branch, which opens the changes", () => {
    const { onOpen } = show({});
    const line = screen.getByRole("button", {
      name: "Branch agent/fix-title, going into dev. Open the changes",
    });
    expect(line).toHaveTextContent(/^agent\/fix-title → dev$/);
    expect(line).not.toHaveClass("status-line--waiting");
    fireEvent.click(line);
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
    expect(line).toHaveTextContent(/^agent\/fix-title → dev3 uncommitted files \+12 −4$/);
    expect(line).toHaveClass("status-line--waiting");
    expect(line.querySelector('[data-part="uncommitted"]')).toHaveClass("is-waiting");
    expect(line.querySelector('[data-part="branch"]')).not.toHaveClass("is-waiting");
  });

  it("is words only, not a button, before the first message, on a merged child and where nothing can be changed", () => {
    const first = show({ session: null });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByTestId("status-line")).toHaveTextContent("polvo-bot · no branch yet");
    first.unmount();

    const merged = show({ mergedInto: { title: "Chapter 4 sprint" } });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByTestId("status-line")).toHaveTextContent("Merged into Chapter 4 sprint");
    merged.unmount();

    // An archived chat, or one whose agent was deleted: it still says the state, read-only.
    show({ session: session({ changes: "uncommitted" }), onOpen: null });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByTestId("status-line")).toHaveTextContent(
      "Branch agent/fix-title, going into dev. Uncommitted files",
    );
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
    expect(new Set(colours)).toEqual(
      new Set(["var(--polvo-text-muted)", "var(--polvo-text-subtle)", "var(--polvo-text)"]),
    );
  });

  it("never reads as an error or as a question: no flame and no lime", () => {
    expect(block).not.toMatch(/danger|flame|lime|warning/);
  });
});
