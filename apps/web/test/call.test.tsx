// The call screen (issue #64, voice calls plan §8) on the mock, with a fake call voice put in
// through `setMockCallVoice`: the chat's Call button, the start and its refusals, the character's
// state, the transcript sticking to the bottom, the screen tools' cards, mute (the microphone and
// the agent's voice), the hang-up (the button, closing the tab) and each way a call stops. The call
// going on away from its screen is `call-anywhere.test.tsx`. No network, no microphone.
import {
  registerStyle,
  silhouetteSpecForSeed,
  type CharacterHandle,
  type CharacterState,
  type CharacterStyle,
} from "@polvo/character";
import type { CallAgent } from "@polvo/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { spaceKey } from "../src/api/queryClient";
import { CallVoiceError } from "../src/api/calls";
import {
  askMockCallApproval,
  delegateInMockCallTask,
  emitCall,
  finishMockCallTask,
  finishMockDelegation,
  MOCK_DELEGATION_TASK,
  setCallsMock,
  setDictationMock,
  setMockCallVoice,
  startMockCallTask,
  stopMockCallTask,
} from "../src/mock/domains/calls";
import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { CallCharacter } from "../src/routes/call/CallCharacter";
import {
  characterStateOf,
  screenTools,
  START_CALL,
  statusOf,
  EMPTY_DECK,
  type Deck,
} from "../src/routes/call/state";
import { STICK_PX, Transcript, type CallLine } from "../src/routes/call/Transcript";
import { DELEGATE_SEEN_MS } from "../src/routes/call/useDelegates";
import { CALL_PATH, THREAD, connect, ends, fakeVoice, openCall, sent } from "./call-helpers";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";

const status = () => screen.getByTestId("call-status").textContent;
/** The chat has what the Call button is decided from: the dictation answer and the agents. */
async function chatLoaded(app: ReturnType<typeof renderApp>) {
  await waitFor(() => {
    expect(app.queryClient.getQueryData(spaceKey(SPACE.cobu, "dictation"))).toBeDefined();
    expect(app.queryClient.getQueryData(spaceKey(SPACE.cobu, "agents"))).toBeDefined();
  });
  // One more turn for the header to draw from them.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
}

beforeEach(() => {
  setCallsMock("on");
  setDictationMock("on");
});
afterEach(async () => {
  // Unmount now and let the screen's hang-up (a tick after unmount) go out, so no call of this
  // test is still followed when the next one starts.
  cleanup();
  await new Promise((r) => setTimeout(r, 10));
  setMockCallVoice(null);
  setCallsMock("on");
  setDictationMock("on");
  vi.restoreAllMocks();
});

describe("the chat's Call button", () => {
  it("is there while calls are on, and opens the call with the chat it came from", async () => {
    const voice = fakeVoice();
    const app = renderApp(`/chat/${THREAD}`, { spaceId: SPACE.cobu });
    const button = await screen.findByTestId("call-button");
    expect(button).toHaveAccessibleName("Call Shop Assistant");
    await user().click(button);
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/call/${AGENT.cobuShop}`));
    expect(app.router.state.location.search).toBe(`?thread=${THREAD}`);
    await waitFor(() => expect(voice.start).not.toBeNull());
  });

  // The real button, not the START_CALL state put in by hand: a button that lost the state would
  // open the screen and never start a call.
  it("pressed in the chat's header, starts the call on the server and the call screen follows it", async () => {
    const voice = fakeVoice();
    const app = renderApp(`/chat/${THREAD}`, { spaceId: SPACE.cobu });
    const requests = vi.spyOn(app.server, "fetch");
    await user().click(await screen.findByTestId("call-button"));
    await waitFor(() => expect(voice.start).not.toBeNull());
    expect(voice.start).toMatchObject({ token: "mock-conversation-token" });
    expect(sent(requests, "POST", "/calls").filter(([url]) => /\/calls(\?|$)/.test(String(url)))).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1, name: "Call with Shop Assistant" })).toBeInTheDocument();
    expect(status()).toBe("Connecting");
    await connect(voice);
    // The press is taken off the history entry: nothing starts a second call.
    expect(app.router.state.location.state).toBeNull();
    expect(voice.joins).toBe(1);
  });

  it("pressed, the call starts without \"No call going\" showing for a frame first", async () => {
    const voice = fakeVoice();
    renderApp(`/chat/${THREAD}`, { spaceId: SPACE.cobu });
    const button = await screen.findByTestId("call-button");
    let flashed = false;
    const seen = new MutationObserver(() => {
      if (document.body.textContent?.includes("No call going")) flashed = true;
    });
    seen.observe(document.body, { childList: true, subtree: true, characterData: true });
    await user().click(button);
    await waitFor(() => expect(voice.start).not.toBeNull());
    seen.disconnect();
    expect(flashed).toBe(false);
  });

  it("is not there while calls are off, or while the plugin cannot be reached", async () => {
    setCallsMock("off");
    const off = renderApp(`/chat/${THREAD}`, { spaceId: SPACE.cobu });
    await chatLoaded(off);
    expect(screen.queryByTestId("call-button")).toBeNull();
    off.unmount();

    setCallsMock("on");
    setDictationMock("off");
    await chatLoaded(renderApp(`/chat/${THREAD}`, { spaceId: SPACE.cobu }));
    expect(screen.queryByTestId("call-button")).toBeNull();
  });

  it("is not there for an agent that only takes work from other agents", async () => {
    await chatLoaded(renderApp(`/chat/${threadOf(AGENT.cobuStock)}`, { spaceId: SPACE.cobu }));
    expect(screen.queryByTestId("call-button")).toBeNull();
  });
});

describe("starting a call", () => {
  it("starts on the server, joins the voice with its token and says Connecting until connected", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    expect(voice.start).toMatchObject({ token: "mock-conversation-token" });
    expect(Object.keys(voice.start!.clientTools).sort()).toEqual([
      "close_card",
      "show_page",
      "show_sources",
    ]);
    expect(status()).toBe("Connecting");
    expect(
      screen.getByRole("heading", { level: 1, name: "Call with Shop Assistant" }),
    ).toBeInTheDocument();
    await connect(voice);
    expect(ends(app)).toEqual([]);
  });

  it("refused: the space has its calls going, in plain words, with a way back and a way to call again", async () => {
    setCallsMock("busy");
    const app = renderApp(CALL_PATH, { spaceId: SPACE.cobu, state: START_CALL });
    const over = await screen.findByTestId("call-over");
    expect(over.dataset.problem).toBe("refused");
    expect(over).toHaveTextContent(/already has 2 calls going/);
    expect(within(over).getByRole("button", { name: "Call again" })).toBeInTheDocument();
    await user().click(within(over).getByRole("button", { name: "Back to the chat" }));
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/chat/${THREAD}`));
  });

  it("refused: a paused agent, without Call again", async () => {
    fakeVoice();
    renderApp(`/call/${AGENT.mavuRelease}`, { spaceId: SPACE.mavu, state: START_CALL });
    const over = await screen.findByTestId("call-over");
    expect(over).toHaveTextContent(/Release Manager is paused/);
    expect(within(over).queryByRole("button", { name: "Call again" })).toBeNull();
    expect(within(over).getByRole("button", { name: "Back to the chat" })).toBeInTheDocument();
  });

  it("refused: calls off", async () => {
    fakeVoice();
    setCallsMock("off");
    renderApp(CALL_PATH, { spaceId: SPACE.cobu, state: START_CALL });
    const over = await screen.findByTestId("call-over");
    expect(over.dataset.problem).toBe("refused");
    expect(over).toHaveTextContent(/Calls are off/);
  });

  it("the token failed: says so, and calling again starts a new call", async () => {
    setCallsMock("token_error");
    const voice = fakeVoice();
    renderApp(CALL_PATH, { spaceId: SPACE.cobu, state: START_CALL });
    const over = await screen.findByTestId("call-over");
    expect(over.dataset.problem).toBe("start_failed");
    expect(over).toHaveTextContent("The call did not start");
    expect(over).toHaveTextContent(/ElevenLabs could not start the call/);
    expect(voice.start).toBeNull();

    setCallsMock("on");
    await user().click(within(over).getByRole("button", { name: "Call again" }));
    await waitFor(() => expect(voice.start).not.toBeNull());
    expect(screen.queryByTestId("call-over")).toBeNull();
  });

  it("the microphone refused: says how to allow it, and hangs the call up on the server", async () => {
    const voice = fakeVoice({
      fail: new CallVoiceError("mic_denied", "The browser refused the microphone."),
    });
    const app = await openCall(voice);
    const over = await screen.findByTestId("call-over");
    expect(over.dataset.problem).toBe("mic_denied");
    expect(over).toHaveTextContent("The microphone is blocked");
    await waitFor(() => expect(ends(app)).toHaveLength(1));
  });
});

