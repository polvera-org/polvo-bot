// The web app's own API client (`apps/web/src/api`), loaded in Node and pointed at a composed
// test server. What a browser gives that client for free is supplied here, and nothing more:
//
// - a cookie jar and the `Origin` header the browser would send (fetch wrapper, test server only);
// - `EventSource` (Node has none), speaking the SSE wire format and sending `Last-Event-ID` on a
//   reconnect, as the browser does;
// - `FileReader.readAsDataURL`, for `uploadAttachment`.
//
// The client's modules are imported by path at run time so `tsc` does not type them with the
// API's settings; `WebClient` below names what the tests call, with the shared types.
import path from "node:path";
import { fileURLToPath } from "node:url";

import type {
  ApprovalDto,
  ApprovalRemember,
  AttachmentDto,
  CommitResult,
  DeleteResult,
  MessageCreateResult,
  RunDto,
  RunEvent,
  SessionDetail,
  SessionDiff,
  SessionDto,
  SetupInput,
  SetupResult,
  SetupStatus,
  SignInInput,
  SpaceDto,
  ThreadDto,
  ThreadSettingsInput,
  ThreadTranscript,
  UnsavedWorkDetails,
  User,
  WorkDecision,
} from "@polvo/shared";
import { vi } from "vitest";

import { ORIGIN } from "../../e2e/support/stack.js";

export interface RunStreamHandlers {
  onEvent: (e: RunEvent) => void;
  onEnd: (reason: "terminal" | "lost") => void;
  onConnection?: (state: "live" | "reconnecting") => void;
}

/** The functions of `apps/web/src/api` the contract tests drive. */
export interface WebClient {
  ApiError: new (...args: never[]) => Error & { status: number; code: string; details?: unknown };
  addApiErrorListener(fn: (err: { status: number; code: string }, path: string) => void): () => void;
  isSignedOutError(err: unknown, path: string): boolean;
  errorMessage(err: unknown, fallback: string): string;

  getMe(): Promise<User | null>;
  getSetupStatus(opts?: { recheck?: boolean }): Promise<SetupStatus>;
  runSetup(body: SetupInput): Promise<SetupResult>;
  signIn(body: SignInInput): Promise<{ user: User }>;
  signOut(): Promise<void>;
  changePassword(body: { currentPassword: string; newPassword: string }): Promise<void>;

  listSpaces(): Promise<SpaceDto[]>;
  createSpace(name: string): Promise<SpaceDto>;
  renameSpace(id: string, name: string): Promise<SpaceDto>;
  archiveSpace(id: string): Promise<void>;
  deleteSpace(id: string, body: { confirm: string; password: string }): Promise<DeleteResult>;
  deleteAccount(body: { confirm: string; password: string; spaceId: string }): Promise<DeleteResult>;

  listThreads(): Promise<ThreadDto[]>;
  getThread(id: string): Promise<ThreadDto>;
  getThreadTranscript(id: string, page?: { before?: string; limit?: number }): Promise<ThreadTranscript>;
  sendThreadMessage(id: string, text: string, attachmentIds?: string[]): Promise<MessageCreateResult>;
  removeQueuedMessage(id: string, messageId: string): Promise<void>;
  updateThreadSettings(id: string, body: ThreadSettingsInput): Promise<ThreadDto>;
  uploadAttachment(id: string, file: File): Promise<AttachmentDto>;
  resetThread(
    id: string,
    mode: "new" | "clear" | "compact",
    answer?: { decision: WorkDecision; commitMessage?: string },
  ): Promise<ThreadDto>;
  unsavedWorkOf(err: unknown): UnsavedWorkDetails | null;
  markThreadRead(id: string): Promise<ThreadDto>;

  listSessions(): Promise<SessionDto[]>;
  getSession(id: string): Promise<SessionDetail>;
  getSessionDiff(id: string): Promise<SessionDiff>;
  commitSession(id: string, message: string): Promise<CommitResult>;
  discardSession(id: string, opts?: { confirm?: boolean }): Promise<SessionDto>;
  requestPullRequest(id: string, title: string, body?: string): Promise<ApprovalDto>;
  cancelRun(runId: string): Promise<RunDto>;
  listApprovals(status?: ApprovalDto["status"]): Promise<ApprovalDto[]>;
  getApproval(id: string): Promise<ApprovalDto>;
  decideApproval(id: string, decision: "approve" | "deny", remember?: ApprovalRemember): Promise<ApprovalDto>;
  approvalAnsweredOf(err: unknown): ApprovalDto["status"] | null;

  subscribeRun(
    runId: string,
    handlers: RunStreamHandlers,
    opts?: { after?: number; maxRetries?: number; retryDelayMs?: number; maxRetryDelayMs?: number },
  ): () => void;
}

export interface WebState {
  setActiveSpaceId(id: string | null): void;
  getActiveSpaceId(): string | null;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC = path.resolve(here, "../../../../web/src");

/** The browser's side of one test file: the cookie jar and what it sent last. */
export class Browser {
  cookies = new Map<string, string>();
  /** The fetch underneath, without the jar: a request from nowhere (no cookie, no origin). */
  rawFetch: typeof fetch = globalThis.fetch;
  /** Every request the client made to the server, in order (method and path). */
  log: string[] = [];
  /** JSON bodies the client sent, by path. */
  bodies: { path: string; body: unknown }[] = [];
  /** Sent as `Origin` on every request. Change it to play a page on another site. */
  origin = ORIGIN;
  /** Open event streams, so a test can cut them (a network drop or a server restart). */
  streams = new Set<AbortController>();
  constructor(readonly base: string) {}

