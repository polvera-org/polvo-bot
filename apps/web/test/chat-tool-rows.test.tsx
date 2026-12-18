// A turn's tool calls as rows: in order with the agent's words, one renderer per kind, a long
// finished run folded into one line (`turnBlocks`, `foldRun`, `ToolCallRows`, `TurnFoot`).
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { RunEvent } from "@polvo/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { UNKNOWN_AGENT } from "../src/lib/agents";
import { TurnFoot } from "../src/routes/chat/Activity";
import { ChatEnvContext, type ChatEnv } from "../src/routes/chat/env";
import {
  applyRunEvent,
  isThinking,
  newRunView,
  THINKING_PHRASES,
  thinkingPhrase,
  type RunView,
  type WorkStep,
} from "../src/routes/chat/run";
import { OpenBesideContext } from "../src/layout/panes/paneContext";
import { ToolCallRows, useOpenRows } from "../src/routes/chat/ToolCalls";
import {
  changePathOf,
  diffFiles,
  diffTotals,
  foldMeta,
  foldRun,
  foldWords,
  liveTime,
  stepTime,
  turnBlocks,
  type RowEntry,
  type StepEntry,
} from "../src/routes/chat/toolRows";

const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const t = (s: number) => new Date(T0 + s * 1000).toISOString();
let n = 0;
const ev = (seq: number, body: Record<string, unknown>, at = t(seq)) =>
  ({ runId: "r", seq, at, ...body }) as RunEvent;
const reduce = (events: RunEvent[]) => events.reduce(applyRunEvent, newRunView("r"));

const start = (seq: number, id: string, name: string, input: unknown, kind?: string) =>
  ev(seq, {
    type: "tool.started",
    toolCallId: id,
    name,
    origin: "harness",
    summary: name,
    input,
    ...(kind ? { kind } : {}),
  });
const finish = (seq: number, id: string, more: Record<string, unknown> = {}) =>
  ev(seq, { type: "tool.finished", toolCallId: id, name: "x", ok: true, ...more });
const say = (seq: number, id: string, text: string) => ev(seq, { type: "text.delta", messageId: id, text });

const read = (seq: number, id: string, path: string) => [
  start(seq, id, "Read", { file_path: path }, "read"),
  finish(seq + 1, id),
];

/** A made-up step, for the pure rules. */
function step(id: string, more: Partial<WorkStep> = {}): WorkStep {
  return {
    id,
    seq: ++n,
    name: "Read",
    origin: "harness",
    kind: "read",
    title: "",
    summary: `Reading ${id}`,
    progress: null,
    input: { file_path: `src/${id}.ts` },
    diff: null,
    output: null,
    ok: true,
    result: null,
    error: null,
    startedAt: t(0),
    durationMs: 100,
    ...more,
  };
}
const done = (id: string, more: Partial<WorkStep> = {}): StepEntry => ({
  kind: "step",
  step: step(id, more),
  state: "done",
});
const as = (state: StepEntry["state"], id: string): StepEntry => ({ ...done(id), state });

/** What a list of rows looks like: a step's id, or the ids a fold holds in brackets. */
const shape = (rows: RowEntry[]) =>
  rows.map((r) => (r.kind === "step" ? r.step.id : `[${r.steps.map((s) => s.step.id).join(",")}]`));

const env: ChatEnv = {
  threadId: "00000000-0000-4000-8000-0000000000f2",
  agent: UNKNOWN_AGENT,
  asker: null,
  lookOf: () => UNKNOWN_AGENT,
  session: null,
  workspaceName: "polvo-bot",
  readOnly: false,
  say: null,
};

function Rows({ view, chatEnv = env }: { view: RunView; chatEnv?: ChatEnv }) {
  const open = useOpenRows();
  return (
    <ChatEnvContext.Provider value={chatEnv}>
      {turnBlocks(view).map((b) =>
        b.kind === "rows" ? (
          <ToolCallRows key={b.id} rows={b.rows} open={open} />
        ) : (
          <p key={b.part.id} data-testid="said">
            {b.part.kind === "text" ? b.part.text : b.part.kind}
          </p>
        ),
      )}
    </ChatEnvContext.Provider>
  );
}