describe("during a call", () => {
  it("shows the lines as they come, with who said them", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    act(() => {
      voice.start!.events.onLine("owner", "What is on today?");
      voice.start!.events.onLine("agent", "Two orders to ship.");
    });
    const lines = screen.getAllByTestId("call-line");
    expect(lines.map((l) => l.textContent)).toEqual([
      "YouWhat is on today?",
      "Shop AssistantTwo orders to ship.",
    ]);
    expect(screen.getByRole("log", { name: "Transcript" })).toBeInTheDocument();
  });

  it("thinking, speaking and listening move the status line and the character", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    const character = () => screen.getByTestId("call-character").dataset.state;
    expect(character()).toBe("listening");
    act(() => emitCall(voice.start!.callId, { type: "thinking" }));
    await waitFor(() => expect(status()).toBe("Thinking"));
    expect(character()).toBe("thinking");
    act(() => voice.start!.events.onMode("speaking"));
    expect(status()).toBe("Speaking");
    expect(character()).toBe("talking");
    act(() => voice.start!.events.onMode("listening"));
    expect(status()).toBe("Listening");
  });

  it("background work shows as the agent's own row with its state, and a finished one lets a quiet agent say so", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    act(() =>
      emitCall(voice.start!.callId, {
        type: "task",
        id: "t1",
        state: "running",
        title: "Check invoices",
      }),
    );
    const task = await screen.findByTestId("call-handoff");
    // The agent on the call, its face, its name and the work's title: no strip over it.
    expect(task.dataset.state).toBe("working");
    expect(task.querySelector(".polvo-agent-avatar")).not.toBeNull();
    expect(task).toHaveTextContent("Shop AssistantCheck invoices");
    expect(within(task).getByRole("group")).toHaveAccessibleName("Shop Assistant, Working: Check invoices.");
    // Nothing to open: the call's task does not say which session its run is in.
    expect(within(task).queryByRole("button")).toBeNull();
    expect(screen.queryByRole("list", { name: "Work in the background" })).toBeNull();
    expect(document.querySelector(".call-handoffs, .call-task")).toBeNull();
    expect(voice.nudges).toBe(0);
    act(() =>
      emitCall(voice.start!.callId, {
        type: "task",
        id: "t1",
        state: "done",
        title: "Check invoices",
      }),
    );
    await waitFor(() => expect(screen.getByTestId("call-handoff").dataset.state).toBe("done"));
    expect(screen.getByTestId("call-handoff")).toHaveTextContent("Shop AssistantCheck invoices");
    expect(voice.nudges).toBe(1);
  });

  it("work the agent stopped shows as stopped on its row, and is not news for a quiet agent", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    const callId = voice.start!.callId;
    let run = "";
    act(() => {
      run = startMockCallTask(callId, "Draft the newsletter")!;
    });
    await waitFor(() => expect(screen.getByTestId("call-handoff").dataset.state).toBe("working"));
    act(() => stopMockCallTask(callId, run, "Draft the newsletter"));
    await waitFor(() => expect(screen.getByTestId("call-handoff").dataset.state).toBe("stopped"));
    const row = screen.getByTestId("call-handoff");
    expect(row).toHaveTextContent("Shop AssistantStopped before it finished.");
    expect(within(row).getByRole("group")).toHaveAccessibleName("Shop Assistant, Stopped: Stopped before it finished.");
    expect(voice.nudges).toBe(0);
  });

  it("the screen tools open cards, tabs between them, and close them", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    const tools = voice.start!.clientTools;
    let answer = "";
    act(() => {
      answer = tools.show_page!({ title: "Plan", markdown: "# Plan\n\n- **Ship** the orders" });
    });
    expect(answer).toBe('"Plan" is on the owner\'s screen.');
    const card = screen.getByTestId("call-card");
    expect(within(card).getByText("Ship").tagName).toBe("STRONG");

    act(() => {
      answer = tools.show_sources!({
        title: "Links",
        sources: [
          { title: "Orders", url: "https://example.com/orders", note: "Two today." },
          { title: "Bad", url: "javascript:alert(1)" },
        ],
      });
    });
    expect(answer).toBe("1 link is on the owner's screen.");
    expect(screen.getByRole("tab", { name: "Links" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("link", { name: "Orders" })).toHaveAttribute(
      "href",
      "https://example.com/orders",
    );
    expect(screen.queryByText("Bad")).toBeNull();

    // One URL listed twice: both rows show (their keys are apart).
    act(() => {
      tools.show_sources!({
        title: "Twice",
        sources: [
          { title: "Same A", url: "https://example.com/same" },
          { title: "Same B", url: "https://example.com/same" },
        ],
      });
    });
    expect(screen.getByRole("link", { name: "Same A" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Same B" })).toBeInTheDocument();
    await user().click(screen.getByRole("button", { name: "Close Twice" }));

    await user().click(screen.getByRole("tab", { name: "Plan" }));
    expect(screen.getByRole("tab", { name: "Plan" })).toHaveAttribute("aria-selected", "true");

    act(() => {
      answer = tools.close_card!({ which: "front" });
    });
    expect(answer).toBe('Closed "Plan".');
    expect(screen.getAllByTestId("call-card")).toHaveLength(1);
    expect(screen.queryByRole("tab")).toBeNull();

    await user().click(screen.getByRole("button", { name: "Close Links" }));
    expect(screen.queryByTestId("call-card")).toBeNull();

    act(() => {
      tools.show_page!({ title: "A", markdown: "a" });
      tools.show_page!({ title: "B", markdown: "b" });
    });
    await user().click(screen.getByRole("button", { name: "Close all" }));
    expect(screen.queryByTestId("call-card")).toBeNull();
    expect(tools.close_card!({ which: "all" })).toBe("Nothing was on screen.");
  });

  it("mute: the microphone off, the button pressed and the status says Muted; unmute puts it back", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    const mute = screen.getByRole("button", { name: "Mute your microphone" });
    expect(mute).toHaveAttribute("aria-pressed", "false");
    await user().click(mute);
    expect(voice.muted).toEqual([true]);
    // One label; only aria-pressed says it is on.
    const unmute = screen.getByRole("button", { name: "Mute your microphone" });
    expect(unmute).toBe(mute);
    expect(unmute).toHaveAttribute("aria-pressed", "true");
    expect(status()).toBe("Muted");
    expect(screen.getByTestId("call-character").dataset.state).toBe("idle");
    await user().click(unmute);
    expect(voice.muted).toEqual([true, false]);
    expect(status()).toBe("Listening");
  });

  it("the agent's voice: silenced in the page only, the call goes on and its words keep coming as captions", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    const mute = screen.getByRole("button", { name: "Mute Shop Assistant's voice" });
    expect(mute).toHaveAttribute("aria-pressed", "false");
    await user().click(mute);
    expect(voice.volumes).toEqual([0]);
    const unmute = screen.getByRole("button", { name: "Mute Shop Assistant's voice" });
    expect(unmute).toBe(mute);
    expect(unmute).toHaveAttribute("aria-pressed", "true");
    // The microphone is not touched, and the call goes on: no hang-up, the voice not left.
    expect(voice.muted).toEqual([]);
    expect(voice.ended).toBe(0);
    expect(ends(app)).toEqual([]);
    // Turns still happen: the status says Speaking, the lines come, the newest agent line is set larger.
    act(() => {
      voice.start!.events.onLine("owner", "What is next?");
      voice.start!.events.onMode("speaking");
      voice.start!.events.onLine("agent", "The report, then the pull requests.");
    });
    expect(status()).toBe("Speaking");
    const transcript = screen.getByTestId("call-transcript");
    expect(transcript.dataset.captions).toBe("true");
    const lines = within(transcript).getAllByTestId("call-line");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toHaveClass("call-line--latest");
    expect(lines[0]).not.toHaveClass("call-line--latest");
    act(() => voice.start!.events.onLine("agent", "Shall I start?"));
    const after = within(transcript).getAllByTestId("call-line");
    expect(after[2]).toHaveClass("call-line--latest");
    expect(after[1]).not.toHaveClass("call-line--latest");

    await user().click(unmute);
    expect(voice.volumes).toEqual([0, 1]);
    expect(transcript.dataset.captions).toBeUndefined();
    expect(transcript.querySelector(".call-line--latest")).toBeNull();
    expect(voice.ended).toBe(0);
  });

  it("the agent's voice silenced before the voice joins is silenced once it does", async () => {
    const voice = fakeVoice();
    const gate: { open?: () => void } = {};
    // Hold the voice back until the test lets it join.
    setMockCallVoice((start) => {
      voice.start = start;
      return new Promise((resolve) => {
        gate.open = () =>
          resolve({
            setMuted: (m) => voice.muted.push(m),
            setVolume: (n) => voice.volumes.push(n),
            level: () => 0,
            nudge: () => undefined,
            end: () => {
              voice.ended += 1;
            },
          });
      });
    });
    await openCall(voice);
    const mute = () => screen.getByRole("button", { name: "Mute Shop Assistant's voice" });
    await waitFor(() => expect(mute()).toBeEnabled());
    await user().click(mute());
    expect(voice.volumes).toEqual([]);
    await act(async () => {
      gate.open?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(voice.volumes).toEqual([0]));
  });

  it("mute and hang-up are reachable from the keyboard; Escape does not hang up", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    const controls = screen.getByRole("group", { name: "Call controls" });
    const buttons = within(controls).getAllByRole("button");
    expect(buttons.map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual([
      "Mute your microphone",
      "Mute Shop Assistant's voice",
      "Hang up",
    ]);
    for (const b of buttons) expect(b).not.toHaveAttribute("tabindex", "-1");
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.keyDown(buttons[2]!, { key: "Escape" });
    await new Promise((r) => setTimeout(r, 20));
    expect(ends(app)).toEqual([]);
    expect(voice.ended).toBe(0);
    expect(status()).toBe("Listening");
  });
});

describe("the layout", () => {
  const live = () => screen.getByTestId("call-live");
  const controls = () => screen.getByRole("group", { name: "Call controls" });

  it("the controls sit in the screen's pinned footer, outside the call area, and stay there when a card opens", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    const footer = controls().closest(".polvo-screen__footer");
    expect(footer).not.toBeNull();
    expect(live()).not.toContainElement(controls());
    expect(live().closest(".call-screen")).toHaveClass("call-screen--live");
    expect(live().dataset.panel).toBe("closed");

    act(() => {
      voice.start!.clientTools.show_page!({ title: "Plan", markdown: "# Plan" });
    });
    expect(live().dataset.panel).toBe("open");
    expect(controls().closest(".polvo-screen__footer")).toBe(footer);

    act(() => {
      voice.start!.clientTools.close_card!({ which: "all" });
    });
    expect(live().dataset.panel).toBe("closed");
  });

  it("the character and its status are the stage; tasks and approvals live with the transcript, not between", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    act(() =>
      emitCall(voice.start!.callId, {
        type: "task",
        id: "t1",
        state: "running",
        title: "Check invoices",
      }),
    );
    const stage = screen.getByTestId("call-stage");
    expect(within(stage).getByTestId("call-character")).toBeInTheDocument();
    expect(within(stage).getByTestId("call-status")).toBeInTheDocument();
    const notes = await screen.findByTestId("call-notes");
    expect(within(notes).getByTestId("call-handoff")).toBeInTheDocument();
    expect(stage).not.toContainElement(screen.getByTestId("call-handoff"));
    // Order in the call area: the stage, the notes, then the transcript.
    const layout = live().firstElementChild!;
    const parts = [...layout.children].map(
      (c) => (c as HTMLElement).dataset.testid ?? c.getAttribute("role"),
    );
    expect(parts).toEqual(["call-stage", "call-notes", "call-transcript"]);
  });

  it("is an ordinary page again once the call is over", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    act(() => voice.start!.events.onDisconnect("agent"));
    const over = await screen.findByTestId("call-over");
    expect(over.closest(".call-screen")).not.toHaveClass("call-screen--live");
    expect(screen.queryByRole("group", { name: "Call controls" })).toBeNull();
  });
});