  get cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  absorb(res: Response): void {
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const at = pair!.indexOf("=");
      const k = pair!.slice(0, at);
      const v = pair!.slice(at + 1);
      if (v && !/max-age=0/i.test(c)) this.cookies.set(k, v);
      else this.cookies.delete(k);
    }
  }

  /** Cuts every open event stream, as a dropped connection would. */
  dropStreams(): void {
    for (const c of this.streams) c.abort();
    this.streams.clear();
  }
}

/**
 * Installs the browser stand-ins, points the web client at `base` (the API's own origin; the
 * client's paths start with `/api`), and imports it. Call `restore` in `afterAll`.
 */
export async function loadWebClient(base: string): Promise<{
  web: WebClient;
  state: WebState;
  browser: Browser;
  restore: () => void;
}> {
  const browser = new Browser(base);
  const realFetch = globalThis.fetch;
  const target = new URL(base).origin;

  globalThis.fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.origin !== target) return realFetch(input, init);
    const headers = new Headers(init.headers);
    headers.set("origin", browser.origin);
    if (browser.cookies.size) headers.set("cookie", browser.cookieHeader);
    browser.log.push(`${init.method ?? "GET"} ${url.pathname}`);
    if (typeof init.body === "string") browser.bodies.push({ path: url.pathname, body: JSON.parse(init.body) as unknown });
    const res = await realFetch(url, { ...init, headers, redirect: "manual" });
    browser.absorb(res);
    return res;
  };

  type SseMessage = { data: string };
  class NodeEventSource {
    onerror: ((ev: Event) => void) | null = null;
    onopen: ((ev: Event) => void) | null = null;
    readonly listeners = new Map<string, ((ev: SseMessage) => void)[]>();
    private closed = false;
    private readonly ctrl = new AbortController();
    constructor(readonly url: string) {
      browser.streams.add(this.ctrl);
      void this.run();
    }
    addEventListener(type: string, fn: (ev: SseMessage) => void): void {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
    }
    close(): void {
      this.closed = true;
      this.ctrl.abort();
      browser.streams.delete(this.ctrl);
    }
    private async run(): Promise<void> {
      try {
        const res = await globalThis.fetch(this.url, {
          headers: { accept: "text/event-stream" },
          signal: this.ctrl.signal,
        });
        if (res.status !== 200 || !res.body) throw new Error(`SSE ${res.status}`);
        this.onopen?.(new Event("open"));
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += value;
          let at: number;
          while ((at = buf.indexOf("\n\n")) !== -1) {
            const block = buf.slice(0, at);
            buf = buf.slice(at + 2);
            const lines = block.split("\n").filter((l) => l && !l.startsWith(":"));
            const field = (k: string) => lines.find((l) => l.startsWith(`${k}: `))?.slice(k.length + 2);
            const data = field("data");
            if (data === undefined) continue;
            const type = field("event") ?? "message";
            for (const fn of this.listeners.get(type) ?? []) fn({ data });
          }
        }
        throw new Error("stream ended");
      } catch {
        browser.streams.delete(this.ctrl);
        if (!this.closed) this.onerror?.(new Event("error"));
      }
    }
  }

  class NodeFileReader {
    result: string | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readAsDataURL(blob: Blob): void {
      void blob.arrayBuffer().then(
        (buf) => {
          this.result = `data:${blob.type};base64,${Buffer.from(buf).toString("base64")}`;
          this.onload?.();
        },
        () => this.onerror?.(),
      );
    }
  }

  const g = globalThis as Record<string, unknown>;
  const had = { EventSource: g.EventSource, FileReader: g.FileReader };
  g.EventSource = NodeEventSource;
  g.FileReader = NodeFileReader;
  vi.stubEnv("VITE_MOCK", "0");
  vi.stubEnv("VITE_API_URL", `${base}/api`);

  const web = (await import(/* @vite-ignore */ path.join(WEB_SRC, "api/index.ts"))) as WebClient;
  const state = (await import(/* @vite-ignore */ path.join(WEB_SRC, "state/activeSpace.ts"))) as WebState;
  return {
    web,
    state,
    browser,
    restore: () => {
      browser.dropStreams();
      globalThis.fetch = realFetch;
      g.EventSource = had.EventSource;
      g.FileReader = had.FileReader;
      vi.unstubAllEnvs();
    },
  };
}

/** Follows a run with the web client's `subscribeRun` until it ends. */
export function follow(
  web: WebClient,
  runId: string,
  o: { after?: number; onEvent?: (e: RunEvent) => void; onConnection?: (s: "live" | "reconnecting") => void } = {},
): Promise<{ events: RunEvent[]; reason: "terminal" | "lost"; connection: string[] }> {
  return new Promise((resolve) => {
    const events: RunEvent[] = [];
    const connection: string[] = [];
    web.subscribeRun(
      runId,
      {
        onEvent: (e) => {
          events.push(e);
          o.onEvent?.(e);
        },
        onEnd: (reason) => resolve({ events, reason, connection }),
        onConnection: (s) => {
          connection.push(s);
          o.onConnection?.(s);
        },
      },
      { ...(o.after !== undefined ? { after: o.after } : {}), retryDelayMs: 50, maxRetryDelayMs: 200, maxRetries: 40 },
    );
  });
}

/** A 1x1 PNG, as a browser `File`. */
export function pngFile(name = "dot.png"): File {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  return new File([png], name, { type: "image/png" });
}