const css = (path: string) =>
  readFileSync(join(import.meta.dirname, path), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

describe("a turn in order", () => {
  it("lays words and calls out as they happened, calls in a row in one list", () => {
    const view = reduce([
      ev(1, { type: "run.status", status: "running" }),
      say(2, "m1", "Looking first."),
      ...read(3, "a", "src/a.ts"),
      ...read(5, "b", "src/b.ts"),
      say(7, "m2", "Now the fix."),
      ...read(8, "c", "src/c.ts"),
      ev(10, { type: "run.status", status: "succeeded" }),
    ]);
    const blocks = turnBlocks(view);
    expect(
      blocks.map((b) => (b.kind === "rows" ? shape(b.rows).join(" ") : b.part.id)),
    ).toEqual(["m1", "a b", "m2", "c"]);
    // Words split by a call are two groups of their own.
    expect(blocks[0]).toMatchObject({ first: true, last: true });

    render(<Rows view={view} />);
    const order = [...document.querySelectorAll('[data-testid="said"], [data-testid="tool-row"]')];
    expect(order.map((el) => el.textContent?.replace(/\s+/g, " ").slice(0, 14))).toEqual([
      "Looking first.",
      "Reading a.ts. ",
      "Reading b.ts. ",
      "Now the fix.",
      "Reading c.ts. ",
    ]);
  });

  it("says each state: running with its time, done, failed with why, and the call waiting for you", () => {
    const view = reduce([
      ev(1, { type: "run.status", status: "running" }, t(0)),
      start(2, "a", "Read", { file_path: "src/a.ts" }, "read"),
      finish(3, "a", { durationMs: 400 }),
      start(4, "b", "Bash", { command: "pnpm lint" }, "terminal"),
      finish(5, "b", { ok: false, error: "Exited with code 1\nmore" }),
      start(6, "c", "Bash", { command: "pnpm run deploy" }, "terminal"),
      ev(7, {
        type: "approval.requested",
        approvalId: "ap",
        toolCallId: "c",
        action: "Run a command",
        summary: "It wants to deploy.",
        expiresAt: t(600),
      }),
    ]);
    expect(turnBlocks(view).flatMap((b) => (b.kind === "rows" ? b.rows : []))).toMatchObject([
      { state: "done" },
      { state: "failed" },
      { state: "needs" },
    ]);
    render(<Rows view={view} />);
    const [a, b, c] = screen.getAllByTestId("tool-row");
    expect(a).toHaveTextContent("0.4s");
    expect(within(b!).getByRole("button")).toHaveAccessibleName(/Running a command.*Didn't work/);
    expect(b!.querySelector(".polvo-tool-row__why")).toHaveTextContent(/^Exited with code 1$/);
    expect(c).toHaveAttribute("data-state", "needs");
    expect(c).toHaveTextContent("Needs your OK");

    // Without an approval naming it, the newest open call when it asked is the one waiting.
    const unnamed = reduce([
      ev(1, { type: "run.status", status: "running" }),
      start(2, "x", "Bash", { command: "ls" }, "terminal"),
      ev(3, { type: "approval.requested", approvalId: "ap", action: "Run", summary: "s", expiresAt: t(600) }),
    ]);
    // The approval card follows the call it is about.
    expect(turnBlocks(unnamed)).toMatchObject([
      { kind: "rows", rows: [{ state: "needs" }] },
      { kind: "part", part: { kind: "approval" } },
    ]);
    // Answered, it is running again.
    const answered = applyRunEvent(unnamed, ev(4, { type: "approval.resolved", approvalId: "ap", status: "approved" }));
    expect(turnBlocks(answered)[0]).toMatchObject({ kind: "rows", rows: [{ state: "running" }] });
  });

  it("ticks a running call's time, and the turn has no activity line while it works", () => {
    const view = reduce([
      ev(1, { type: "run.status", status: "running" }, new Date(Date.now() - 50_000).toISOString()),
      start(2, "a", "Bash", { command: "pnpm test" }, "terminal"),
    ]);
    const running: RunView = {
      ...view,
      steps: view.steps.map((s) => ({ ...s, startedAt: new Date(Date.now() - 42_000).toISOString() })),
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Rows view={running} />
        <ChatEnvContext.Provider value={env}>
          <TurnFoot run={running} />
        </ChatEnvContext.Provider>
      </QueryClientProvider>,
    );
    const row = screen.getByTestId("tool-row");
    expect(row).toHaveAttribute("data-state", "running");
    expect(row.querySelector(".polvo-typing")).not.toBeNull();
    expect(row).toHaveTextContent(/0:4\d/);
    expect(screen.queryByTestId("activity")).toBeNull();
    expect(screen.queryByTestId("work-line")).toBeNull();
    expect(screen.queryByTestId("queue-line")).toBeNull();
    // A screen reader still hears what it does, once per change, not with every tick of the time.
    const status = screen.getByRole("status");
    expect(status).toHaveClass("chat-sr");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status.textContent).toBe(running.steps[0]!.summary);
    expect(status.textContent).not.toMatch(/\d:\d\d/);
  });

  it("says its place while it waits for a slot, with no row to say it yet", () => {
    const queued = reduce([ev(1, { type: "run.status", status: "queued" }), ev(2, { type: "run.queue", ahead: 2 })]);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatEnvContext.Provider value={env}>
          <TurnFoot run={queued} />
        </ChatEnvContext.Provider>
      </QueryClientProvider>,
    );
    // Said once: one status region, the visible line beside it is not read twice.
    expect(screen.getByRole("status")).toHaveTextContent("Queued, 2 ahead");
    expect(screen.getByTestId("queue-line")).toHaveTextContent("Queued, 2 ahead");
    expect(screen.getByTestId("queue-line")).toHaveAttribute("aria-hidden", "true");
  });

  it("the queue line sits on the foot's line, in sky: work in motion", () => {
    const rule = /\.turn-foot__queue\s*\{([^}]*)\}/.exec(css("../src/routes/chat/chat.css"))?.[1] ?? "";
    expect(rule).toMatch(/margin:\s*0;/);
    expect(rule).toMatch(/display:\s*inline-flex;/);
    expect(rule).toMatch(/align-items:\s*center;/);
    expect(rule).toMatch(/gap:\s*var\(--polvo-space-2\);/);
    expect(rule).toMatch(/color:\s*var\(--polvo-sky-text\);/);
  });

  it("opens and closes a row from the keyboard", async () => {
    const u = userEvent.setup();
    const view = reduce([ev(1, { type: "run.status", status: "running" }), ...read(2, "a", "site/src/lib/date.ts")]);
    render(<Rows view={view} />);
    const head = within(screen.getByTestId("tool-row")).getByRole("button");
    await u.tab();
    expect(head).toHaveFocus();
    await u.keyboard("{Enter}");
    expect(head).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("tool-row")).toHaveTextContent("site/src/lib/date.ts");
    await u.keyboard(" ");
    expect(head).toHaveAttribute("aria-expanded", "false");
  });
});

