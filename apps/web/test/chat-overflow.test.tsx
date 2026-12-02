import { readFileSync } from "node:fs";
import { join } from "node:path";

import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { UNKNOWN_AGENT } from "../src/lib/agents";
import { ChatEnvContext, type ChatEnv } from "../src/routes/chat/env";
import { newRunView, type RunView, type WorkStep } from "../src/routes/chat/run";
import { ToolCallRows, useOpenRows } from "../src/routes/chat/ToolCalls";
import { turnBlocks } from "../src/routes/chat/toolRows";

/*
 * Nothing a message holds may make the conversation scroll sideways. The case that did: a failed
 * step whose words are one very long command with no place to break. jsdom lays nothing out, so
 * the rules that keep it in are read from the stylesheets (the chat's and the kit's rows, code box
 * and diff), and the long line is drawn to check it lands in the elements those rules are about.
 */

/** A shell command on one line, 2,000 characters, with nothing to break at. */
const LONG = `node--input-type=module<<'EOF'import-fs-from"node:fs";${"x".repeat(2000)}`.slice(0, 2000);

const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "");
const read = (path: string) => strip(readFileSync(join(import.meta.dirname, path), "utf8"));
const css = [
  read("../src/routes/chat/chat.css"),
  read("../src/routes/chat/tool-calls.css"),
  read("../../../packages/ui/src/components/ToolRow/ToolRow.css"),
  read("../../../packages/ui/src/components/CodeBlock/CodeBlock.css"),
  read("../../../packages/ui/src/components/Diff/Diff.css"),
].join("\n");

/** The declarations of every rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  const out: string[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g))
    if (m[1]!.trim().replace(/\s+/g, " ") === selector) out.push(m[2]!);
  expect(out, `no rule for ${selector}`).not.toHaveLength(0);
  return out.join("\n");
}

const step: WorkStep = {
  id: "s1",
  seq: 1,
  name: "Bash",
  origin: "harness",
  kind: "terminal",
  title: LONG,
  summary: LONG,
  progress: null,
  input: { command: LONG },
  diff: null,
  output: null,
  ok: false,
  result: null,
  error: LONG,
  startedAt: "2026-01-01T00:00:00.000Z",
  durationMs: 1200,
};

const run: RunView = {
  ...newRunView("00000000-0000-4000-8000-0000000000f1", "failed"),
  steps: [step],
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:00:02.000Z",
};

const env: ChatEnv = {
  threadId: "00000000-0000-4000-8000-0000000000f2",
  agent: UNKNOWN_AGENT,
  asker: null,
  lookOf: () => UNKNOWN_AGENT,
  session: null,
  workspaceName: null,
  readOnly: false,
  thinksWith: (h, m) => `${h} ${m}`,
  openModel: null,
  say: null,
};

function Rows({ view }: { view: RunView }) {
  const open = useOpenRows();
  return (
    <ChatEnvContext.Provider value={env}>
      {turnBlocks(view).map((b) =>
        b.kind === "rows" ? <ToolCallRows key={b.id} rows={b.rows} open={open} /> : null,
      )}
    </ChatEnvContext.Provider>
  );
}

describe("a 2,000-character command with no spaces", () => {
  it("is drawn in the row's words, in the command box and in what went wrong", () => {
    expect(LONG).toHaveLength(2000);
    expect(LONG).not.toMatch(/\s/);
    render(<Rows view={run} />);
    const row = screen.getByTestId("tool-row");
    expect(row).toHaveClass("polvo-tool-row");
    expect(row).toHaveAttribute("data-state", "failed");
    const head = within(row).getByRole("button");
    expect(head.querySelector(".polvo-tool-row__words")).toHaveTextContent(LONG);
    // What went wrong, one line under the words without a tap, cut short.
    expect(row.querySelector(".polvo-tool-row__why")?.textContent).toBe(`${LONG.slice(0, 159)}…`);
    fireEvent.click(head);
    expect(head).toHaveAttribute("aria-expanded", "true");
    // The command and what went wrong each scroll in their own box, with the app's scrollbar.
    const command = within(row).getByLabelText("Command");
    expect(command).toHaveClass("polvo-scroll");
    expect(command).toHaveTextContent(LONG);
    const wrong = within(row).getByLabelText("What went wrong");
    expect(wrong).toHaveClass("polvo-scroll");
    expect(wrong).toHaveTextContent(LONG);
  });

  it("cannot widen the list of rows: its one column takes the width it is given", () => {
    for (const grid of [".polvo-tool-rows", ".polvo-tool-row__more", ".polvo-code-block", ".polvo-diff"])
      expect(rule(grid)).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/);
    for (const shrinks of [".polvo-tool-row", ".turn-foot__line", ".turn-receipt.polvo-button", ".tool-facts"])
      expect(rule(shrinks)).toMatch(/min-width:\s*0/);
    expect(rule(".polvo-tool-row__head.polvo-button")).toMatch(/min-width:\s*0/);
  });

  it("is cut with an ellipsis while the row is closed, and wraps once it is open", () => {
    const closed = rule(".polvo-tool-row__words");
    expect(closed).toMatch(/min-width:\s*0/);
    expect(closed).toMatch(/text-overflow:\s*ellipsis/);
    const open = rule('.polvo-tool-row__head[aria-expanded="true"] .polvo-tool-row__words');
    expect(open).toMatch(/white-space:\s*normal/);
    expect(open).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule(".polvo-tool-row__why")).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it("wraps in its boxes, which scroll up and down only; a diff scrolls sideways inside its box", () => {
    const box = rule(".polvo-code-block__box");
    expect(box).toMatch(/overflow:\s*hidden auto/);
    expect(box).toMatch(/white-space:\s*pre-wrap/);
    expect(box).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule(".polvo-diff__box")).toMatch(/max-width:\s*100%/);
    expect(rule(".polvo-diff__box")).toMatch(/overflow:\s*auto/);
  });

  it("never scrolls the conversation sideways, whatever a message holds", () => {
    expect(rule(".thread-screen > .polvo-screen__body")).toMatch(/overflow-x:\s*hidden/);
    expect(rule(".thread-body")).toMatch(/min-width:\s*0/);
    // What an agent or the owner wrote breaks anywhere rather than pushing out.
    expect(rule(".bubble")).toMatch(/overflow-wrap:\s*anywhere/);
  });
});
