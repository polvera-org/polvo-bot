import type { NoticeCode, RunEvent, RunEventBody } from "@polvo/shared";
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import {
  allowedWords,
  applyRunEvent,
  newRunView,
  noticePlace,
  workLine,
  workRows,
} from "../src/routes/chat/run";
import { idle, lastTurn, say, user } from "./chat-helpers";
import { renderApp } from "./helpers";

/**
 * What a run says about itself is not part of the answer. What it may do sits behind "About this
 * run"; a request the host allowed is a step; only what the owner should read stays in the turn.
 */

const COMPUTER =
  "Working on its own computer: a shell, the internet over https, git and gh, without asking. It commits and pushes its own branch; it never merges. polvo's spending limits still apply.";
const SIGN_IN =
  "Codex works without asking: it can read and copy this space's Codex sign-in, and this space's Antigravity sign-in too.";

const ev = (seq: number, body: RunEventBody): RunEvent => ({
  runId: "r",
  seq,
  at: new Date(Date.UTC(2026, 0, 1, 10, 0, seq)).toISOString(),
  ...body,
});
const reduce = (events: RunEvent[]) => events.reduce(applyRunEvent, newRunView("r"));

describe("where a notice goes", () => {
  it("is decided by its code", () => {
    expect(noticePlace("autonomy", COMPUTER)).toBe("about");
    expect(noticePlace("autonomy", SIGN_IN)).toBe("about");
    expect(noticePlace("auto_approved", "Run a command: Scout wants to run: ls")).toBe("steps");
    for (const code of [
      "budget_warning",
      "harness_note",
      "restart",
      "commits_folded",
      "test_db_unavailable",
    ] as const)
      expect(noticePlace(code, "Something the owner should read.")).toBe("message");
    // A code an older version stored, which this one no longer has (the removed `delegate` tool's,
    // #666): its sentence is still a line in the turn.
    for (const code of ["delegation_refused", "delegation_stopped", "delegation_interrupted"])
      expect(noticePlace(code as NoticeCode, "Wren was stopped because Ori's run ended.")).toBe("message");
    // Where it works: the opening line is not news, a folder that was left out is.
    expect(noticePlace("workspace", "Working in book on branch polvo/session-12.")).toBe("about");
    expect(noticePlace("workspace", "The folder api was left out: it is in use.")).toBe("message");
  });

  it("keeps what the run may do out of the answer, whole and in order", () => {
    const run = reduce([
      ev(1, { type: "run.status", status: "running" }),
      ev(2, { type: "notice", code: "autonomy", message: COMPUTER }),
      ev(3, { type: "notice", code: "autonomy", message: SIGN_IN }),
      ev(4, { type: "text.delta", messageId: "m", text: "Done." }),
    ]);
    expect(run.parts.map((p) => p.kind)).toEqual(["text"]);
    expect(run.about.map((n) => n.message)).toEqual([COMPUTER, SIGN_IN]);
  });

  it("keeps a warning, a stored refusal and a harness's complaint in the turn", () => {
    const run = reduce([
      ev(1, { type: "notice", code: "budget_warning", message: "Close to the limit" }),
      // Stored before the `delegate` tool was removed (#666).
      ev(2, { type: "notice", code: "delegation_refused" as NoticeCode, message: "Scout may not ask Bram." }),
      ev(3, { type: "notice", code: "harness_note", message: "Codex is not signed in." }),
    ]);
    expect(run.parts.map((p) => (p.kind === "notice" ? p.message : p.kind))).toEqual([
      "Close to the limit",
      "Scout may not ask Bram.",
      "Codex is not signed in.",
    ]);
    expect(run.about).toEqual([]);
  });
});

