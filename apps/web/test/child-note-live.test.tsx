// "From the children" (#663): a note is stored history, but a row about a child that is still
// open shows where that child is NOW, from the live children list; a closed child keeps what its
// note recorded. The summary text never changes: it is the report the lead read.
import type { ChildDto, ChildNoteCard } from "@polvo/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";

import { spaceKey } from "../src/api/queryClient";
import { UNKNOWN_AGENT } from "../src/lib/agents";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { ChildNoteView } from "../src/routes/chat/ChildCards";
import { ChatEnvContext, type ChatEnv } from "../src/routes/chat/env";

afterEach(cleanup);

const SPACE = "00000001-0000-4000-8000-000000000002";
const LEAD = "00000015-0000-4000-8000-000000000020";
const CHILD = "00000010-0000-4000-8000-000000000001";
const CHILD_THREAD = "00000015-0000-4000-8000-000000000031";
const AGENT = "00000002-0000-4000-8000-000000000202";

const env: ChatEnv = {
  threadId: LEAD,
  agent: UNKNOWN_AGENT,
  asker: null,
  lookOf: () => UNKNOWN_AGENT,
  session: null,
  workspaceName: "book",
  readOnly: false,
  say: null,
};

/** A child as the children list sends it: only the fields this card reads matter. */
const child = (o: Partial<ChildDto>): ChildDto =>
  ({
    id: CHILD,
    leadThreadId: LEAD,
    threadId: CHILD_THREAD,
    agentId: AGENT,
    agentName: "Researcher",
    title: "Check the sources",
    kind: "stacked",
    state: "running",
    closed: false,
    queueAhead: null,
    ...o,
  }) as ChildDto;

const note = (state: ChildNoteCard["entries"][number]["state"]): ChildNoteCard => ({
  kind: "child_note",
  entries: [
    {
      childId: CHILD,
      childThreadId: CHILD_THREAD,
      agentId: AGENT,
      title: "Check the sources",
      state,
      summary: "Stopped at the limit of model requests. Say continue to go on.",
    },
  ],
});

/** Draws the card with `children` in the cache the chat's live list fills. */
function draw(noteCard: ChildNoteCard, children: ChildDto[] | null) {
  setActiveSpaceId(SPACE);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (children) qc.setQueryData(spaceKey(SPACE, "children", LEAD), children);
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/chat/${LEAD}`]}>
        <ChatEnvContext.Provider value={env}>
          <ChildNoteView note={noteCard} />
        </ChatEnvContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const row = screen.getByTestId("child-note").querySelector("li")!;
  return {
    pill: row.querySelector(".polvo-status")!.textContent,
    line: row.querySelector(".child-note__line")!.textContent,
    summary: row.querySelector(".child-note__summary")?.textContent,
  };
}

describe("a note about a child that moved on", () => {
  it("an open child shows its current state, not the one the note recorded", () => {
    const shown = draw(note("failed"), [child({ state: "running" })]);
    expect(shown.pill).toBe("Working");
    // The line says where it is now too; the summary stays the report it delivered.
    expect(shown.line).toBe("Check the sources is working again");
    expect(shown.summary).toBe("Stopped at the limit of model requests. Say continue to go on.");
  });

  it("a closed child keeps the state its note recorded", () => {
    const shown = draw(note("failed"), [child({ state: "running", closed: true })]);
    expect(shown.pill).toBe("Failed");
    expect(shown.line).toBe("Check the sources couldn't finish");
  });

  it("a child the live list does not know keeps the recorded state", () => {
    expect(draw(note("failed"), null).pill).toBe("Failed");
    cleanup();
    expect(draw(note("failed"), [child({ id: "00000010-0000-4000-8000-0000000000ff" })]).pill).toBe(
      "Failed",
    );
  });

  it("a child in review says whether it is in the queue, from the live list", () => {
    expect(draw(note("failed"), [child({ state: "in_review", reviewItemId: null })]).pill).toBe(
      "Waiting for your approval",
    );
    cleanup();
    expect(
      draw(note("failed"), [
        child({ state: "in_review", reviewItemId: "00000011-0000-4000-8000-000000000001" }),
      ]).pill,
    ).toBe("In your review queue");
  });

  it("a queued child says its place, from the live list", () => {
    const shown = draw(note("failed"), [child({ state: "queued", queueAhead: 2 })]);
    expect(shown.pill).toBe("Queued, 2 ahead");
  });
});
