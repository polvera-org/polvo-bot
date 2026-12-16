import type { CompactionNumbers, RunEvent, ThreadItem } from "@polvo/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { getThreadTranscript } from "../src/api";
import { UNKNOWN_AGENT } from "../src/lib/agents";
import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { Divider } from "../src/routes/chat/Conversation";
import { ChatEnvContext, type ChatEnv } from "../src/routes/chat/env";
import { applyRunEvent, newRunView } from "../src/routes/chat/run";
import { compactionNumbers, type DividerKind } from "../src/routes/chat/words";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { renderApp, startMockServer } from "./helpers";

const nums = (c: Partial<CompactionNumbers>): CompactionNumbers => ({
  tokensBefore: null,
  tokensAfter: null,
  ...c,
});

describe("the divider's numbers", () => {
  it("draws both sides as the same quantity", () => {
    expect(compactionNumbers(nums({ tokensBefore: 136307, tokensAfter: 28400 }))).toBe("136,307 → 28,400 tokens");
  });

  it("marks an estimate as one", () => {
    expect(compactionNumbers(nums({ tokensBefore: 136307, tokensAfter: 28400, tokensAfterEstimated: true }))).toBe(
      "136,307 → ~28,400 tokens",
    );
  });

  it("labels an unknown size as unknown, never a zero or a question mark (#632)", () => {
    expect(compactionNumbers(nums({ tokensBefore: 136307 }))).toBe("136,307 tokens → size unknown");
    expect(compactionNumbers(nums({ tokensAfter: 28400 }))).toBe("Size unknown → 28,400 tokens");
    expect(compactionNumbers(nums({ tokensAfter: 28400, tokensAfterEstimated: true }))).toBe("Size unknown → ~28,400 tokens");
    expect(compactionNumbers(nums({}))).toBe("Size unknown");
    // No compaction at all (a new conversation, a hand-over): no numbers line.
    expect(compactionNumbers(undefined)).toBeNull();
  });

  it("takes a 0 for no count", () => {
    expect(compactionNumbers(nums({ tokensBefore: 0, tokensAfter: 21199, tokensAfterEstimated: true }))).toBe("Size unknown → ~21,199 tokens");
    expect(compactionNumbers(nums({ tokensBefore: 0, tokensAfter: 0 }))).toBe("Size unknown");
  });

  it("takes an after that is not smaller than the before for unknown (Codex's estimate runs high)", () => {
    expect(compactionNumbers(nums({ tokensBefore: 17610, tokensAfter: 21199, tokensAfterEstimated: true }))).toBe("17,610 tokens → size unknown");
    expect(compactionNumbers(nums({ tokensBefore: 17610, tokensAfter: 21199 }))).toBe("17,610 tokens → size unknown");
    expect(compactionNumbers(nums({ tokensBefore: 17610, tokensAfter: 17610 }))).toBe("17,610 tokens → size unknown");
    expect(compactionNumbers(nums({ tokensBefore: 17610, tokensAfter: 17610, tokensAfterEstimated: true }))).toBe("17,610 tokens → size unknown");
  });

  it("keeps a smaller after, estimated or not", () => {
    expect(compactionNumbers(nums({ tokensBefore: 17610, tokensAfter: 17609 }))).toBe("17,610 → 17,609 tokens");
    expect(compactionNumbers(nums({ tokensBefore: 17610, tokensAfter: 9000, tokensAfterEstimated: true }))).toBe("17,610 → ~9,000 tokens");
  });
});

const ev = (seq: number, body: Record<string, unknown>) =>
  ({ runId: "r", seq, at: "2026-01-01T10:00:00.000Z", ...body }) as RunEvent;
const reduce = (events: RunEvent[]) => events.reduce(applyRunEvent, newRunView("r"));
const usage = (seq: number, contextTokens?: number) =>
  ev(seq, { type: "usage", turns: 1, costMicrousd: 0, estimated: false, ...(contextTokens === undefined ? {} : { contextTokens }) });
const compacted = (view: ReturnType<typeof reduce>) => view.parts.find((p) => p.kind === "compacted");