describe("an approval from work handed off", () => {
  it("shows the app's approval card, lets a quiet agent say so, and is answered through the approval routes", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    let id: string | null = null;
    act(() => {
      id = askMockCallApproval(voice.start!.callId);
    });
    expect(id).not.toBeNull();
    const card = await screen.findByTestId("approval-card");
    expect(card).toHaveTextContent("Needs your OK");
    expect(card).toHaveTextContent("Send an email");
    expect(card).toHaveTextContent(
      "Send the overdue reminder for invoice 1042 to billing@example.com.",
    );
    expect(within(screen.getByTestId("call-notes")).getByTestId("approval-card")).toBe(card);
    // No mascot on a consent surface.
    expect(card.querySelector(".polvo-agent-avatar, [data-testid='call-character']")).toBeNull();
    // The agent was quiet: it is nudged to say something waits on the owner.
    expect(voice.nudges).toBe(1);
    // A tool's approval offers "Always allow" too.
    expect(within(card).getByRole("button", { name: "Always allow" })).toBeInTheDocument();

    await user().click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() =>
      expect(screen.getByTestId("approval-card")).toHaveTextContent("You said yes"),
    );
    expect(sent(app.requests, "POST", `/approvals/${id}/decision`)).toHaveLength(1);
  });

  it("an approval another agent asks for (one the hand-off delegated to) names that agent in \"Always allow\"", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    let id = "";
    act(() => {
      id = askMockCallApproval(voice.start!.callId)!;
      emitCall(voice.start!.callId, { type: "approval", id, title: "Send an email", waiting: true, agent: "Pixel" });
    });
    const card = await screen.findByTestId("approval-card");
    expect(within(card).getByRole("button", { name: "Always allow" })).toHaveAttribute(
      "title",
      "Allow it, and let Pixel do this again without asking",
    );
  });

  it("an approval the server says is settled is read again and shows how it ended", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    act(() => {
      voice.start!.events.onMode("speaking");
    });
    let id = "";
    act(() => {
      id = askMockCallApproval(voice.start!.callId)!;
    });
    await screen.findByTestId("approval-card");
    // Speaking: no nudge.
    expect(voice.nudges).toBe(0);
    act(() =>
      emitCall(voice.start!.callId, {
        type: "approval",
        id,
        title: "Send an email",
        waiting: false,
      }),
    );
    // The mock still has it pending (nobody answered): the card stays as it is.
    expect(screen.getByTestId("approval-card")).toHaveTextContent("Needs your OK");
  });
});