describe("a request allowed without asking", () => {
  it("reads as something done", () => {
    expect(allowedWords("Run a command: Scout wants to run: gh auth status")).toBe(
      "Ran a command: gh auth status",
    );
    expect(allowedWords("Change a file: Scout wants to change src/a.ts outside its folder")).toBe(
      "Changed a file: src/a.ts outside its folder",
    );
    expect(allowedWords("Read a file: Scout wants to read notes.md")).toBe("Read a file: notes.md");
    expect(allowedWords("Fetch a page: Scout wants to fetch https://example.com")).toBe(
      "Fetched a page: https://example.com",
    );
    expect(allowedWords('Search the web: Scout wants to search the web for "glazes"')).toBe(
      'Searched the web: "glazes"',
    );
    expect(allowedWords("Use Tidy: Scout wants to use Tidy on notes.md")).toBe("Used Tidy: notes.md");
    expect(allowedWords("Use Tidy: Scout wants to use Tidy")).toBe("Used Tidy");
    // Words the engine did not write this way are left as they are.
    expect(allowedWords("Something else")).toBe("Something else");
  });

  it("is one step, and not a second one when a tool call already says it", () => {
    const run = reduce([
      ev(1, { type: "run.status", status: "running" }),
      ev(2, {
        type: "notice",
        code: "auto_approved",
        message: "Run a command: Scout wants to run: gh auth status",
      }),
      ev(3, {
        type: "notice",
        code: "auto_approved",
        message: "Run a command: Scout wants to run: git status --short",
      }),
      ev(4, {
        type: "tool.started",
        toolCallId: "t",
        name: "Bash",
        origin: "harness",
        summary: "Bash git status --short",
        input: { command: "git status --short" },
      }),
      ev(5, { type: "tool.finished", toolCallId: "t", name: "Bash", ok: true }),
      ev(6, { type: "run.status", status: "succeeded" }),
    ]);
    expect(run.parts).toEqual([]);
    expect(workRows(run).map((s) => s.summary)).toEqual([
      "Ran a command: gh auth status",
      "Checking what changed",
    ]);
    // The steps are rows of the turn; the receipt at its foot does not count them again.
    expect(workLine(run)).toBe("Worked 5s");
  });

  it("alone still leaves a line to open", () => {
    const run = reduce([
      ev(1, { type: "run.status", status: "running" }),
      ev(2, { type: "notice", code: "auto_approved", message: "Run a command: Scout wants to run: ls" }),
      ev(3, { type: "run.status", status: "succeeded" }),
    ]);
    expect(run.steps).toEqual([]);
    expect(workRows(run)).toHaveLength(1);
    expect(workLine(run)).toBe("Worked 2s");
  });
});

describe("a turn on the mock", () => {
  const shop = () => renderApp(`/chat/${threadOf(AGENT.cobuShop)}`, { spaceId: SPACE.cobu });

  it("shows the answer, and what the run may do behind one mark at its foot", async () => {
    const u = user();
    shop();
    await say(u, "Check it from your own computer");
    await idle();
    const turn = lastTurn();
    expect(turn.querySelector(".chat-notice")).toBeNull();
    expect(turn).not.toHaveTextContent("Working on its own computer");
    expect(turn).not.toHaveTextContent("wants to run");
    expect(within(turn).getAllByTestId("reply")[0]).toHaveTextContent(/GitHub is signed in/);

    const mark = within(turn).getByRole("button", { name: "About this run" });
    expect(screen.queryByTestId("about-run-notes")).toBeNull();
    // Reachable from the keyboard: it is a button, and Enter opens it.
    mark.focus();
    await u.keyboard("{Enter}");
    const notes = within(await screen.findByRole("dialog", { name: "About this run" }));
    expect(notes.getAllByRole("listitem").map((li) => li.textContent)).toEqual([COMPUTER, SIGN_IN]);
    await u.keyboard("{Escape}");
    expect(screen.queryByTestId("about-run-notes")).toBeNull();

    // The allowed command is a row, once, as something done; the reported one is not doubled.
    const rows = within(turn).getAllByTestId("tool-row");
    expect(rows.map((li) => li.querySelector(".polvo-tool-row__words")?.textContent)).toEqual([
      expect.stringContaining("Ran a command: gh auth status"),
      expect.stringContaining("Checking what changed"),
    ]);
    // Opened, the allowed one says it was allowed without asking, in the engine's words.
    await u.click(within(rows[0]!).getByRole("button"));
    expect(rows[0]).toHaveTextContent(/Allowed without asking/);
  });

  it("has no mark when the run said nothing about itself", async () => {
    const u = user();
    shop();
    await say(u, "Hello there");
    await idle();
    expect(lastTurn()).toHaveTextContent(/Here's my take/);
    expect(within(lastTurn()).queryByRole("button", { name: "About this run" })).toBeNull();
  });

  it("says so when the app restarted mid-turn: the notice, no step left running, no Stop", async () => {
    const u = user();
    shop();
    await say(u, "Run the tests, then restart");
    await idle();
    const turn = lastTurn();
    expect(turn.querySelector(".chat-notice")).toHaveTextContent(
      "The app restarted while this run was active. Files in the working folder are kept.",
    );
    const line = within(turn).getByTestId("work-line");
    expect(line).toHaveTextContent(/Ended by a restart after \S+/);
    expect(turn).not.toHaveTextContent(/You stopped this|Stopped after/);
    // Its one call is a row, and nothing is left running.
    const rows = within(turn).getAllByTestId("tool-row");
    expect(rows).toHaveLength(1);
    expect(turn.querySelector('[data-state="running"]')).toBeNull();
  });

  it("still prints a warning in the turn", async () => {
    const u = user();
    shop();
    await say(u, "This will be expensive");
    await idle();
    const warning = lastTurn().querySelector(".chat-notice");
    expect(warning).toHaveTextContent(/has used most of its/);
    expect(within(lastTurn()).queryByRole("button", { name: "About this run" })).toBeNull();
  });
});
