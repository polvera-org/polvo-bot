// A helper's row (`HelperRow`, `helperLine`): one closed line in the chat and on the call screen;
// its words while it works are its last action so far, in the words the chat uses for a step, and
// they change as it goes; after, how it ended.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { RunEvent } from "@polvo/shared";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";

import { HelperRow, type HelperState } from "../src/components/HelperRow";
import { helperLine } from "../src/routes/chat/Helper";
import { applyRunEvent, newRunView, type RunView } from "../src/routes/chat/run";

let seq = 0;
const ev = (body: Record<string, unknown>) =>
  ({ runId: "r", seq: ++seq, at: "2026-11-28T10:00:00.000Z", ...body }) as unknown as RunEvent;
const play = (view: RunView, ...events: RunEvent[]) => events.reduce(applyRunEvent, view);

describe("the line a helper shows", () => {
  it("while it works: its last action so far, changing as it goes", () => {
    let run = play(newRunView("r"), ev({ type: "run.status", status: "running" }));
    expect(helperLine("working", null, null)).toBe("Working on it…");
    expect(helperLine("working", null, run)).toBe("Working on it…");

    run = play(
      run,
      ev({
        type: "tool.started",
        toolCallId: "t1",
        name: "Read",
        origin: "harness",
        summary: "Read site/src/pages/Home.tsx",
        input: { file_path: "site/src/pages/Home.tsx" },
      }),
    );
    // The chat's own words for the step.
    expect(helperLine("working", null, run)).toBe("Reading Home.tsx");
    run = play(run, ev({ type: "tool.progress", toolCallId: "t1", message: "Half way" }));
    expect(helperLine("working", null, run)).toBe("Half way");
    // Done with it and nothing new yet: still its last action.
    run = play(run, ev({ type: "tool.finished", toolCallId: "t1", name: "Read", ok: true }));
    expect(helperLine("working", null, run)).toBe("Reading Home.tsx");
    run = play(
      run,
      ev({ type: "tool.started", toolCallId: "t2", name: "search", origin: "app", summary: "Looking for sources" }),
    );
    expect(helperLine("working", null, run)).toBe("Looking for sources");
    run = play(
      run,
      ev({
        type: "approval.requested",
        approvalId: "a1",
        action: "Run a command",
        summary: "It wants to run a command.",
        expiresAt: "2026-11-28T10:10:00.000Z",
      }),
    );
    expect(helperLine("working", null, run)).toBe("Needs your OK");
  });

  it("after: the first line of its summary, else Done.; a failure; a stop", () => {
    expect(helperLine("done", "**Three** sources found.\n\nThe rest of it.", null)).toBe("Three sources found.");
    expect(helperLine("done", null, null)).toBe("Done.");
    expect(helperLine("done", "  ", null)).toBe("Done.");
    expect(helperLine("failed", "It broke.", null)).toBe("Couldn't finish.");
    expect(helperLine("stopped", null, null)).toBe("Stopped before it finished.");
  });
});

function Row({
  state = "working" as HelperState,
  href = "/chat/t/work/s" as string | null,
  line = "Reading Home.tsx",
}) {
  const [open, setOpen] = useState(false);
  return (
    <MemoryRouter>
      <HelperRow
        look={{ name: "Researcher", seed: "researcher" }}
        state={state}
        line={line}
        open={open}
        onToggle={() => setOpen((o) => !o)}
        href={href}
      >
        <p>The helper's run</p>
      </HelperRow>
    </MemoryRouter>
  );
}