describe("the live compaction part", () => {
  it("keeps both counts the harness reported", () => {
    const part = compacted(
      reduce([ev(1, { type: "context.compacted", trigger: "manual", preTokens: 90000, postTokens: 20000, postTokensEstimated: true })]),
    );
    expect(part).toMatchObject({ trigger: "manual", preTokens: 90000, postTokens: 20000, postTokensEstimated: true });
  });

  it("takes the before from the last usage reading when the event has none", () => {
    expect(compacted(reduce([usage(1, 120000), ev(2, { type: "context.compacted", trigger: "auto" })]))).toMatchObject({
      preTokens: 120000,
      postTokens: null,
    });
  });

  it("does not take the size after for the before (Codex reports it inside the compaction)", () => {
    const view = reduce([
      usage(1, 21199),
      ev(2, { type: "context.compacted", trigger: "auto", postTokens: 21199, postTokensEstimated: true }),
    ]);
    expect(compacted(view)).toMatchObject({ preTokens: null, postTokens: 21199 });
  });

  it("has no numbers when nobody reported any", () => {
    expect(compacted(reduce([ev(1, { type: "context.compacted", trigger: "auto" })]))).toMatchObject({
      preTokens: null,
      postTokens: null,
      postTokensEstimated: false,
    });
  });

  it("fills the after from the usage reading that follows, once", () => {
    const view = reduce([
      ev(1, { type: "context.compacted", trigger: "auto", preTokens: 90000 }),
      usage(2, 18000),
      usage(3, 25000),
    ]);
    expect(compacted(view)).toMatchObject({ preTokens: 90000, postTokens: 18000 });
  });

  it("does not fill the after from a usage reading with no context", () => {
    const view = reduce([ev(1, { type: "context.compacted", trigger: "auto", preTokens: 90000 }), usage(2)]);
    expect(compacted(view)).toMatchObject({ postTokens: null });
  });
});

describe("compaction dividers on the mock", () => {
  it("draws the engine's fallback with its note, and the harness's own with exact counts", async () => {
    renderApp(`/chat/${threadOf(AGENT.mavuBuilder)}`, { spaceId: SPACE.mavu });
    const dividers = await screen.findAllByTestId("divider");
    const text = dividers.map((d) => d.textContent ?? "");
    expect(text.some((t) => t.includes("96,412 → 14,800 tokens"))).toBe(true);
    expect(text.some((t) => t.includes("136,307 → 28,400 tokens"))).toBe(true);
    const notice = screen.getByTestId("divider-notice");
    expect(notice).toHaveTextContent(/summed it up itself/);
    expect(screen.getAllByTestId("divider-notice")).toHaveLength(1);
    // Never a bare zero or a question mark where a count is missing.
    expect(text.join(" ")).not.toMatch(/\b0 tokens|\?/);
  });

  it("has a legacy compact divider with no numbers", async () => {
    startMockServer();
    setActiveSpaceId(SPACE.polvera);
    const threadId = threadOf(AGENT.polZine);
    // The Zine Editor's compaction is weeks back: page through the whole scroll to reach it.
    const dividers: ThreadItem[] = [];
    let before: string | undefined;
    for (let i = 0; i < 50; i++) {
      const page = await getThreadTranscript(threadId, before ? { before } : {});
      dividers.push(...page.items.filter((it) => it.kind === "divider"));
      if (!page.prevCursor) break;
      before = page.prevCursor;
    }
    const compact = dividers.filter((d) => d.kind === "divider" && d.reason === "compact");
    expect(compact).toHaveLength(1);
    const only = compact[0]!;
    if (only.kind !== "divider") throw new Error("no divider");
    expect(compactionNumbers(only.compaction)).toBeNull();
  });
});

describe("a compaction divider with a size nobody reported (#632)", () => {
  function divider(compaction: CompactionNumbers | undefined, kind: DividerKind = "compact") {
    startMockServer();
    const env: ChatEnv = {
      threadId: "00000000-0000-4000-8000-000000000003",
      agent: UNKNOWN_AGENT,
      asker: null,
      lookOf: () => UNKNOWN_AGENT,
      session: null,
      workspaceName: null,
      readOnly: false,
      say: null,
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatEnvContext.Provider value={env}>
          <Divider kind={kind} compaction={compaction} />
        </ChatEnvContext.Provider>
      </QueryClientProvider>,
    );
    return screen.getByTestId("divider");
  }

  it("says the size after is unknown instead of drawing the before alone", () => {
    expect(divider(nums({ tokensBefore: 136307 }))).toHaveTextContent("136,307 tokens → size unknown");
  });

  it("says the size before is unknown", () => {
    expect(divider(nums({ tokensAfter: 28400, tokensAfterEstimated: true }))).toHaveTextContent(
      "Size unknown → ~28,400 tokens",
    );
  });

  it("says the size is unknown when neither side was reported, with no number", () => {
    const d = divider(nums({}), "compact-self");
    expect(d).toHaveTextContent("Size unknown");
    expect(d.textContent).not.toMatch(/\d|\?/);
  });

  it("still draws both sides when both are known", () => {
    expect(divider(nums({ tokensBefore: 136307, tokensAfter: 28400 }))).toHaveTextContent("136,307 → 28,400 tokens");
  });

  it("draws no size line on a divider that is not a compaction", () => {
    expect(divider(undefined, "new").textContent).not.toMatch(/unknown|tokens/);
  });
});
