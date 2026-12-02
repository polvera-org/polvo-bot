/**
 * The transport switch. `request()` (client.ts) and the event streams (sse.ts) reach the network
 * only through these two functions, so flipping `VITE_MOCK` swaps the whole backend for the
 * in-browser mock server in `src/mock` without any view knowing. A call's voice has a third:
 * `mockCallVoice`, the mock's scripted call in place of ElevenLabs.
 *
 * The flag is read inline (`import.meta.env.VITE_MOCK === "1"`) on purpose: the build replaces it
 * with a constant, Rollup folds the branch, and the dynamic `import("../mock")` disappears with
 * it. With the flag off, no mock code ships.
 */

import type { CallVoiceStarter } from "./calls";

/** Minimal EventSource surface the SSE helper uses; the real one and the mock both satisfy it. */
export interface RunEventSource {
  addEventListener(type: string, listener: (ev: MessageEvent<unknown>) => void): void;
  close(): void;
  onerror: ((ev: Event) => void) | null;
  /** The stream is connected (the real one; the mock may never call it). */
  onopen?: ((ev: Event) => void) | null;
}

/** True when requests go to the in-browser mock server. */
export function isMockTransport(): boolean {
  return import.meta.env.VITE_MOCK === "1";
}

export async function transportFetch(url: string, init: RequestInit): Promise<Response> {
  if (import.meta.env.VITE_MOCK === "1") {
    const { mockFetch } = await import("../mock");
    return mockFetch(url, init);
  }
  return fetch(url, init);
}

export async function openEventSource(url: string): Promise<RunEventSource> {
  if (import.meta.env.VITE_MOCK === "1") {
    const { openMockEventSource } = await import("../mock");
    return openMockEventSource(url);
  }
  return new EventSource(url, { withCredentials: true });
}

/**
 * The mock's scripted call voice when the mock is on (no network, no microphone), else null and
 * the call screen uses the ElevenLabs SDK.
 */
export async function mockCallVoice(): Promise<CallVoiceStarter | null> {
  if (import.meta.env.VITE_MOCK === "1") {
    const { startMockCallVoice } = await import("../mock");
    return startMockCallVoice;
  }
  return null;
}
