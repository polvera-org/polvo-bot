import type { RunEvent } from "@polvo/shared";

import { subscribeRun, type RunStreamHandlers } from "../../api";

/** One run's feed and everyone following it. */
interface Feed {
  /** Every event so far, for whoever joins late. */
  events: RunEvent[];
  followers: Set<RunStreamHandlers>;
  reconnecting: boolean;
  ended: boolean;
  stop: () => void;
}

const feeds = new Map<string, Feed>();

/**
 * `subscribeRun`, shared: one feed per run however many places follow it (a helper's row in the
 * live area and in the transcript, its opened run), closed when the last of them leaves. Who joins
 * late is given every event so far, then the feed's state (reconnecting, ended), as a feed of its
 * own would have replayed them. A feed given up on (`lost`) is let go at once, so the next place to
 * follow the run opens a new one. Returns an unsubscribe fn.
 */
export function followRun(runId: string, handlers: RunStreamHandlers): () => void {
  let feed = feeds.get(runId);
  if (feed) {
    for (const e of feed.events) handlers.onEvent(e);
    if (feed.reconnecting) handlers.onConnection?.("reconnecting");
    if (feed.ended) handlers.onEnd("terminal");
    feed.followers.add(handlers);
  } else {
    const f: Feed = {
      events: [],
      followers: new Set([handlers]),
      reconnecting: false,
      ended: false,
      stop: () => undefined,
    };
    feed = f;
    feeds.set(runId, f);
    const each = (fn: (h: RunStreamHandlers) => void) => {
      for (const h of [...f.followers]) if (f.followers.has(h)) fn(h);
    };
    f.stop = subscribeRun(runId, {
      onEvent: (e) => {
        f.events.push(e);
        each((h) => h.onEvent(e));
      },
      onConnection: (state) => {
        f.reconnecting = state === "reconnecting";
        each((h) => h.onConnection?.(state));
      },
      onEnd: (reason) => {
        f.reconnecting = false;
        if (reason === "terminal") f.ended = true;
        else if (feeds.get(runId) === f) feeds.delete(runId);
        each((h) => h.onEnd(reason));
      },
    });
  }
  const mine = feed;
  return () => {
    if (!mine.followers.delete(handlers) || mine.followers.size > 0) return;
    if (feeds.get(runId) === mine) feeds.delete(runId);
    mine.stop();
  };
}
