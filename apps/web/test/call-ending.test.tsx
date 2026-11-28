// The agent ends the call (issue #64): the talker called end_call and the server sends `ending`.
// The page lets the goodbye be spoken, then hangs up exactly as the Hang up button does: once the
// agent stops speaking, when no goodbye starts within CALL_ENDING_START_MS, or at the latest
// CALL_ENDING_WAIT_MS after the event. One hang-up only, so the write-up runs once. The mock's
// `end_self` script does it end to end. No network, no microphone.
import { CALL_ENDING_START_MS, CALL_ENDING_WAIT_MS } from "@polvo/shared";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { emitCall, setCallsMock, setDictationMock, setMockCallVoice } from "../src/mock/domains/calls";
import { SPACE } from "../src/mock/fixtures/ids";
import { START_CALL } from "../src/routes/call/state";
import { CALL_PATH, THREAD, connect, ends, fakeVoice, openCall, type CallApp, type Voice } from "./call-helpers";
import { renderApp } from "./helpers";

beforeEach(() => {
  setCallsMock("on");
  setDictationMock("on");
  // Fake before the app mounts, so the page's waits are timers the test can move.
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  await new Promise((r) => setTimeout(r, 10));
  setMockCallVoice(null);
  setCallsMock("on");
  vi.restoreAllMocks();
});

const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const mode = (voice: Voice, m: "speaking" | "listening") =>
  act(async () => {
    voice.start!.events.onMode(m);
    await Promise.resolve();
  });
const ending = (voice: Voice) =>
  act(async () => {
    emitCall(voice.start!.callId, { type: "ending" });
    await Promise.resolve();
  });
const backInChat = (app: CallApp) =>
  waitFor(() => expect(app.router.state.location.pathname).toBe(`/chat/${THREAD}`));

describe("the agent ends the call", () => {
  it("while it says goodbye: the page waits until it has spoken, then hangs up as the button does", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    await mode(voice, "speaking");
    await ending(voice);
    await tick(1_000);
    // Still speaking its goodbye: not yet.
    expect(ends(app)).toEqual([]);
    expect(voice.ended).toBe(0);
    await mode(voice, "listening");
    await waitFor(() => expect(ends(app)).toHaveLength(1));
    expect(ends(app)[0]![0]).toContain(`/calls/${voice.start!.callId}/end`);
    expect(voice.ended).toBe(1);
    // The button's way: back to the chat, where the call's card lands.
    await backInChat(app);
  });

  it("the goodbye starts after the event: it waits for it to start, then to end", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    await ending(voice);
    await tick(CALL_ENDING_START_MS / 2);
    await mode(voice, "speaking");
    await tick(2_000);
    expect(ends(app)).toEqual([]);
    await mode(voice, "listening");
    await waitFor(() => expect(ends(app)).toHaveLength(1));
  });

  it("no goodbye spoken at all: it hangs up after CALL_ENDING_START_MS", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    await ending(voice);
    // Real time moves the fake clock too (shouldAdvanceTime): keep clear of the bound.
    await tick(CALL_ENDING_START_MS / 2);
    expect(ends(app)).toEqual([]);
    await tick(CALL_ENDING_START_MS);
    await waitFor(() => expect(ends(app)).toHaveLength(1));
  });

  it("a goodbye that does not stop: it hangs up at the bound, CALL_ENDING_WAIT_MS", async () => {
    expect(CALL_ENDING_WAIT_MS / 2).toBeGreaterThan(CALL_ENDING_START_MS);
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    await mode(voice, "speaking");
    await ending(voice);
    // Past the wait for a goodbye to start (it did), short of the bound.
    await tick(CALL_ENDING_WAIT_MS / 2);
    expect(ends(app)).toEqual([]);
    await tick(CALL_ENDING_WAIT_MS);
    await waitFor(() => expect(ends(app)).toHaveLength(1));
  });

  it("hangs up once, whatever comes after: a second ending, more speech, the bound", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    await mode(voice, "speaking");
    await ending(voice);
    await ending(voice);
    await mode(voice, "listening");
    await waitFor(() => expect(ends(app)).toHaveLength(1));
    await tick(CALL_ENDING_WAIT_MS + 1_000);
    expect(ends(app)).toHaveLength(1);
  });

  it("the owner hanging up first ends it once; the agent's wait adds nothing", async () => {
    const voice = fakeVoice();
    const app = await openCall(voice);
    await connect(voice);
    await mode(voice, "speaking");
    await ending(voice);
    await act(async () => {
      screen.getByRole("button", { name: "Hang up" }).click();
      await Promise.resolve();
    });
    await waitFor(() => expect(ends(app)).toHaveLength(1));
    await tick(CALL_ENDING_WAIT_MS + 1_000);
    expect(ends(app)).toHaveLength(1);
  });
});

describe("the mock's end_self script", () => {
  it("says goodbye after the first exchange and ends the call itself, back in the chat", async () => {
    setCallsMock("end_self");
    const app = renderApp(CALL_PATH, { spaceId: SPACE.caci, state: START_CALL });
    const requests = vi.spyOn(app.server, "fetch");
    const hangUps = () => ends({ requests });
    for (let i = 0; i < 20 && !hangUps().length; i++) await tick(1_000);
    expect(hangUps()).toHaveLength(1);
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/chat/${THREAD}`));
  });
});