describe("who the call's work was handed on to", () => {
  const rows = () => screen.queryAllByTestId("call-delegate");
  const asides = () => screen.queryAllByTestId("call-transcript-helper");
  const toggle = (row: HTMLElement) => within(row).getAllByRole("button")[0]!;

  it("one closed row per delegate under its hand-off: its face, its name and its last action", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    const callId = voice.start!.callId;
    let run = "";
    act(() => {
      run = startMockCallTask(callId, "Check open invoices")!;
    });
    await screen.findByTestId("call-handoff");
    // Running work handed on to nobody: no rows.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(rows()).toEqual([]);

    act(() => {
      delegateInMockCallTask(callId, run, MOCK_DELEGATION_TASK, AGENT.cobuStock);
    });
    await waitFor(() => expect(rows()).toHaveLength(1));
    const [row] = rows();
    expect(row!.dataset.state).toBe("working");
    expect(row!.querySelector(".polvo-agent-avatar")).not.toBeNull();
    expect(row).toHaveTextContent("Stock Checker");
    // Closed: no run, no message; the toggle says whose work and how it goes.
    expect(within(row!).queryByRole("region")).toBeNull();
    expect(row).not.toHaveTextContent(MOCK_DELEGATION_TASK.split("\n")[0]!);
    expect(toggle(row!)).toHaveAttribute("aria-expanded", "false");
    // Its last action, from the helper's own run (the mock plays it at once in tests).
    await waitFor(() => expect(row).toHaveTextContent("Comparing what they say"));
    expect(toggle(row!)).toHaveAccessibleName("Stock Checker, Working: Comparing what they say. Its work");
    // Its row in the transcript is named apart from it.
    const [aside] = asides();
    await waitFor(() => expect(aside).toHaveTextContent("Comparing what they say"));
    expect(toggle(aside!)).toHaveAccessibleName(
      "Stock Checker, Working: Comparing what they say. Its work, in the transcript",
    );
    // One working row for one piece of work: the hand-off's own row steps aside while it waits.
    expect(screen.queryByTestId("call-handoff")).toBeNull();
    // Flat: the row's item holds no list, and its list sits in no item.
    const item = row!.closest("li")!;
    expect(item.querySelector("ul, ol")).toBeNull();
    expect(item.parentElement!.closest("li")).toBeNull();
  });

  it("finished rows stay, marked done or failed, after the hand-off is done", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    const callId = voice.start!.callId;
    let run = "";
    let stock = "";
    let mail = "";
    act(() => {
      run = startMockCallTask(callId, "Check open invoices")!;
      stock = delegateInMockCallTask(callId, run, MOCK_DELEGATION_TASK, AGENT.cobuStock)!;
      mail = delegateInMockCallTask(callId, run, "Count the unread mail.", AGENT.cobuStock, true)!;
    });
    await waitFor(() => expect(rows()).toHaveLength(2));
    act(() => {
      finishMockDelegation(callId, run, stock);
      finishMockDelegation(callId, run, mail, "failed");
    });
    await waitFor(() => expect(rows().map((r) => r.dataset.state)).toEqual(["done", "failed"]));
    expect(rows()[0]).toHaveTextContent("Done.");
    expect(rows()[1]).toHaveTextContent("Couldn't finish.");
    expect(toggle(rows()[1]!)).toHaveAccessibleName(/^Stock Checker, Didn't work: Couldn't finish\./);

    // None of its delegates works any more: the hand-off's own row is back, first, at the same level.
    const handOff = await screen.findByTestId("call-handoff");
    expect(handOff).toHaveTextContent("Shop Assistant");
    const list = screen.getByRole("list", { name: "At work" });
    expect([...list.children].map((li) => li.firstElementChild!.getAttribute("data-testid"))).toEqual([
      "call-handoff",
      "call-delegate",
      "call-delegate",
    ]);

    act(() => finishMockCallTask(callId, run, "Check open invoices"));
    await waitFor(() => expect(screen.getByTestId("call-handoff").dataset.state).toBe("done"));
    expect(screen.getByTestId("call-handoff")).toHaveTextContent("Check open invoices");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(rows().map((r) => r.dataset.state)).toEqual(["done", "failed"]);
  });

  it("a delegate still open when its hand-off's run ends shows as stopped, not working", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    const callId = voice.start!.callId;
    let run = "";
    act(() => {
      run = startMockCallTask(callId, "Check open invoices")!;
    });
    act(() => {
      delegateInMockCallTask(callId, run, "Count the unread mail.", AGENT.cobuStock);
    });
    await waitFor(() => expect(rows()).toHaveLength(1));
    act(() => finishMockCallTask(callId, run, "Check open invoices"));
    await waitFor(() => expect(rows()[0]!.dataset.state).toBe("stopped"));
    expect(rows()[0]).toHaveTextContent("Stopped before it finished.");
  });

  it("opens to the helper's whole run, task first, with a way to its own screen; closes again", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    const callId = voice.start!.callId;
    act(() => {
      const run = startMockCallTask(callId, "Check open invoices")!;
      delegateInMockCallTask(callId, run, MOCK_DELEGATION_TASK, AGENT.cobuStock);
      delegateInMockCallTask(callId, run, "Count the unread mail.", AGENT.cobuStock);
    });
    await waitFor(() => expect(rows()).toHaveLength(2));
    const [first, second] = rows();
    // Closed, its line is cut to one line; open, it shows whole (jsdom lays nothing out: the mark).
    const words = () => first!.querySelector(".helper-row__words")!;
    expect(words()).not.toHaveAttribute("data-full");
    await user().click(toggle(first!));
    expect(toggle(first!)).toHaveAttribute("aria-expanded", "true");
    expect(words()).toHaveAttribute("data-full");
    const work = within(first!).getByRole("region", { name: "Stock Checker's work" });
    expect(work).toHaveClass("polvo-scroll", "helper-row__work");
    // The task as it was handed over, then the helper's work.
    const [task] = await within(work).findAllByTestId("message");
    expect(task).toHaveTextContent(MOCK_DELEGATION_TASK.split("\n")[0]!);
    expect((await within(work).findAllByText(/Three sources found/)).length).toBeGreaterThan(0);
    expect(within(first!).getByRole("link", { name: "Open" })).toHaveAttribute(
      "href",
      expect.stringMatching(new RegExp(`^/chat/${THREAD}/work/`)),
    );
    // Read-only: nothing to answer in there.
    expect(within(work).queryByRole("textbox")).toBeNull();
    // The other row stays closed.
    expect(within(second!).queryByRole("region")).toBeNull();

    await user().click(toggle(first!));
    expect(within(first!).queryByRole("region")).toBeNull();
    expect(words()).not.toHaveAttribute("data-full");
  });

  it("a finished row leaves the live area after a minute on screen, not while open; the transcript keeps it", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    const callId = voice.start!.callId;
    let run = "";
    let stock = "";
    let mail = "";
    act(() => voice.start!.events.onLine("owner", "Check the invoices."));
    act(() => {
      run = startMockCallTask(callId, "Check open invoices")!;
      stock = delegateInMockCallTask(callId, run, MOCK_DELEGATION_TASK, AGENT.cobuStock)!;
      mail = delegateInMockCallTask(callId, run, "Count the unread mail.", AGENT.cobuStock)!;
    });
    await waitFor(() => expect(rows()).toHaveLength(2));
    act(() => voice.start!.events.onLine("agent", "On it."));
    // In the transcript too, where they started: after the owner's line, before the agent's.
    await waitFor(() => expect(asides()).toHaveLength(2));
    const transcript = screen.getByTestId("call-transcript");
    const order = [...transcript.querySelectorAll("[data-testid=call-line], [data-testid=call-transcript-helper]")];
    expect(order.map((el) => el.getAttribute("data-testid"))).toEqual([
      "call-line",
      "call-transcript-helper",
      "call-transcript-helper",
      "call-line",
    ]);
    // Not a line anybody said, and not read out as it changes. The hand-off's own row is not in it.
    expect(within(transcript).getAllByTestId("call-line")).toHaveLength(2);
    expect(within(transcript).getAllByRole("listitem")).toHaveLength(4);
    expect(within(transcript).queryByTestId("call-handoff")).toBeNull();
    expect(asides()[0]!.closest("li")).toHaveAttribute("aria-live", "off");

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      act(() => {
        finishMockDelegation(callId, run, stock);
        finishMockDelegation(callId, run, mail);
      });
      await waitFor(() => expect(rows().map((r) => r.dataset.state)).toEqual(["done", "done"]));
      // The second one is opened: it stays while open.
      fireEvent.click(toggle(rows()[1]!));
      act(() => {
        vi.advanceTimersByTime(DELEGATE_SEEN_MS - 1_000);
      });
      expect(rows()).toHaveLength(2);
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(rows()).toHaveLength(1);
      expect(rows()[0]).toHaveAttribute("data-open");
      // Closed and left: it goes.
      fireEvent.click(toggle(rows()[0]!));
      expect(rows()).toEqual([]);
      // The transcript keeps both, as they ended.
      expect(asides().map((a) => a.dataset.state)).toEqual(["done", "done"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("nothing about a delegate reaches the server from the call screen", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    const callId = voice.start!.callId;
    act(() => {
      const run = startMockCallTask(callId, "Check open invoices")!;
      delegateInMockCallTask(callId, run, MOCK_DELEGATION_TASK, AGENT.cobuStock);
    });
    await waitFor(() => expect(rows()).toHaveLength(1));
    await user().click(screen.getByRole("button", { name: "Hang up" }));
    await waitFor(() => expect(ends(app)).toHaveLength(1));
    const bodies = (app.requests.mock.calls as [string, RequestInit | undefined][])
      .filter(([, init]) => (init?.method ?? "GET") !== "GET")
      .map(([url, init]) => `${url} ${typeof init?.body === "string" ? init.body : ""}`);
    for (const b of bodies) {
      expect(b).not.toContain(MOCK_DELEGATION_TASK.split("\n")[0]!);
      expect(b).not.toContain("Stock Checker");
    }
  });

  it("with two hand-offs, each one's rows follow its own in one flat list, oldest first", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    const callId = voice.start!.callId;
    let second = "";
    let shelves = "";
    act(() => {
      const first = startMockCallTask(callId, "Check open invoices")!;
      second = startMockCallTask(callId, "Count the stock")!;
      shelves = delegateInMockCallTask(callId, second, "Count the shelves.", AGENT.cobuStock)!;
      delegateInMockCallTask(callId, first, MOCK_DELEGATION_TASK, AGENT.cobuStock);
      delegateInMockCallTask(callId, first, "Count the unread mail.", AGENT.cobuStock);
    });
    await waitFor(() => expect(rows()).toHaveLength(3));
    const list = screen.getByRole("list", { name: "At work" });
    // Both hand-offs wait on their delegates: their own rows step aside.
    expect(screen.queryAllByTestId("call-handoff")).toEqual([]);
    expect(list.querySelector("li ul, li ol")).toBeNull();
    expect(rows()).toHaveLength(3);
    // The stock count's delegate finishes: its hand-off's row is back, in its place, before it.
    act(() => finishMockDelegation(callId, second, shelves));
    await waitFor(() => expect(screen.queryAllByTestId("call-handoff")).toHaveLength(1));
    expect(screen.getByTestId("call-handoff")).toHaveTextContent("Count the stock");
    expect([...list.children].map((li) => li.firstElementChild!.getAttribute("data-testid"))).toEqual([
      "call-delegate",
      "call-delegate",
      "call-handoff",
      "call-delegate",
    ]);
  });

  it("a hand-off handed on to nobody is one row, and leaves after a minute on screen once done", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    const callId = voice.start!.callId;
    act(() => voice.start!.events.onLine("owner", "Count the stock."));
    let run = "";
    act(() => {
      run = startMockCallTask(callId, "Count the stock")!;
    });
    const handOff = await screen.findByTestId("call-handoff");
    expect(handOff).toHaveTextContent("Shop AssistantCount the stock");
    expect(screen.getByRole("list", { name: "At work" }).children).toHaveLength(1);
    expect(rows()).toEqual([]);
    // Not an entry of the transcript.
    expect(within(screen.getByTestId("call-transcript")).getAllByRole("listitem")).toHaveLength(1);

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      act(() => finishMockCallTask(callId, run, "Count the stock"));
      await waitFor(() => expect(screen.getByTestId("call-handoff").dataset.state).toBe("done"));
      act(() => {
        vi.advanceTimersByTime(DELEGATE_SEEN_MS - 1_000);
      });
      expect(screen.getByTestId("call-handoff")).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(screen.queryByTestId("call-handoff")).toBeNull();
      // Nothing left at work and nothing waiting: no notes at all.
      expect(screen.queryByTestId("call-notes")).toBeNull();
      expect(within(screen.getByTestId("call-transcript")).getAllByRole("listitem")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("six rows on a phone: the notes scroll, the transcript keeps its place", async () => {
    const voice = fakeVoice();
    await openCall(voice, CALL_PATH, SPACE.cobu, "phone");
    await connect(voice);
    const callId = voice.start!.callId;
    act(() => {
      const run = startMockCallTask(callId, "Check open invoices")!;
      for (let i = 0; i < 6; i++) delegateInMockCallTask(callId, run, `Job ${i}.`, AGENT.cobuStock);
    });
    await waitFor(() => expect(rows()).toHaveLength(6));
    // jsdom lays nothing out: what holds is that every row is inside the notes' own scroll area,
    // which call.css caps (--call-notes-max), and the transcript is outside it.
    const notes = screen.getByTestId("call-notes");
    expect(notes).toHaveClass("polvo-scroll", "call-notes");
    for (const row of rows()) expect(notes).toContainElement(row);
    expect(notes).not.toContainElement(screen.getByTestId("call-transcript"));
  });

  it("a new call starts with no rows", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    let callId = voice.start!.callId;
    act(() => {
      const run = startMockCallTask(callId, "Check open invoices")!;
      delegateInMockCallTask(callId, run, "Count the unread mail.", AGENT.cobuStock);
    });
    await waitFor(() => expect(rows()).toHaveLength(1));

    act(() => voice.start!.events.onDisconnect("error", "ICE failed"));
    const over = await screen.findByTestId("call-over");
    voice.start = null;
    await user().click(within(over).getByRole("button", { name: "Call again" }));
    await waitFor(() => expect(voice.start).not.toBeNull());
    await connect(voice);
    callId = voice.start!.callId;
    act(() => {
      startMockCallTask(callId, "Count the stock");
    });
    await screen.findByTestId("call-handoff");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(rows()).toEqual([]);
    expect(asides()).toEqual([]);
  });
});

