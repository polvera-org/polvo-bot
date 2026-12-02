// Helpers for the call tests (`call.test.tsx`, `call-anywhere.test.tsx`): a fake call voice put in
// through `setMockCallVoice` that records what the page asked of it, and the requests the app
// made. No network, no microphone.
import { act, screen, waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";

import type { CallVoiceError, CallVoiceLink, CallVoiceStart } from "../src/api/calls";
import { setMockCallVoice } from "../src/mock/domains/calls";
import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import type { MockServer } from "../src/mock";
import { START_CALL } from "../src/routes/call/state";
import { renderApp, type MountedApp } from "./helpers";

export const THREAD = threadOf(AGENT.cobuShop);
export const CALL_PATH = `/call/${AGENT.cobuShop}?thread=${THREAD}`;

/** A voice that does what the test says, and records what the page asked of it. */
export function fakeVoice(o: { fail?: CallVoiceError } = {}) {
  const v = {
    start: null as CallVoiceStart | null,
    muted: [] as boolean[],
    /** Each volume the page set for the agent's voice. */
    volumes: [] as number[],
    /** How many times the page left the voice (the microphone let go). */
    ended: 0,
    /** How many times the page joined a voice (one per call). */
    joins: 0,
    nudges: 0,
    level: 0,
  };
  setMockCallVoice((start) => {
    v.start = start;
    v.joins += 1;
    if (o.fail) return Promise.reject(o.fail);
    const link: CallVoiceLink = {
      setMuted: (m) => v.muted.push(m),
      setVolume: (n) => v.volumes.push(n),
      level: () => v.level,
      nudge: () => {
        v.nudges += 1;
      },
      end: () => {
        v.ended += 1;
      },
    };
    return Promise.resolve(link);
  });
  return v;
}

export type Voice = ReturnType<typeof fakeVoice>;
/** A spy on the mock server's `fetch`: every request the app made. */
export interface Requests {
  mock: { calls: unknown[][] };
}

/** Requests with this method to a path containing `part`, with their init. */
export const sent = (requests: Requests, method: string, part: string) =>
  (requests.mock.calls as [string, RequestInit | undefined][]).filter(
    ([url, init]) => String(url).includes(part) && (init?.method ?? "GET") === method,
  );

/** The hang-ups the app sent. */
export const ends = (app: { requests: Requests }) => sent(app.requests, "POST", "/end");

/** The app on a call: the mounted app, its mock server and a spy on every request it made. */
export type CallApp = MountedApp & { server: MockServer; requests: Requests };

/** Opens the call screen as the Call button does, and waits until the voice was asked to join. */
export async function openCall(
  voice: Voice,
  path = CALL_PATH,
  spaceId = SPACE.cobu,
  viewport?: "phone",
): Promise<CallApp> {
  const app = renderApp(path, { spaceId, state: START_CALL, ...(viewport ? { viewport } : {}) });
  const requests = vi.spyOn(app.server, "fetch");
  await waitFor(() => expect(voice.start).not.toBeNull());
  return { ...app, requests };
}

/** The voice connected and listening. */
export async function connect(voice: Voice) {
  await act(async () => {
    voice.start!.events.onConnect(voice.start!.conversationId);
    voice.start!.events.onMode("listening");
    await Promise.resolve();
  });
  await waitFor(() => expect(screen.getByTestId("call-status")).toHaveTextContent("Listening"));
}
