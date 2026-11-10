import { isRunEvent, isTerminalRunState, RUN_EVENT_TYPES, type RunEvent } from "@polvo/shared";

import { getActiveSpaceId } from "../state/activeSpace";
import { apiBase } from "./client";
import { openEventSource, type RunEventSource } from "./transport";

export const isTerminal = isTerminalRunState;

export interface RunStreamHandlers {
  onEvent: (e: RunEvent) => void;
  /** Stream finished (terminal status seen) or gave up reconnecting. */
  onEnd: (reason: "terminal" | "lost") => void;
}

export interface RunStreamOptions {
  /** Resume point; events with seq <= after are skipped. */
  after?: number;
  maxRetries?: number;
  retryDelayMs?: number;
}

/**
 * Subscribes to a run's SSE feed (`GET /runs/:id/events?after=<seq>&space=<id>`). Reconnects with
 * the last seq seen when the connection drops. The only place in the app that opens an event
 * stream (through the transport switch). Returns an unsubscribe fn.
 */
export function subscribeRun(
  runId: string,
  handlers: RunStreamHandlers,
  opts: RunStreamOptions = {},
): () => void {
  const maxRetries = opts.maxRetries ?? 8;
  const retryDelay = opts.retryDelayMs ?? 500;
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
      handlers.onEvent(parsed);
      if (parsed.type === "run.status" && isTerminal(parsed.status)) {
        stopped = true;
        close();
        handlers.onEnd("terminal");
      }
    };
    for (const t of RUN_EVENT_TYPES) source.addEventListener(t, onMessage);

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
    timer = setTimeout(connect, Math.min(retryDelay * retries, 5000));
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