describe("the folding rule", () => {
  it("leaves three or fewer as rows, and folds four or more once the list is over", () => {
    expect(shape(foldRun([done("a"), done("b"), done("c")], false))).toEqual(["a", "b", "c"]);
    expect(shape(foldRun([done("a"), done("b"), done("c"), done("d")], false))).toEqual(["[a,b,c,d]"]);
  });

  it("while live keeps the newest three as rows and folds older finished ones above them", () => {
    const ten = "abcdefghi".split("").map((id) => done(id));
    const live = [...ten.slice(0, 8), as("running", "i")];
    expect(shape(foldRun(live, true))).toEqual(["[a,b,c,d,e,f]", "g", "h", "i"]);
    // One older call alone stays a row; it folds with the next.
    expect(shape(foldRun([done("a"), done("b"), done("c"), as("running", "d")], true))).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
    expect(shape(foldRun([done("a"), done("b"), done("c"), done("d"), as("running", "e")], true))).toEqual([
      "[a,b]",
      "c",
      "d",
      "e",
    ]);
  });

  it("never folds a failure, a question or a running call, and never changes the order", () => {
    const run = [done("a"), done("b"), done("c"), done("d"), as("failed", "x"), done("e"), done("f")];
    expect(shape(foldRun(run, false))).toEqual(["[a,b,c,d]", "x", "e", "f"]);
    const asked = [done("a"), done("b"), as("needs", "q"), done("c"), done("d"), done("e"), done("f")];
    expect(shape(foldRun(asked, false))).toEqual(["a", "b", "q", "[c,d,e,f]"]);
    // Live: an older failure stays, and the short list before it does not fold.
    const live = [done("a"), done("b"), as("failed", "x"), done("c"), done("d"), as("running", "e")];
    expect(shape(foldRun(live, true))).toEqual(["a", "b", "x", "c", "d", "e"]);
  });

  it("is applied per list: words between calls end a list", () => {
    const events: RunEvent[] = [ev(1, { type: "run.status", status: "running" })];
    let seq = 2;
    for (const id of ["a", "b", "c", "d"]) {
      events.push(...read(seq, id, `src/${id}.ts`));
      seq += 2;
    }
    events.push(say(seq++, "m", "Found it."));
    for (const id of ["e", "f"]) {
      events.push(...read(seq, id, `src/${id}.ts`));
      seq += 2;
    }
    // Live: the first list is over (words came after it); the second is still growing.
    const live = reduce(events);
    expect(turnBlocks(live).map((b) => (b.kind === "rows" ? shape(b.rows) : "words"))).toEqual([
      ["[a,b,c,d]"],
      "words",
      ["e", "f"],
    ]);
  });

  it("draws a folded list as one line that opens to the same rows", () => {
    const events: RunEvent[] = [ev(1, { type: "run.status", status: "running" }, t(0))];
    for (const [i, id] of ["a", "b", "c", "d", "e"].entries()) events.push(...read(2 + i * 2, id, `src/${id}.ts`));
    events.push(start(12, "g", "Grep", { pattern: "formatDay" }, "search"), finish(13, "g"));
    events.push(start(14, "h", "Bash", { command: "pnpm test" }, "terminal"), finish(15, "h"));
    events.push(ev(16, { type: "run.status", status: "succeeded" }));
    render(<Rows view={reduce(events)} />);
    const fold = screen.getByTestId("tool-fold");
    const head = within(fold).getAllByRole("button")[0]!;
    expect(head).toHaveTextContent("Read 5 files, searched the files, ran a command");
    expect(head).toHaveTextContent("7 steps");
    expect(head).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryAllByTestId("tool-row")).toHaveLength(0);
    fireEvent.click(head);
    expect(within(fold).getAllByTestId("tool-row")).toHaveLength(7);
  });
});

