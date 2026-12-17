import type { ChildDto } from "@polvo/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@polvo/ui";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";

import { spaceKey } from "../src/api/queryClient";
import { childrenGroups, childrenLabel, childrenSummary } from "../src/lib/children";
import { SPACE } from "../src/mock/fixtures/ids";
import { CHILD, CHILD_CHAT } from "../src/mock/fixtures/orchestration";
import { StatusLine } from "../src/routes/chat/StatusLine";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { stubViewport } from "./helpers";

/*
 * #62: the old standalone helper row becomes a compact part of the chat's existing status line.
 * The existing children summary still decides the priority (waiting for you, working, then the
 * rest). Its rows and actions are the same ones the standalone strip had.
 */

const at = "2026-12-17T10:00:00.000Z";

function child(state: ChildDto["state"], over: Partial<ChildDto> = {}): ChildDto {
  return {
    id: CHILD.reported,
    leadThreadId: "lead-chat",
    threadId: CHILD_CHAT.reported,
    agentId: "agent",
    agentName: "Reviewer",
    title: "Proofread chapter 4",
    kind: "stacked",
    state,
    closed: false,
    branch: "agent/proofread",
    workspaceId: "workspace",
    workspaceName: "book",
    files: 3,
    additions: 12,
    deletions: 2,
    commits: 0,
    canOpenPr: true,
    behind: 0,
    checks: "passed",
    checksStale: false,
    costMicrousd: 0,
    queueAhead: null,
    prUrl: null,
    mergedSha: null,
    reviewItemId: null,
    reportedAt: at,
    createdAt: at,
    updatedAt: at,
    ...over,
  };
}