describe("the row", () => {
  it("is closed by default: face, name and one line; it opens and closes on its toggle", () => {
    render(<Row />);
    const row = screen.getByTestId("helper-row");
    expect(row.dataset.state).toBe("working");
    expect(row.querySelector(".polvo-agent-avatar")).not.toBeNull();
    const toggle = within(row).getByRole("button");
    expect(toggle).toHaveAccessibleName("Researcher, Working: Reading Home.tsx. Its work");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("The helper's run")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const work = screen.getByRole("region", { name: "Researcher's work" });
    expect(work).toHaveClass("polvo-scroll");
    expect(toggle).toHaveAttribute("aria-controls", work.parentElement!.id);
    expect(work).toHaveTextContent("The helper's run");
    expect(screen.getByRole("link", { name: "Open" })).toHaveAttribute("href", "/chat/t/work/s");
    // Open or closed is aria-expanded's to say; the name stays.
    expect(toggle).toHaveAccessibleName("Researcher, Working: Reading Home.tsx. Its work");

    fireEvent.click(toggle);
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("closed, its line is cut to one line; open, it shows whole (jsdom lays nothing out: the mark)", () => {
    render(<Row />);
    const words = screen.getByText("Reading Home.tsx");
    expect(words).toHaveClass("helper-row__words");
    expect(words).not.toHaveAttribute("data-full");
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByText("Reading Home.tsx")).toHaveAttribute("data-full");
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByText("Reading Home.tsx")).not.toHaveAttribute("data-full");
  });

  it("with nothing to open it is a still row: the same line, no button, no caret, no run", () => {
    render(
      <MemoryRouter>
        <HelperRow
          look={{ name: "Polvo", seed: "otto-lead" }}
          state="working"
          line="Check open invoices"
          open
          href="/chat/t/work/s"
        >
          <p>The run</p>
        </HelperRow>
      </MemoryRouter>,
    );
    const row = screen.getByTestId("helper-row");
    expect(row.querySelector(".polvo-agent-avatar")).not.toBeNull();
    expect(within(row).queryByRole("button")).toBeNull();
    expect(row.querySelector(".helper-row__caret")).toBeNull();
    expect(within(row).getByRole("group")).toHaveAccessibleName("Polvo, Working: Check open invoices.");
    expect(row).not.toHaveAttribute("data-open");
    expect(screen.queryByText("The run")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("says each state in words in its name; no Open without a place to open", () => {
    render(<Row state="failed" href={null} />);
    const toggle = screen.getByRole("button");
    expect(toggle).toHaveAccessibleName(/^Researcher, Didn't work: /);
    fireEvent.click(toggle);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("a line that ends on a stop gets no second one; where it is ends the name", () => {
    render(
      <MemoryRouter>
        <HelperRow
          look={{ name: "Researcher", seed: "researcher" }}
          state="done"
          line="Three sources found."
          open={false}
          onToggle={() => undefined}
          href={null}
          where="in the transcript"
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole("button")).toHaveAccessibleName(
      "Researcher, Done: Three sources found. Its work, in the transcript",
    );
  });
});

/*
 * A long first line may not widen the row past the room it has (a 163-character one ran off the
 * screen and took the caret with it). jsdom lays nothing out, so the rules that keep it in are read
 * from the stylesheet, and the long line is drawn to check it lands in the words those rules cut.
 */
const css = readFileSync(join(import.meta.dirname, "../src/components/helper-row.css"), "utf8").replace(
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

describe("a long first line", () => {
  const LONG = `Checked the invoices for ${"every single customer account ".repeat(5)}and found three`;

  it("lands in the words, closed and open", () => {
    expect(LONG.length).toBeGreaterThan(160);
    render(<Row line={LONG} />);
    const words = screen.getByText(LONG);
    expect(words).toHaveClass("helper-row__words");
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByText(LONG)).toHaveAttribute("data-full");
  });

  it("cannot widen the row: its one column takes the width it is given, and the line is cut", () => {
    expect(rule(".helper-row")).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/);
    expect(rule(".helper-row__toggle.polvo-button, .helper-row__still")).toMatch(/min-width:\s*0/);
    expect(rule(".helper-row__line")).toMatch(/min-width:\s*0/);
    const words = rule(".helper-row__words");
    expect(words).toMatch(/min-width:\s*0/);
    expect(words).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule(".helper-row__words[data-full]")).toMatch(/overflow-wrap:\s*anywhere/);
  });
});