describe("a folded list in words", () => {
  it("names each kind in order of first use, files by distinct path", () => {
    const steps = [
      step("a"),
      step("b", { kind: "search", name: "Grep" }),
      step("c"),
      step("d", { kind: "terminal", name: "Bash" }),
      step("e", { kind: "search", name: "Grep" }),
      step("f", { kind: "edit", input: { file_path: "src/date.ts" } }),
      step("g", { kind: "edit", input: { file_path: "src/date.ts" } }),
      step("h", { kind: "terminal", name: "Bash" }),
    ];
    expect(foldWords(steps)).toBe("Read 2 files, searched twice, ran 2 commands, edited date.ts");
    expect(foldWords([step("x", { kind: "web" }), step("y", { kind: "web" }), step("z", { kind: "web" })])).toBe(
      "Used the web 3 times",
    );
    expect(foldWords([step("a", { input: {} }), step("b", { input: {} })])).toBe("Read 2 files");
  });

  it("counts the steps and the time from the first start to the last end", () => {
    const steps = [step("a", { startedAt: t(0), durationMs: 1000 }), step("b", { startedAt: t(15), durationMs: 6000 })];
    expect(foldMeta(steps)).toEqual({ count: "2 steps", time: "21s" });
  });
});

describe("times", () => {
  it("says a call's time short", () => {
    expect(stepTime(40)).toBe("<0.1s");
    expect(stepTime(400)).toBe("0.4s");
    expect(stepTime(6000)).toBe("6s");
    expect(stepTime(1100)).toBe("1.1s");
    expect(stepTime(18_400)).toBe("18s");
    expect(stepTime(15 * 60_000)).toBe("15 min");
    expect(liveTime(9_000)).toBe("0:09");
    expect(liveTime(102_000)).toBe("1:42");
  });
});