describe("the hand-offs' run feeds", () => {
  it("the hang-up closes every one of them", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    // Every run feed the screen opens, and whether it was closed.
    const feeds: { url: string; closed: boolean }[] = [];
    const open = app.server.openEventSource.bind(app.server);
    vi.spyOn(app.server, "openEventSource").mockImplementation((url) => {
      const source = open(url);
      if (!url.includes("/runs/")) return source;
      const feed = { url, closed: false };
      feeds.push(feed);
      const close = source.close.bind(source);
      source.close = () => {
        feed.closed = true;
        close();
      };
      return source;
    });
    await connect(voice);
    const callId = voice.start!.callId;
    const handOffs: string[] = [];
    act(() => {
      const first = startMockCallTask(callId, "Check open invoices")!;
      const second = startMockCallTask(callId, "Count the stock")!;
      handOffs.push(first, second);
      delegateInMockCallTask(callId, first, MOCK_DELEGATION_TASK, AGENT.cobuStock);
      delegateInMockCallTask(callId, second, "Count the unread mail.", AGENT.cobuStock);
    });
    await waitFor(() => expect(screen.queryAllByTestId("call-delegate")).toHaveLength(2));
    // One per running hand-off (the helpers' own runs are followed too, for their rows' line).
    const ofHandOffs = () => feeds.filter((f) => handOffs.some((id) => f.url.includes(id)));
    expect(ofHandOffs().filter((f) => !f.closed)).toHaveLength(2);

    await user().click(screen.getByRole("button", { name: "Hang up" }));
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/chat/${THREAD}`));
    expect(feeds.filter((f) => !f.closed)).toEqual([]);
  });

  it("a running delegate's own run is followed over one feed, though its row shows twice and is opened", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    const feeds: { url: string; closed: boolean }[] = [];
    const open = app.server.openEventSource.bind(app.server);
    vi.spyOn(app.server, "openEventSource").mockImplementation((url) => {
      const source = open(url);
      if (!url.includes("/runs/")) return source;
      const feed = { url, closed: false };
      feeds.push(feed);
      const close = source.close.bind(source);
      source.close = () => {
        feed.closed = true;
        close();
      };
      return source;
    });
    await connect(voice);
    const callId = voice.start!.callId;
    let handOff = "";
    act(() => {
      handOff = startMockCallTask(callId, "Check open invoices")!;
      delegateInMockCallTask(callId, handOff, MOCK_DELEGATION_TASK, AGENT.cobuStock);
    });
    // Closed in the live area and in the transcript: one feed on the helper's run.
    const live = await screen.findByTestId("call-delegate");
    await screen.findByTestId("call-transcript-helper");
    await waitFor(() => expect(live).toHaveTextContent("Comparing what they say"));
    const ofHelper = () => feeds.filter((f) => !f.url.includes(handOff));
    expect(ofHelper()).toHaveLength(1);
    // Opened: still that one feed.
    await user().click(within(live).getAllByRole("button")[0]!);
    await within(live).findAllByTestId("message");
    expect(ofHelper()).toHaveLength(1);
    const [helperFeed] = ofHelper();

    await user().click(screen.getByRole("button", { name: "Hang up" }));
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/chat/${THREAD}`));
    expect(helperFeed!.closed).toBe(true);
  });
});

