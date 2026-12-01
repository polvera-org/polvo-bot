import { readFileSync } from "node:fs";
import { join } from "node:path";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { UNKNOWN_AGENT } from "../src/lib/agents";
import { TurnFoot } from "../src/routes/chat/Activity";
import { ChatEnvContext, type ChatEnv } from "../src/routes/chat/env";
import { newRunView, type RunView, type WorkStep } from "../src/routes/chat/run";

/*
 * Nothing a message holds may make the conversation scroll sideways. The case that did: a failed
 * step whose words are one very long command with no place to break. jsdom lays nothing out, so
 * the rules that keep it in are read from the stylesheet, and the long line is drawn to check it
 * lands in the elements those rules are about.
 */

/** A shell command on one line, 2,000 characters, with nothing to break at. */
const LONG = `node--input-type=module<<'EOF'import-fs-from"node:fs";${"x".repeat(2000)}`.slice(0, 2000);

const css = readFileSync(join(import.meta.dirname, "../src/routes/chat/chat.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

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
  input: LONG,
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

describe("a 2,000-character line with no spaces", () => {
  it("is drawn in the step's words, in what was asked and in what went wrong", () => {
    expect(LONG).toHaveLength(2000);
    expect(LONG).not.toMatch(/\s/);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatEnvContext.Provider value={env}>
          <TurnFoot run={run} />
        </ChatEnvContext.Provider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByTestId("work-line"));
    const row = screen.getByTestId("work-step");
    expect(row).toHaveClass("work-step", "work-step--failed");
    const head = row.querySelector("button.work-step__head")!;
    expect(head.querySelector(".work-step__label")).toHaveTextContent(LONG);
    fireEvent.click(head);
    expect(head).toHaveAttribute("aria-expanded", "true");
    const detail = row.querySelector(".work-step__detail")!;
    // What was asked scrolls in its own box, with the app's scrollbar.
    expect(detail.querySelector("pre")).toHaveClass("polvo-scroll");
    expect(detail.querySelector("pre")).toHaveTextContent(LONG);
    const wrong = [...detail.querySelectorAll("dd")].at(-1)!;
    expect(wrong).toHaveTextContent(LONG);
    expect(screen.getByTestId("work-details").parentElement).toHaveClass("turn-foot");
  });

  it("cannot widen the list of steps: its one column takes the width it is given", () => {
    for (const grid of [".work__steps", ".work-step__detail"])
      expect(rule(grid)).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/);
    for (const shrinks of [".work", ".work-step", ".turn-foot__line", ".activity.polvo-button"])
      expect(rule(shrinks)).toMatch(/min-width:\s*0/);
    expect(rule(".work-step__head.polvo-button")).toMatch(/min-width:\s*0/);
  });

  it("is cut with an ellipsis while the step is closed, and wraps once it is open", () => {
    const closed = rule(".work-step__label");
    expect(closed).toMatch(/min-width:\s*0/);
    expect(closed).toMatch(/text-overflow:\s*ellipsis/);
    const open = rule('.work-step__head[aria-expanded="true"] > .work-step__label');
    expect(open).toMatch(/white-space:\s*pre-wrap/);
    expect(open).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it("wraps in what went wrong, and what was asked never scrolls sideways", () => {
    const said = rule(".work-step__detail dd");
    expect(said).toMatch(/white-space:\s*pre-wrap/);
    expect(said).toMatch(/overflow-wrap:\s*anywhere/);
    const asked = rule(".work-step__detail pre");
    expect(asked).toMatch(/overflow:\s*hidden auto/);
    expect(asked).toMatch(/white-space:\s*pre-wrap/);
    expect(asked).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it("never scrolls the conversation sideways, whatever a message holds", () => {
    expect(rule(".thread-screen > .polvo-screen__body")).toMatch(/overflow-x:\s*hidden/);
    expect(rule(".thread-body")).toMatch(/min-width:\s*0/);
    // What an agent or the owner wrote breaks anywhere rather than pushing out.
    expect(rule(".bubble")).toMatch(/overflow-wrap:\s*anywhere/);
  });
});