describe("a terminal call's details", () => {
  const COMMAND = "pnpm test && pnpm typecheck";
  const terminal = (more: Record<string, unknown>) =>
    reduce([
      ev(1, { type: "run.status", status: "running" }, t(0)),
      start(2, "a", "Bash", { command: COMMAND }, "terminal"),
      finish(3, "a", { durationMs: 18_000, ...more }),
      ev(4, { type: "run.status", status: "succeeded" }),
    ]);
  const open = () => {
    const row = screen.getByTestId("tool-row");
    fireEvent.click(within(row).getAllByRole("button")[0]!);
    return row;
  };

  it("lays the command out, opens the output at its end, and ends without an exit code when none was said", () => {
    render(<Rows view={terminal({ output: { text: "ok\n24 passed", truncated: true } })} />);
    const row = open();
    expect(within(row).getByLabelText("Command").textContent).toBe("pnpm test &&\npnpm typecheck");
    expect(within(row).getByRole("button", { name: "Copy command" })).toBeInTheDocument();
    const out = within(row).getByLabelText("Output · last 4 KB");
    expect(out).toHaveTextContent("… earlier output not shown");
    expect(out).toHaveTextContent("24 passed");
    expect(within(row).getByTestId("tool-facts").textContent).toBe("Done·18s·in polvo-bot·Bash");
  });

  it("says Exit N only when the field is there, flame when it is not 0", () => {
    const { unmount } = render(<Rows view={terminal({ output: { text: "x", truncated: false, exitCode: 0 } })} />);
    expect(within(open()).getByTestId("tool-facts").textContent).toBe("Exit 0·18s·in polvo-bot·Bash");
    unmount();
    render(<Rows view={terminal({ ok: false, error: "it broke", output: { text: "x", truncated: false, exitCode: 2 } })} />);
    const facts = within(open()).getByTestId("tool-facts");
    expect(facts.textContent).toBe("Exit 2·18s·in polvo-bot·Bash");
    expect(within(facts).getByText("Exit 2")).toHaveClass("tool-facts__bad");
    // A real reason is still printed in full.
    expect(screen.getByLabelText("What went wrong")).toHaveTextContent("it broke");
  });

  it("does not repeat an exit code the facts line already says", () => {
    const view = terminal({
      ok: false,
      error: "Exited with code 1",
      output: { text: "1 problem", truncated: false, exitCode: 1 },
    });
    render(<Rows view={view} />);
    const row = open();
    expect(within(row).queryByLabelText("What went wrong")).toBeNull();
    expect(within(row).getByTestId("tool-facts").textContent).toBe("Exit 1·18s·in polvo-bot·Bash");
  });

  it("without an exit code, a failure says Didn't work", () => {
    render(<Rows view={terminal({ ok: false, error: "it broke" })} />);
    const row = open();
    const facts = within(row).getByTestId("tool-facts");
    expect(facts.textContent).toBe("Didn't work·18s·in polvo-bot·Bash");
    expect(within(facts).getByText("Didn't work")).toHaveClass("tool-facts__bad");
    expect(within(row).getByLabelText("What went wrong")).toHaveTextContent("it broke");
  });
});

