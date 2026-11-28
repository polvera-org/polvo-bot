import type { RunEventSource } from "../api/transport";
import { createMockServer, type MockServer, type MockServerOptions } from "./server";

/**
 * Entry point the transport switch imports (dynamically, only when `VITE_MOCK=1`). One server
 * per page; tests swap it with `configureMockServer`.
 */
let server: MockServer | null = null;

function current(): MockServer {
  server ??= createMockServer();
  return server;
}

export const mockFetch = (url: string, init?: RequestInit): Promise<Response> =>
  current().fetch(url, init);

export const openMockEventSource = (url: string): RunEventSource => current().openEventSource(url);

/** Replace the singleton (tests: memory storage, zero latency, instant pace). */
export function configureMockServer(opts: MockServerOptions): MockServer {
  server?.dispose();
  server = createMockServer(opts);
  return server;
}

export function resetMockData(): void {
  current().reset();
}

/** The scripted call voice (`domains/calls.ts`), for `mockCallVoice` in the transport switch. */
export { startMockCallVoice } from "./domains/calls";

export { createMockServer };
export type { MockServer, MockServerOptions };
