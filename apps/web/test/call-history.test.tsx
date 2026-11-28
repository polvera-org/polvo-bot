// A call after it ends (voice calls plan §7, §8) on the mock: hanging up puts a call card in the
// chat the call came from (its summary, folded transcript, work rows, whether the agent has read
// it), the
// owner's next message there marks it read, a call nobody spoke in leaves nothing, and the Calls
// list (from the chat's menu) shows each call and deletes one. A fake voice reports the lines.
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { CallVoiceLink, CallVoiceStart } from "../src/api/calls";
import { emitCall, setCallsMock, setDictationMock, setMockCallVoice } from "../src/mock/domains/calls";
import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { START_CALL } from "../src/routes/call/state";
import { say, user } from "./chat-helpers";
import { renderApp } from "./helpers";

const THREAD = threadOf(AGENT.caciShop);
const NAME = "Shop Assistant";

/** A voice that does what the test says. */
function fakeVoice() {
  const v = { start: null as CallVoiceStart | null };
  setMockCallVoice((start) => {
    v.start = start;
    const link: CallVoiceLink = {
      setMuted: () => undefined,
      setVolume: () => undefined,
      level: () => 0,
      nudge: () => undefined,
      end: () => undefined,
    };
    return Promise.resolve(link);
  });
  return v;
}

/** A call from the chat: connected, the lines said, the work reported, then hung up. */
async function callAndHangUp(o: { lines?: [("owner" | "agent"), string][]; task?: boolean } = {}) {
  const voice = fakeVoice();
  const app = renderApp(`/call/${AGENT.caciShop}?thread=${THREAD}`, { spaceId: SPACE.caci, state: START_CALL });
  await waitFor(() => expect(voice.start).not.toBeNull());
  const start = voice.start!;
  await act(async () => {
    start.events.onConnect(start.conversationId);
    start.events.onMode("listening");
    for (const [role, text] of o.lines ?? []) start.events.onLine(role, text);
    if (o.task) {
      emitCall(start.callId, { type: "task", id: "t1", state: "running", title: "Check open invoices" });
      emitCall(start.callId, { type: "task", id: "t1", state: "done", title: "Check open invoices" });
    }
    await Promise.resolve();
  });
  await user().click(await screen.findByRole("button", { name: "Hang up" }));
  await waitFor(() => expect(app.router.state.location.pathname).toBe(`/chat/${THREAD}`));
  return { app, callId: start.callId };
}

beforeEach(() => {
  setCallsMock("on");
  setDictationMock("on");
});
afterEach(async () => {
  cleanup();
  setMockCallVoice(null);
  await new Promise((r) => setTimeout(r, 10));
});

describe("the call card in the chat", () => {
  it("is there after the hang-up: the header, a row per piece of work, the summary, the transcript folded away", async () => {
    await callAndHangUp({
      lines: [
        ["owner", "Can you check the open invoices?"],
        ["agent", "Yes, looking now."],
      ],
      task: true,
    });
    const card = await screen.findByTestId("call-card");
    expect(card).toHaveTextContent("Voice call");
    // One row per piece of work, opening its work.
    const [task] = within(card).getAllByTestId("call-task");
    expect(task).toHaveTextContent("Check open invoices");
    expect(task).toHaveTextContent("Done");
    expect(task!.querySelector("a")!.getAttribute("href")).toMatch(new RegExp(`^/chat/${THREAD}/work/`));
    // The summary the agent reads, as plain text, before the folded transcript.
    const summary = within(card).getByTestId("call-card-summary");
    expect(summary).toHaveTextContent('The owner asked: "Can you check the open invoices?"');
    expect(summary).toHaveTextContent("Check open invoices (done)");
    expect(summary.compareDocumentPosition(within(card).getByRole("button", { name: /Show transcript/ }))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    // Folded: no lines until it is opened.
    expect(within(card).queryByTestId("call-log")).toBeNull();
    expect(within(card).getByTestId("call-card-carried")).toHaveTextContent(
      `${NAME} will read this summary with your next message`,
    );
    await user().click(within(card).getByRole("button", { name: /Show transcript/ }));
    const log = await within(card).findByTestId("call-log");
    const lines = within(log).getAllByRole("listitem");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toHaveTextContent("You");
    expect(lines[0]).toHaveTextContent("Can you check the open invoices?");
    expect(lines[1]).toHaveTextContent(NAME);
    expect(lines[1]).toHaveTextContent("Yes, looking now.");
    expect(lines[0]!.querySelector("time")).not.toBeNull();
  });

  it("says the agent has read it once the owner's next message went", async () => {
    await callAndHangUp({ lines: [["owner", "Remember the dentist"]] });
    const card = await screen.findByTestId("call-card");
    expect(within(card).getByTestId("call-card-carried")).toHaveTextContent("will read this summary");
    await say(user(), "And the car wash");
    await waitFor(() =>
      expect(within(screen.getByTestId("call-card")).getByTestId("call-card-carried")).toHaveTextContent(
        `${NAME} has read this summary`,
      ),
    );
  });

  it("the work started in a call is not a top-level session, like the API", async () => {
    const { app, callId } = await callAndHangUp({ lines: [["owner", "Check the invoices"]], task: true });
    await screen.findByTestId("call-card");
    const res = await app.server.fetch("/api/sessions", { headers: { "x-space-id": SPACE.caci } });
    const { items } = (await res.json()) as { items: { parentSessionId: string | null }[] };
    expect(items.length).toBeGreaterThan(0);
    expect(items.some((s) => s.parentSessionId === callId)).toBe(false);
  });

  it("a call nobody spoke in leaves nothing in the chat", async () => {
    await callAndHangUp();
    await screen.findByTestId("composer");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.queryByTestId("call-card")).toBeNull();
  });
});

describe("the Calls list", () => {
  it("is in the chat's menu, lists the call, opens it, and deletes it; the chat's card then says so", async () => {
    const { app } = await callAndHangUp({
      lines: [
        ["owner", "Plan the week with me"],
        ["agent", "Three things."],
      ],
      task: true,
    });
    await screen.findByTestId("call-card");
    // The chat's menu leads to the calls with this agent.
    await user().click(screen.getAllByRole("button", { name: "Chat options" })[0]!);
    await user().click(await screen.findByRole("menuitem", { name: `Calls with ${NAME}` }));
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/chats/${AGENT.caciShop}/calls`));
    const row = await screen.findByTestId("call-row");
    expect(row).toHaveTextContent("Plan the week with me");
    expect(row).toHaveTextContent("1 piece of work");

    // The row is a list item; its button opens the call.
    await user().click(within(row).getByRole("button"));
    await screen.findByText("Work started in the call");
    expect(screen.getByTestId("call-task")).toHaveTextContent("Check open invoices");
    expect(within(screen.getByTestId("call-log")).getAllByRole("listitem")).toHaveLength(2);

    await user().click(screen.getByTestId("delete-call"));
    const dialog = await screen.findByRole("dialog", { name: "Delete this call?" });
    await user().click(within(dialog).getByRole("button", { name: "Delete call" }));
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/chats/${AGENT.caciShop}/calls`));
    await screen.findByText("No calls yet");

    await act(async () => {
      await app.router.navigate(`/chat/${THREAD}`);
    });
    const card = await screen.findByTestId("call-card");
    await waitFor(() => expect(within(card).getByTestId("call-card-carried")).toHaveTextContent("This call was deleted."));
    expect(within(card).getByTestId("call-task").querySelector("a")).toBeNull();
  });
});