describe("a call allowed without asking", () => {
  const COMMAND = "pnpm test && pnpm typecheck";
  const allowed = (seq: number, id: string | null, message: string) =>
    ev(seq, { type: "notice", code: "auto_approved", message, ...(id ? { toolCallId: id } : {}) });
  const openRow = () => {
    const row = screen.getByTestId("tool-row");
    fireEvent.click(within(row).getAllByRole("button")[0]!);
    return row;
  };

  it("an open terminal row shows the command once, and says it was allowed in its facts", () => {
    const view = reduce([
      ev(1, { type: "run.status", status: "running" }, t(0)),
      start(2, "a", "Bash", { command: COMMAND }, "terminal"),
      allowed(3, "a", `Run a command: Scout wants to run: ${COMMAND}`),
    ]);
    render(<Rows view={view} />);
    const row = openRow();
    expect(row).not.toHaveTextContent("wants to run");
    expect(within(row).queryByText("Allowed without asking", { selector: ".polvo-label" })).toBeNull();
    expect(within(row).getByLabelText("Command")).toBeInTheDocument();
    expect(within(row).getByTestId("tool-facts")).toHaveTextContent("Allowed without asking");
  });

  it("an edit with its diff says it in its facts too", () => {
    const view = reduce([
      ev(1, { type: "run.status", status: "running" }, t(0)),
      {
        ...start(2, "e", "Edit", { file_path: "src/a.ts" }, "edit"),
        diff: [{ path: "src/a.ts", startLine: 1, oldText: "a", newText: "b" }],
      } as RunEvent,
      allowed(3, "e", "Change a file: Scout wants to edit: src/a.ts"),
      finish(4, "e"),
    ]);
    render(<Rows view={view} />);
    const row = openRow();
    expect(row).not.toHaveTextContent("wants to edit");
    expect(within(row).getByTestId("tool-facts")).toHaveTextContent("Allowed without asking");
  });

  it("a row of its own keeps the request's whole text", () => {
    const view = reduce([
      ev(1, { type: "run.status", status: "running" }, t(0)),
      allowed(2, null, "Run a command: Scout wants to run: ls -la"),
      ev(3, { type: "run.status", status: "succeeded" }),
    ]);
    render(<Rows view={view} />);
    const row = openRow();
    expect(within(row).getByText("Allowed without asking", { selector: ".polvo-label" })).toBeInTheDocument();
    expect(row).toHaveTextContent("Run a command: Scout wants to run: ls -la");
  });
});

describe("copying a command", () => {
  it("copies it exactly as it ran, its spaces and newline kept", () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const command = "  pnpm test\n";
    const view = reduce([
      ev(1, { type: "run.status", status: "running" }, t(0)),
      start(2, "a", "Bash", { command }, "terminal"),
      finish(3, "a"),
    ]);
    render(<Rows view={view} />);
    const row = screen.getByTestId("tool-row");
    fireEvent.click(within(row).getAllByRole("button")[0]!);
    fireEvent.click(within(row).getByRole("button", { name: "Copy command" }));
    expect(writeText).toHaveBeenCalledWith(command);
  });
});