describe("an approval waiting on the call screen", () => {
  const live = () => screen.getByTestId("call-live");

  it("while it waits the call area says so, and the card's details scroll inside it while its heading and buttons stay out of the scroll", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    expect(live().dataset.approval).toBeUndefined();
    let id = "";
    act(() => {
      id = askMockCallApproval(voice.start!.callId)!;
    });
    const card = await screen.findByTestId("approval-card");
    expect(live().dataset.approval).toBe("waiting");
    expect(screen.getByTestId("call-approval")).toContainElement(card);
    // The details are the card's own scroll region; the heading and the buttons are not in it.
    const details = within(card).getByRole("region", { name: "Details" });
    expect(details).toHaveClass("polvo-scroll");
    expect(details).toHaveTextContent("Send the overdue reminder for invoice 1042");
    expect(details).not.toContainElement(within(card).getByRole("heading"));
    expect(details).not.toContainElement(within(card).getByRole("button", { name: "Allow" }));
    expect(details).not.toContainElement(within(card).getByRole("button", { name: "Not now" }));

    // Settled on the server: nothing waits, the layout goes back.
    act(() =>
      emitCall(voice.start!.callId, { type: "approval", id, title: "Send an email", waiting: false }),
    );
    expect(live().dataset.approval).toBeUndefined();
  });

  it("several: the oldest is shown in full, the rest one line each that show in full on press", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    const ids: string[] = [];
    act(() => {
      for (let i = 0; i < 3; i++) ids.push(askMockCallApproval(voice.start!.callId)!);
    });
    act(() => {
      emitCall(voice.start!.callId, {
        type: "approval",
        id: ids[1]!,
        title: "Send the second email",
        waiting: true,
      });
      emitCall(voice.start!.callId, {
        type: "approval",
        id: ids[2]!,
        title: "Send the third email",
        waiting: true,
      });
    });
    await screen.findByTestId("approval-card");
    const notes = screen.getByTestId("call-notes");
    // One card in full, the oldest.
    expect(within(notes).getAllByTestId("approval-card")).toHaveLength(1);
    expect(screen.getByTestId("call-approval").dataset.id).toBe(ids[0]);
    const more = within(notes).getByRole("group", { name: "2 more need your OK" });
    expect(more).toHaveTextContent("2 more need your OK");
    expect(within(more).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Send the second email",
      "Send the third email",
    ]);

    // Pressed: that one in full, the oldest back to a line.
    await user().click(within(more).getByRole("button", { name: "Send the second email" }));
    await waitFor(() => expect(screen.getByTestId("call-approval").dataset.id).toBe(ids[1]));
    expect(within(notes).getAllByTestId("approval-card")).toHaveLength(1);
    const after = within(notes).getByRole("group", { name: "2 more need your OK" });
    expect(within(after).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Send an email",
      "Send the third email",
    ]);

    // The one in full is settled: the next waiting one takes its place, one line left.
    act(() =>
      emitCall(voice.start!.callId, {
        type: "approval",
        id: ids[1]!,
        title: "Send the second email",
        waiting: false,
      }),
    );
    expect(screen.getByTestId("call-approval").dataset.id).toBe(ids[0]);
    expect(within(notes).getByRole("group", { name: "1 more needs your OK" })).toHaveTextContent(
      "Send the third email",
    );
  });
});

