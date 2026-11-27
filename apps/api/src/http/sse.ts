// Server-sent events: a run's log, replayed from a cursor then followed live (architecture 5.2),
// and a live feed with no log (`streamEvents`, a call's events).
// The cursor is `?after=<seq>`, else `Last-Event-ID`, else 0, so a reconnecting EventSource
// resumes exactly where it stopped. A comment line every `heartbeatMs` keeps proxies from closing
// an idle stream. The stream ends after the terminal `run.status`.
import type { Engine } from "@polvo/engine";
import type { RunEvent, SpaceRef } from "@polvo/kernel";
import type { FastifyReply, FastifyRequest } from "fastify";

export const SSE_HEARTBEAT_MS = 15_000;

/** One SSE frame. `data` is the whole event, as stored. */
export function sseFrame(e: Pick<RunEvent, "seq" | "type">): string {
  return `id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;
}

/** The resume cursor: the query wins over the header; anything unparsable is 0. */
export function cursorOf(req: FastifyRequest, after: number | undefined): number {
  if (after !== undefined) return after;
  const raw = req.headers["last-event-id"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const n = value === undefined ? NaN : Number(value);
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

/**
 * Streams `runId` from `after`. The caller has checked that the run belongs to `space`. Resolves
 * once the stream is set up; the response ends when the run does or the client goes away.
 */
export async function streamRun(
  req: FastifyRequest,
  reply: FastifyReply,
  hub: Engine["hub"],
  space: SpaceRef,
  runId: string,
  after: number,
  heartbeatMs = SSE_HEARTBEAT_MS,
): Promise<void> {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  res.write(": stream open\n\n");

  let closed = false;
  let close: (() => void) | null = null;
  const timer = setInterval(() => {
    if (!closed) res.write(": ping\n\n");
  }, heartbeatMs);
  timer.unref();
  const finish = () => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    close?.();
    res.end();
  };
  req.raw.on("close", finish);

  try {
    const sub = await hub.subscribe(space, runId, after, {
      send(e) {
        if (!closed) res.write(sseFrame(e));
      },
      end: finish,
    });
    if (!sub) return finish();
    if (closed) sub.close();
    else close = () => sub.close();
  } catch (err) {
    req.log.warn({ err }, "event stream failed");
    if (!closed) res.write(`event: error\ndata: ${JSON.stringify({ message: "The stream stopped." })}\n\n`);
    finish();
  }
}

/**
 * Streams a live feed that has no log to resume from (a call's events): each item is a frame
 * named by its `type`, with no id. Ends after `last(item)` is true, when the feed ends, or when the
 * client goes away; `onClose` runs once either way. Resolves when the stream is over.
 */
export async function streamEvents<T extends { type: string }>(
  req: FastifyRequest,
  reply: FastifyReply,
  feed: AsyncIterable<T>,
  o: { last: (item: T) => boolean; onClose?: () => void; heartbeatMs?: number },
): Promise<void> {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  res.write(": stream open\n\n");

  const it = feed[Symbol.asyncIterator]();
  let closed = false;
  const timer = setInterval(() => {
    if (!closed) res.write(": ping\n\n");
  }, o.heartbeatMs ?? SSE_HEARTBEAT_MS);
  timer.unref();
  const finish = () => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    o.onClose?.();
    // Not awaited: a feed waiting for its next item lets go when that item comes.
    void it.return?.();
    res.end();
  };
  req.raw.on("close", finish);

  try {
    for (;;) {
      const next = await it.next();
      if (closed || next.done) break;
      res.write(`event: ${next.value.type}\ndata: ${JSON.stringify(next.value)}\n\n`);
      if (o.last(next.value)) break;
    }
  } catch (err) {
    req.log.warn({ err }, "event stream failed");
    if (!closed) res.write(`event: error\ndata: ${JSON.stringify({ message: "The stream stopped." })}\n\n`);
  } finally {
    finish();
  }
}