function show(children: ChildDto[]) {
  setActiveSpaceId(SPACE.polvera);
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(spaceKey(SPACE.polvera, "children", "lead-chat"), children);
  return render(
    <MemoryRouter>
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <StatusLine
            threadId="lead-chat"
            segment={{
              index: 0,
              sessionId: null,
              harness: null,
              model: null,
              pickedBy: null,
              workspaceId: null,
              workspaceName: null,
              branch: null,
            }}
            session={null}
            rows={[]}
            mergedInto={null}
            onOpen={null}
            agentName="Lesson Writer"
          />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => setActiveSpaceId(null));

describe("the helpers affordance in the status line", () => {
  it("has no empty affordance when there are no open helpers", () => {
    show([child("done", { closed: true })]);
    expect(screen.getByTestId("status-line")).toBeInTheDocument();
    expect(screen.queryByTestId("status-helpers")).toBeNull();
    expect(screen.queryByRole("button", { name: /helper/ })).toBeNull();
  });

  it("says the count and puts waiting for you before working and finished", () => {
    const list = [
      child("reported", { id: "finished" }),
      child("running", { id: "working", title: "Check sources" }),
      child("waiting", { id: "waiting", title: "Approve this" }),
      child("done", { id: "closed", closed: true }),
    ];
    show(list);
    const button = screen.getByTestId("status-helpers");
    expect(button).toHaveTextContent("3 helpers · 1 waiting for you");
    expect(button).toHaveAccessibleName(childrenLabel(list));
    // Your decision is printed in ink; a phone keeps the number (the CSS test below).
    expect(button).toHaveClass("is-waiting");
    expect(button.querySelector(".status-line__helpers-number")).toHaveTextContent(/^3$/);
    expect(childrenSummary(list)).toBe(
      "3 helpers: 1 working, 1 waiting for you, 1 finished",
    );
    expect(childrenGroups(list).map((g) => g.words)).toEqual([
      "working",
      "waiting for you",
      "finished",
    ]);
  });

  it("says working when nothing waits, and finished when every helper has ended", () => {
    const working = show([child("running"), child("reported", { id: "done" })]);
    expect(working.getByTestId("status-helpers")).toHaveTextContent("2 helpers · 1 working");
    expect(working.getByTestId("status-helpers")).not.toHaveClass("is-waiting");
    working.unmount();
    show([child("reported"), child("done", { id: "done" })]);
    expect(screen.getByTestId("status-helpers")).toHaveTextContent("2 helpers · 2 finished");
  });

  it("opens the existing helper rows and report links in a popover on desktop", async () => {
    show([
      child("reported"),
      child("done", { id: "report-only", title: "Research notes", files: 0, commits: 0 }),
    ]);
    const line = screen.getByTestId("status-line");
    fireEvent.click(screen.getByTestId("status-helpers"));
    const popover = await screen.findByRole("dialog", { name: "Helpers" });
    expect(popover).toHaveClass("polvo-popover", "helpers-panel");
    expect(within(popover).getAllByTestId("child-row")).toHaveLength(2);
    expect(within(popover).getByText("Proofread chapter 4")).toBeInTheDocument();
    expect(within(popover).getAllByRole("button", { name: "Open" })).toHaveLength(2);
    expect(within(popover).getAllByRole("button", { name: "Merge" })).toHaveLength(1);
    expect(within(popover).getAllByRole("button", { name: "Close" })).toHaveLength(2);
    expect(within(popover).getByRole("link", { name: "read its report" })).toBeInTheDocument();
    // No separate section remains above the composer: the trigger belongs to the status line.
    expect(within(line).getByTestId("status-helpers")).toBeInTheDocument();
    expect(document.querySelector("section.children-strip")).toBeNull();
  });

  it("opens the same rows in a sheet on a phone", async () => {
    stubViewport("phone");
    show([child("reported")]);
    fireEvent.click(screen.getByTestId("status-helpers"));
    const sheet = await screen.findByRole("dialog", { name: "Helpers" });
    expect(sheet).toHaveClass("polvo-sheet__panel", "helpers-panel");
    expect(within(sheet).getByTestId("child-row")).toHaveTextContent("Proofread chapter 4");
  });

  it("does not open the setup or changes controls instead", async () => {
    show([child("reported")]);
    fireEvent.click(screen.getByTestId("status-helpers"));
    await screen.findByRole("dialog", { name: "Helpers" });
    await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
    expect(screen.queryByRole("dialog", { name: "Changes" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Thinks with, works in" })).toBeNull();
  });
});

describe("the helpers affordance's look", () => {
  const css = readFileSync(join(import.meta.dirname, "../src/routes/chat/children.css"), "utf8");
  const block = css
    .slice(css.indexOf("/* ---- a lead's helpers"), css.indexOf(".child-row {"))
    .replace(/\/\*[\s\S]*?\*\//g, "");

  it("uses the theme's tokens only, so it is right in light and in dark", () => {
    expect(block).toContain(".status-line__helpers");
    expect(block).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
    const colours = [...block.matchAll(/--_fg:\s*([^;]+);/g)].map((m) => m[1]);
    expect(new Set(colours)).toEqual(new Set(["var(--polvo-text)"]));
    expect(block).not.toMatch(/danger|flame|lime|warning/);
  });

  it("keeps only the icon and the number on a phone and in a narrow pane", () => {
    const hides = (rule: string) =>
      new RegExp(
        `${rule} \\{\\s*\\.status-line__helpers-word,\\s*\\.status-line__helpers-state,\\s*` +
          `\\.status-line__helpers > \\.polvo-button__icon:last-child \\{\\s*display: none;`,
      );
    expect(block).toMatch(hides("@media \\(max-width: 767px\\)"));
    expect(block).toMatch(hides("@container \\(max-width: 419px\\)"));
    // The number is never hidden; the trigger never wraps or scrolls sideways.
    expect(block).not.toMatch(/\.status-line__helpers-number[^{]*\{[^}]*display: none/);
    expect(block).toMatch(/\.status-line__helpers \{\s*flex: none;\s*white-space: nowrap;/);
    expect(block).not.toMatch(/overflow-x/);
  });

  it("fits the desktop popover to a row and the screen", () => {
    expect(block).toMatch(/\.helpers-panel\.polvo-popover \{[^}]*width: 30rem/);
    expect(block).toMatch(/\.helpers-panel\.polvo-sheet__panel \{\s*min-width: 0;/);
  });

  it("puts the popover under the modal layer while its Close confirmation is open", () => {
    // The popover layer (dropdown) is above the modal layer; the confirmation must win.
    expect(block).toMatch(
      /\.helpers-panel\.polvo-popover\.is-confirming \{\s*z-index: var\(--polvo-z-overlay\);/,
    );
  });
});