describe("hanging up", () => {
  it("the button: leaves the voice, ends the call on the server and goes back to the chat", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    await user().click(screen.getByRole("button", { name: "Hang up" }));
    expect(voice.ended).toBe(1);
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/chat/${THREAD}`));
    const [end] = ends(app);
    expect(end![0]).toContain(`/calls/${voice.start!.callId}/end`);
  });


  it("closing the tab hangs up with a request that outlives the page", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    await waitFor(() => expect(ends(app)).toHaveLength(1));
    expect(ends(app)[0]![1]).toMatchObject({ keepalive: true });
  });
});

describe("when a call stops on its own", () => {
  it("the connection dropped", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    act(() => voice.start!.events.onLine("owner", "Hello?"));
    act(() => voice.start!.events.onDisconnect("error", "ICE failed"));
    const over = await screen.findByTestId("call-over");
    expect(over.dataset.problem).toBe("connection_lost");
    expect(over).toHaveTextContent("The call dropped");
    expect(within(over).getByRole("button", { name: "Call again" })).toBeInTheDocument();
    // What was said stays to read.
    expect(within(over).getByTestId("call-line")).toHaveTextContent("Hello?");
    await waitFor(() => expect(ends(app)).toHaveLength(1));
  });

  it("calls were switched off mid-way: says where to switch them back, without Call again", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    setCallsMock("off");
    act(() => emitCall(voice.start!.callId, { type: "ended" }));
    const over = await screen.findByTestId("call-over");
    expect(over.dataset.problem).toBe("calls_off");
    expect(over).toHaveTextContent("Calls were switched off");
    expect(within(over).queryByRole("button", { name: "Call again" })).toBeNull();
    expect(voice.ended).toBe(1);
    // Polvo ended it: no hang-up is sent.
    expect(ends(app)).toEqual([]);
  });

  it("the agent ended it", async () => {
    const voice = fakeVoice();
    await openCall(voice);
    await connect(voice);
    act(() => voice.start!.events.onDisconnect("agent"));
    const over = await screen.findByTestId("call-over");
    expect(over).toHaveTextContent("Shop Assistant ended the call.");
  });
});

describe("the rules underneath", () => {
  const now = { connected: true, speaking: false, thinking: false, muted: false };

  it("maps the call to the character's state and the status word", () => {
    expect(characterStateOf({ ...now, connected: false })).toBe("idle");
    expect(statusOf({ ...now, connected: false })).toBe("Connecting");
    expect([characterStateOf(now), statusOf(now)]).toEqual(["listening", "Listening"]);
    expect(characterStateOf({ ...now, thinking: true })).toBe("thinking");
    expect(characterStateOf({ ...now, thinking: true, speaking: true })).toBe("talking");
    expect(statusOf({ ...now, speaking: true, muted: true })).toBe("Speaking");
    expect([characterStateOf({ ...now, muted: true }), statusOf({ ...now, muted: true })]).toEqual([
      "idle",
      "Muted",
    ]);
  });

  it("the character: its own style, its state set as it changes, its mouth fed the voice's level each frame", async () => {
    const states: CharacterState[] = [];
    const levels: number[] = [];
    let disposed = 0;
    const looks: unknown[] = [];
    const fake: CharacterStyle = {
      id: "test-fake",
      name: "Test fake",
      defaultLook: (seed) => ({ style: "test-fake", version: 1, data: { seed } }),
      avatar: () => ({ kind: "svg", markup: "<svg/>", width: 1, height: 1 }),
      mount(_el, look): CharacterHandle {
        looks.push(look);
        return {
          setState: (s) => states.push(s),
          express: () => undefined,
          setLevel: (l) => levels.push(l),
          resize: () => undefined,
          dispose: () => {
            disposed += 1;
          },
        };
      },
    };
    registerStyle(fake);
    const agent: CallAgent = {
      id: AGENT.cobuShop,
      name: "Shop Assistant",
      avatarSeed: "shop",
      characterStyle: "test-fake",
      characterLook: null,
    };
    const { rerender, unmount } = render(
      <CallCharacter agent={agent} state="listening" level={() => 0.6} />,
    );
    await waitFor(() => expect(states).toEqual(["listening"]));
    expect(looks).toEqual([{ style: "test-fake", version: 1, data: { seed: "shop" } }]);
    await waitFor(() => expect(levels).toContain(0.6));
    rerender(<CallCharacter agent={agent} state="talking" level={() => 0.6} />);
    await waitFor(() => expect(states).toEqual(["listening", "talking"]));
    unmount();
    expect(disposed).toBe(1);
  });

  it("the character of an agent saved with a legacy style (dither, polvo) is its seed's silhouette", async () => {
    const agent: CallAgent = {
      id: AGENT.cobuShop,
      name: "Shop Assistant",
      avatarSeed: "shop",
      characterStyle: "dither",
      characterLook: { style: "dither", version: 1, data: { face: 3 } },
    };
    const { unmount } = render(<CallCharacter agent={agent} state="idle" level={() => 0} />);
    const box = screen.getByTestId("call-character");
    await waitFor(() => expect(box.querySelector("svg")).not.toBeNull());
    const shape = box.querySelector<SVGElement>('[data-part="shape"]');
    expect(shape?.style.fill).toBe(`var(--polvo-char-sil-${silhouetteSpecForSeed("shop").color})`);
    unmount();
    const octo = render(
      <CallCharacter
        agent={{
          ...agent,
          characterStyle: "polvo",
          characterLook: { style: "polvo", version: 1, data: { color: "sky" } },
        }}
        state="idle"
        level={() => 0}
      />,
    );
    await waitFor(() =>
      expect(octo.container.querySelector("svg")).toHaveAttribute(
        "data-shape",
        silhouetteSpecForSeed("shop").shape,
      ),
    );
    octo.unmount();
  });

  it("the character redraws when the layout changes its size (ResizeObserver)", async () => {
    let resized = 0;
    const watchers: { fn: () => void; el: Element | null; on: boolean }[] = [];
    class FakeResizeObserver {
      private readonly w: { fn: () => void; el: Element | null; on: boolean };
      constructor(fn: () => void) {
        this.w = { fn, el: null, on: true };
        watchers.push(this.w);
      }
      observe(el: Element) {
        this.w.el = el;
      }
      unobserve() {}
      disconnect() {
        this.w.on = false;
      }
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    registerStyle({
      id: "test-resize",
      name: "Test resize",
      defaultLook: (seed) => ({ style: "test-resize", version: 1, data: { seed } }),
      avatar: () => ({ kind: "svg", markup: "<svg/>", width: 1, height: 1 }),
      mount: (): CharacterHandle => ({
        setState: () => undefined,
        express: () => undefined,
        setLevel: () => undefined,
        resize: () => {
          resized += 1;
        },
        dispose: () => undefined,
      }),
    });
    const agent: CallAgent = {
      id: AGENT.cobuShop,
      name: "Shop Assistant",
      avatarSeed: "shop",
      characterStyle: "test-resize",
      characterLook: null,
    };
    const { unmount } = render(<CallCharacter agent={agent} state="idle" level={() => 0} />);
    await waitFor(() => expect(watchers.some((w) => w.el !== null)).toBe(true));
    const w = watchers.find((x) => x.el !== null)!;
    expect(w.el).toBe(screen.getByTestId("call-character"));
    act(() => w.fn());
    expect(resized).toBe(1);
    unmount();
    expect(w.on).toBe(false);
    vi.unstubAllGlobals();
  });

  it("the screen tools refuse what they cannot show", () => {
    let deck: Deck = EMPTY_DECK;
    const tools = screenTools({
      deck: () => deck,
      setDeck: (d) => {
        deck = d;
      },
      newId: () => "x",
    });
    expect(tools.show_page!({ title: "Empty", markdown: "  " })).toBe(
      "Nothing shown: the page was empty.",
    );
    expect(tools.show_sources!({ sources: [{ url: "ftp://x" }, "nope"] })).toBe(
      "Nothing shown: no source had a web address.",
    );
    expect(deck).toBe(EMPTY_DECK);
  });
});

describe("the transcript", () => {
  const linesOf = (n: number): CallLine[] =>
    Array.from({ length: n }, (_, i) => ({
      id: i + 1,
      role: i % 2 ? "agent" : "owner",
      text: `Line ${i + 1}`,
    }));

  /** A scroll box jsdom does not lay out: its height grows 40 px per line, the view is 100 px. */
  function sized(el: HTMLElement, lines: () => number) {
    Object.defineProperty(el, "clientHeight", { configurable: true, get: () => 100 });
    Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => lines() * 40 });
  }

  it("sticks to the newest line, unless scrolled up to read; back at the bottom it sticks again", () => {
    let count = 5;
    const { rerender } = render(<Transcript lines={linesOf(count)} agentName="Shop Assistant" />);
    const log = screen.getByRole("log", { name: "Transcript" });
    expect(log).toHaveClass("polvo-scroll");
    // The divider and the room under it are on a frame that does not scroll, so the top line is
    // never cut against the divider.
    expect(log.parentElement).toHaveClass("call-transcript");
    expect(log).not.toHaveClass("call-transcript");
    sized(log, () => count);

    count = 6;
    rerender(<Transcript lines={linesOf(count)} agentName="Shop Assistant" />);
    expect(log.scrollTop).toBe(240);

    // Scrolled up to read: a new line does not pull the view down.
    log.scrollTop = 20;
    fireEvent.scroll(log);
    count = 7;
    rerender(<Transcript lines={linesOf(count)} agentName="Shop Assistant" />);
    expect(log.scrollTop).toBe(20);

    // Back near the bottom (within STICK_PX): it sticks again.
    log.scrollTop = 280 - 100 - STICK_PX + 1;
    fireEvent.scroll(log);
    count = 8;
    rerender(<Transcript lines={linesOf(count)} agentName="Shop Assistant" />);
    expect(log.scrollTop).toBe(320);
  });

  it("does not scroll away from what the owner opened: not while an entry is held, nor with focus in the log", () => {
    let count = 5;
    let hold: (id: string, on: boolean) => void = () => undefined;
    const draw = () => (
      <Transcript
        lines={linesOf(count)}
        agentName="Shop Assistant"
        asides={[{ id: "a1", afterLine: 1 }]}
        renderAside={(_, h) => {
          hold = h;
          return <button type="button">Stock Checker</button>;
        }}
      />
    );
    const { rerender } = render(draw());
    const log = screen.getByRole("log", { name: "Transcript" });
    sized(log, () => count);
    count = 6;
    rerender(draw());
    expect(log.scrollTop).toBe(240);

    // Opened: the next line leaves it where it is.
    hold("a1", true);
    count = 7;
    rerender(draw());
    expect(log.scrollTop).toBe(240);
    // Let go: it sticks to the newest line again.
    hold("a1", false);
    count = 8;
    rerender(draw());
    expect(log.scrollTop).toBe(320);

    // Focus inside the log: no scroll either, until it leaves.
    const row = screen.getByRole("button", { name: "Stock Checker" });
    act(() => row.focus());
    count = 9;
    rerender(draw());
    expect(log.scrollTop).toBe(320);
    act(() => row.blur());
    count = 10;
    rerender(draw());
    expect(log.scrollTop).toBe(400);
  });
});
