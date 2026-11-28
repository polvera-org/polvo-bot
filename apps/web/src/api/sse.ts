import {
  callEventSchema,
  isRunEvent,
  isTerminalRunState,
  RUN_EVENT_TYPES,
  type CallEvent,
  type CallEventType,
  type RunEvent,
} from "@polvo/shared";

import { getActiveSpaceId } from "../state/activeSpace";
import { apiBase } from "./client";
import { openEventSource, type RunEventSource } from "./transport";

export const isTerminal = isTerminalRunState;

export interface RunStreamHandlers {
  onEvent: (e: RunEvent) => void;
  /** Stream finished (terminal status seen) or gave up reconnecting. */
  onEnd: (reason: "terminal" | "lost") => void;
  /**
   * The connection dropped and is being retried (`reconnecting`), or is back (`live`). The server
   * restarting or the network going away look the same from here; the run's log is kept, so
   * reconnecting resumes after the last event seen and nothing is lost or shown twice.
   */
  onConnection?: (state: "live" | "reconnecting") => void;
}

export interface RunStreamOptions {
  /** Resume point; events with seq <= after are skipped. */
  after?: number;
  /** Attempts in a row before giving up ("lost"). Default: about five minutes' worth. */
  maxRetries?: number;
  /** First retry delay; each further one waits longer, up to `maxRetryDelayMs`. */
  retryDelayMs?: number;
  maxRetryDelayMs?: number;
}

/**
 * Subscribes to a run's SSE feed (`GET /runs/:id/events?after=<seq>&space=<id>`). Reconnects with
 * the last seq seen when the connection drops: `after` is the same cursor as `Last-Event-ID`, and
 * the server prefers it, so a reconnect resumes exactly after the last event drawn whether the
 * browser or this code retries. With `subscribeCallEvents` below, the only place in the app that
 * opens an event stream (through the transport switch). Returns an unsubscribe fn.
 */
export function subscribeRun(
  runId: string,
  handlers: RunStreamHandlers,
  opts: RunStreamOptions = {},
): () => void {
  const maxRetries = opts.maxRetries ?? 70;
  const retryDelay = opts.retryDelayMs ?? 500;
  const maxRetryDelay = opts.maxRetryDelayMs ?? 5000;
  let dropped = false;
  const connection = (state: "live" | "reconnecting") => {
    if (state === "reconnecting" ? dropped : !dropped) return;
    dropped = state === "reconnecting";
    handlers.onConnection?.(state);
  };
  let last = opts.after ?? 0;
  let es: RunEventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retries = 0;
  let stopped = false;

  const close = () => {
    es?.close();
    es = null;
    if (timer) clearTimeout(timer);
    timer = undefined;
  };

  const attach = (source: RunEventSource) => {
    if (stopped) {
      source.close();
      return;
    }
    es = source;
    const onMessage = (ev: MessageEvent<unknown>) => {
      if (stopped || es !== source || typeof ev.data !== "string") return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!isRunEvent(parsed) || parsed.seq <= last) return;
      last = parsed.seq;
      retries = 0;
      connection("live");
      handlers.onEvent(parsed);
      if (parsed.type === "run.status" && isTerminal(parsed.status)) {
        stopped = true;
        close();
        handlers.onEnd("terminal");
      }
    };
    for (const t of RUN_EVENT_TYPES) source.addEventListener(t, onMessage);
    source.onopen = () => {
      if (stopped || es !== source) return;
      retries = 0;
      connection("live");
    };

    source.onerror = () => {
      if (stopped || es !== source) return;
      // Take over from the browser's own retry so we control `after` and the give-up point.
      source.close();
      es = null;
      retry();
    };
  };

  const retry = () => {
    if (retries >= maxRetries) {
      stopped = true;
      handlers.onEnd("lost");
      return;
    }
    retries += 1;
    connection("reconnecting");
    timer = setTimeout(connect, Math.min(retryDelay * retries, maxRetryDelay));
  };

  const connect = () => {
    if (stopped) return;
    const qs = new URLSearchParams({ after: String(last) });
    const space = getActiveSpaceId();
    if (space) qs.set("space", space);
    openEventSource(`${apiBase()}/runs/${encodeURIComponent(runId)}/events?${qs.toString()}`).then(
      attach,
      () => {
        if (!stopped) retry();
      },
    );
  };

  connect();
  return () => {
    stopped = true;
    close();
  };
}

/** Every event a call's stream sends, by name. */
export const CALL_EVENT_TYPES = [
  "thinking",
  "tool",
  "task",
  "approval",
  "timing",
  "ending",
  "ended",
] as const satisfies readonly CallEventType[];

export interface CallStreamHandlers {
  onEvent: (e: CallEvent) => void;
  /** The call ended (`ended` seen), or the stream could not be reached again (`lost`). */
  onEnd: (reason: "ended" | "lost") => void;
}

/**
 * Follows a live call's events (`GET /calls/:id/events?space=<id>`). The stream has no log to
 * resume from: a dropped connection is opened again, a few times, and what was sent meanwhile is
 * missed. Ends after `ended`. Returns an unsubscribe fn.
 */
export function subscribeCallEvents(
  callId: string,
  handlers: CallStreamHandlers,
  opts: { maxRetries?: number; retryDelayMs?: number } = {},
): () => void {
  const maxRetries = opts.maxRetries ?? 5;
  const retryDelay = opts.retryDelayMs ?? 1000;
  let es: RunEventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retries = 0;
  let stopped = false;

  const close = () => {
    es?.close();
    es = null;
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  const finish = (reason: "ended" | "lost") => {
    if (stopped) return;
    stopped = true;
    close();
    handlers.onEnd(reason);
  };

  const attach = (source: RunEventSource) => {
    if (stopped) {
      source.close();
      return;
    }
    es = source;
    const onMessage = (ev: MessageEvent<unknown>) => {
      if (stopped || es !== source || typeof ev.data !== "string") return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(ev.data);
      } catch {
        return;
      }
      const event = callEventSchema.safeParse(parsed);
      if (!event.success) return;
      retries = 0;
      handlers.onEvent(event.data);
      if (event.data.type === "ended") finish("ended");
    };
    for (const t of CALL_EVENT_TYPES) source.addEventListener(t, onMessage);
    source.onerror = () => {
      if (stopped || es !== source) return;
      source.close();
      es = null;
      if (retries >= maxRetries) return finish("lost");
      retries += 1;
      timer = setTimeout(connect, retryDelay * retries);
    };
  };

  const connect = () => {
    if (stopped) return;
    const qs = new URLSearchParams();
    const space = getActiveSpaceId();
    if (space) qs.set("space", space);
    openEventSource(
      `${apiBase()}/calls/${encodeURIComponent(callId)}/events?${qs.toString()}`,
    ).then(attach, () => finish("lost"));
  };

  connect();
  return () => {
    stopped = true;
    close();
  };
}