describe("an edit's details", () => {
  const diff = [
    { path: "src/lib/dates.ts", startLine: 10, oldText: "a\nb\nc", newText: "a\nB\nc\nd" },
    { path: "src/lib/dates.ts", startLine: 40, oldText: "x", newText: "y" },
    { path: ".env.local", omitted: "sensitive" },
    { path: "src/new.ts", newText: "one\ntwo" },
  ] as const;

  it("groups a file's regions into one box each, without line numbers, and counts lines", () => {
    const files = diffFiles([...diff]);
    expect(files.map((f) => f.path)).toEqual(["src/lib/dates.ts", ".env.local", "src/new.ts"]);
    expect(files[0]).toMatchObject({ added: 3, removed: 2, note: null });
    expect(files[0]!.hunks).toHaveLength(2);
    expect(files[0]!.hunks![0]).toEqual([
      { kind: "same", text: "a" },
      { kind: "removed", text: "b" },
      { kind: "added", text: "B" },
      { kind: "same", text: "c" },
      { kind: "added", text: "d" },
    ]);
    expect(files[1]).toMatchObject({ hunks: null, note: "Contents not shown: a sensitive file" });
    // A new file: every line is new, no empty "removed" line.
    expect(files[2]!.hunks).toEqual([[{ kind: "added", text: "one" }, { kind: "added", text: "two" }]]);
    expect(diffTotals([...diff])).toEqual({ added: 5, removed: 2 });
    expect(diffTotals([{ path: ".env", omitted: "sensitive" }])).toBeNull();
    expect(diffTotals(null)).toBeNull();
  });

  it("shows +N −N on the row and a diff box per file when opened, a sensitive file as a quiet line", () => {
    const view = reduce([
      ev(1, { type: "run.status", status: "running" }, t(0)),
      { ...start(2, "e", "Edit", { file_path: "src/lib/dates.ts" }, "edit"), diff: [...diff] } as RunEvent,
      finish(3, "e"),
      ev(4, { type: "run.status", status: "succeeded" }),
    ]);
    render(<Rows view={view} />);
    const row = screen.getByTestId("tool-row");
    expect(row.querySelector(".polvo-diff-counts")).toHaveTextContent("+5−2");
    fireEvent.click(within(row).getAllByRole("button")[0]!);
    expect(within(row).getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual([
      "Changes in src/lib/dates.ts",
      "Changes in src/new.ts",
    ]);
    expect(row).toHaveTextContent("Contents not shown: a sensitive file");
    expect(row).not.toHaveTextContent(/Line \d/);
    expect(within(row).getByTestId("tool-facts")).toHaveTextContent("3 files");
  });
});

describe("Open beside on an edited file (#813)", () => {
  const edited = (path: string, withDiff: boolean) =>
    reduce([
      ev(1, { type: "run.status", status: "running" }, t(0)),
      {
        ...start(2, "e", "Edit", { file_path: path }, "edit"),
        ...(withDiff ? { diff: [{ path, startLine: 1, oldText: "a", newText: "b" }] } : {}),
      },
      finish(3, "e"),
      ev(4, { type: "run.status", status: "succeeded" }),
    ]);
  const opened = (view: RunView, beside: ((c: string) => void) | null, readOnly = false) => {
    render(
      <OpenBesideContext.Provider value={beside}>
        <Rows view={view} chatEnv={{ ...env, readOnly }} />
      </OpenBesideContext.Provider>,
    );
    const row = screen.getByTestId("tool-row");
    fireEvent.click(within(row).getAllByRole("button")[0]!);
    return row;
  };

  it.each([true, false])("asks its pane to open the change beside it (diff said: %s)", (withDiff) => {
    const asked: string[] = [];
    const row = opened(edited("./src/lib/dates.ts", withDiff), (c) => asked.push(c));
    fireEvent.click(within(row).getByRole("button", { name: "Open beside: changes in src/lib/dates.ts" }));
    expect(asked).toEqual([`change:${env.threadId}:-:src/lib/dates.ts`]);
  });

  const noop = (): void => undefined;
  it.each<[string, ((c: string) => void) | null, string, boolean]>([
    ["outside a pane host", null, "src/a.ts", false],
    ["a file from a root", noop, "/home/me/a.ts", false],
    ["a file outside the folder", noop, "../a.ts", false],
    ["handed-off work, which is read only", noop, "src/a.ts", true],
  ])("has no button for %s", (_name, beside, path, readOnly) => {
    const row = opened(edited(path, true), beside, readOnly);
    expect(within(row).queryByRole("button", { name: /Open beside/ })).toBeNull();
  });

  it("changePathOf keeps a relative path as the session's diff lists it", () => {
    expect(changePathOf("src/a.ts")).toBe("src/a.ts");
    expect(changePathOf("./././src\\a.ts")).toBe("src/a.ts");
    for (const bad of ["", "/a.ts", "~/a.ts", "C:\\a.ts", "a/../../b.ts", ".."]) expect(changePathOf(bad)).toBeNull();
  });
});

describe("the receipt at a finished turn's foot", () => {
  it("says how long it worked next to the time, and opens what it took", () => {
    const view: RunView = {
      ...reduce([
        ev(1, { type: "run.status", status: "running" }, t(0)),
        ...read(2, "a", "src/a.ts"),
        ev(4, { type: "usage", turns: 3, costMicrousd: 420_000, estimated: true }),
        ev(60, { type: "run.status", status: "succeeded" }, t(60)),
      ]),
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatEnvContext.Provider value={env}>
          <TurnFoot run={view} />
        </ChatEnvContext.Provider>
      </QueryClientProvider>,
    );
    const line = screen.getByTestId("work-line");
    expect(line).toHaveTextContent(/^Worked 1 min/);
    expect(line).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector(".turn-foot time")).not.toBeNull();
    fireEvent.click(line);
    expect(line).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("work-details")).toHaveTextContent("Took 1 min · 3 rounds · about $0.42");
  });
});

