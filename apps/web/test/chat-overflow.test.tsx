import { readFileSync } from "node:fs";
import { join } from "node:path";

import { fireEvent, render, screen, within } from "@testing-library/react";
import { SuggestionChip } from "@polvo/ui";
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
  read("../../../packages/ui/src/components/SuggestionChip/SuggestionChip.css"),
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

/** A way to start that is long in words, then one token with nowhere to break. */
const STARTER = `Look through last week's invoices and tell me who still owes us money ${"x".repeat(300)}`;

describe("a long way to start a first thread", () => {
  it("lands in the chip's label, inside a list item of the starters", () => {
    render(
      <div className="thread-hello">
        <ul className="thread-hello__starters" role="list" aria-label="Ways to start">
          <li>
            <SuggestionChip>{STARTER}</SuggestionChip>
          </li>
        </ul>
      </div>,
    );
    const chip = within(screen.getByRole("list", { name: "Ways to start" })).getByRole("button");
    const label = chip.querySelector(".polvo-suggestion-chip__label");
    expect(label).toHaveTextContent(STARTER);
    // The same path the stylesheet's selectors walk.
    expect(
      document.querySelector(
        ".thread-hello .thread-hello__starters > li > .polvo-suggestion-chip .polvo-suggestion-chip__label",
      ),
    ).toBe(label);
  });

  it("cannot widen the empty state: its one column takes the width it is given", () => {
    const hello = rule(".thread-hello");
    expect(hello).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/);
    expect(hello).toMatch(/min-width:\s*0/);
    expect(hello).toMatch(/max-width:\s*100%/);
    for (const words of [".thread-hello__title", ".thread-hello__text"]) {
      expect(rule(words)).toMatch(/overflow-wrap:\s*anywhere/);
      expect(rule(words)).toMatch(/max-width:\s*(100%|min\()/);
    }
    const starters = rule(".thread-hello__starters");
    expect(starters).toMatch(/(^|[;\s])width:\s*100%/);
    expect(starters).toMatch(/min-width:\s*0/);
    const item = rule(".thread-hello__starters > li");
    expect(item).toMatch(/min-width:\s*0/);
    expect(item).toMatch(/max-width:\s*100%/);
  });

  it("wraps on words and breaks a long token, with no ellipsis", () => {
    const chip = rule(".thread-hello__starters .polvo-suggestion-chip");
    expect(chip).toMatch(/max-width:\s*100%/);
    expect(chip).toMatch(/(^|[;\s])height:\s*auto/);
    expect(chip).toMatch(/min-height:\s*44px/);
    expect(chip).toMatch(/border-radius:\s*var\(--polvo-radius-xl\)/);
    // The kit's label stays on one line with an ellipsis; here it gives that up.
    expect(rule(".polvo-suggestion-chip__label")).toMatch(/white-space:\s*nowrap/);
    const label = rule(".thread-hello__starters .polvo-suggestion-chip__label");
    expect(label).toMatch(/min-width:\s*0/);
    expect(label).toMatch(/white-space:\s*normal/);
    expect(label).toMatch(/overflow-wrap:\s*anywhere/);
    expect(label).toMatch(/overflow:\s*visible/);
    expect(label).toMatch(/text-overflow:\s*clip/);
  });
});

/*
 * A short or just-cleared chat is as tall as what it holds, from the top: no empty band above
 * "Earlier messages hidden" on a phone. Only a chat with nothing in it fills the view, to centre
 * its hello. (The kit's flush column is a grid at least the view's height; the chat's is not.)
 */
describe("a chat's height", () => {
  it("is what its rows take, starting at the top", () => {
    const body = rule(".thread-body");
    expect(body).not.toMatch(/justify-content:\s*flex-end/);
    expect(body).not.toMatch(/min-height:\s*100%/);
    const column = rule(".thread-screen > .polvo-screen__body > .polvo-screen__column");
    expect(column).toMatch(/display:\s*flex/);
    expect(column).toMatch(/flex-direction:\s*column/);
    expect(column).toMatch(/min-height:\s*0/);
  });

  it("fills the view only while the chat is empty, to centre its hello", () => {
    expect(rule(".thread-body--empty")).toMatch(/min-height:\s*100%/);
    expect(
      rule(".thread-screen:has(.thread-body--empty) > .polvo-screen__body > .polvo-screen__column"),
    ).toMatch(/min-height:\s*100%/);
  });

  it("keeps a scroll at its ends to itself", () => {
    const scroller = rule(".thread-screen > .polvo-screen__body");
    expect(scroller).toMatch(/overscroll-behavior-y:\s*contain/);
    expect(scroller).toMatch(/overflow-anchor:\s*none/);
  });
});