describe("the foot of a run that has said nothing yet", () => {
  const foot = (run: RunView) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatEnvContext.Provider value={env}>
          <TurnFoot run={run} />
        </ChatEnvContext.Provider>
      </QueryClientProvider>,
    );
  const started = () => reduce([ev(1, { type: "run.status", status: "running" }, t(0))]);

  it("shows the dots and one phrase, and keeps the phrase across re-renders", () => {
    const { rerender } = foot(started());
    const line = screen.getByTestId("thinking-line");
    expect(line.querySelector(".polvo-typing")).not.toBeNull();
    const phrase = line.textContent;
    expect(phrase).toMatch(/\S/);
    // The same turn drawn again (a tick, a re-render): the same phrase, never a new one.
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <ChatEnvContext.Provider value={env}>
          <TurnFoot run={started()} />
        </ChatEnvContext.Provider>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("thinking-line").textContent).toBe(phrase);
    expect(THINKING_PHRASES.join(" ")).toContain(phrase);
  });

  it("a different turn may get a different phrase, and every one is plain", () => {
    const picked = new Set(Array.from({ length: 40 }, (_, i) => thinkingPhrase(`run-${i}`)));
    expect(picked.size).toBeGreaterThan(1);
    for (const p of THINKING_PHRASES) {
      expect(p).not.toMatch(/!/);
      expect(p.endsWith(".")).toBe(true);
    }
  });

  it("is gone once a token, a tool row or an approval arrives", () => {
    const said = applyRunEvent(started(), say(2, "m", "Here."));
    expect(isThinking(said)).toBe(false);
    const worked = applyRunEvent(started(), start(2, "a", "Bash", { command: "ls" }, "terminal"));
    expect(isThinking(worked)).toBe(false);
    const asked = reduce([
      ev(1, { type: "run.status", status: "running" }),
      ev(2, {
        type: "approval.requested",
        approvalId: "ap",
        action: "Run",
        summary: "s",
        expiresAt: t(600),
      }),
    ]);
    expect(isThinking(asked)).toBe(false);
    for (const run of [said, worked, asked]) {
      foot(run);
      expect(screen.queryByTestId("thinking-line")).toBeNull();
      cleanup();
    }
  });

  it("leaves the live line as it was: Thinking… once, and never the phrase", () => {
    foot(started());
    const status = screen.getByRole("status");
    expect(status).toHaveClass("chat-sr");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status.textContent).toBe("Thinking…");
    // The visible line is not read twice.
    expect(screen.getByTestId("thinking-line")).toHaveAttribute("aria-hidden", "true");
  });

  it("is not drawn for a queued run (its place is the line) nor a finished one", () => {
    const queued = reduce([ev(1, { type: "run.status", status: "queued" })]);
    foot(queued);
    expect(screen.queryByTestId("thinking-line")).toBeNull();
    cleanup();
    const over = reduce([
      ev(1, { type: "run.status", status: "running" }),
      ev(2, { type: "run.status", status: "succeeded" }),
    ]);
    foot(over);
    expect(screen.queryByTestId("thinking-line")).toBeNull();
  });

  it("sits on the foot's line, shrinks, and wraps its phrase without widening the turn", () => {
    const rule =
      /\.turn-foot__thinking\s*\{([^}]*)\}/.exec(css("../src/routes/chat/chat.css"))?.[1] ?? "";
    expect(rule).toMatch(/margin:\s*0;/);
    expect(rule).toMatch(/display:\s*inline-flex;/);
    expect(rule).toMatch(/align-items:\s*center;/);
    expect(rule).toMatch(/min-width:\s*0;/);
    expect(rule).toMatch(/overflow-wrap:\s*anywhere;/);
    // Reduced motion: the dots stand still (TypingDots' own rule; nothing here overrides it).
    const dots = css("../../../packages/ui/src/components/TypingDots/TypingDots.css");
    expect(dots).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.polvo-typing__dot\s*\{\s*animation:\s*none;/,
    );
    expect(css("../src/routes/chat/chat.css")).not.toMatch(/\.polvo-typing__dot\s*\{/);
  });
});
