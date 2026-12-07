// A `HarnessTransport` (lines in, lines out) as an ACP client connection on the official SDK.
//
// The SDK checks every `session/update` against its schema and drops one that does not match,
// with a console line. Agents send updates the schema does not know (Antigravity: extra fields,
// snake_case duplicates, unknown kinds), so updates are taken off the stream here, before the SDK,
// and handed over raw; `events.ts` reads them leniently. Lines that are not JSON are dropped and
// counted, and their content is never logged: a line can hold the MCP bearer token. Everything
// else (answers to our requests, `session/request_permission`) goes through the SDK.
import { isRecord } from "@polvo/base";
import { RequestError, client, type AnyMessage } from "@agentclientprotocol/sdk";
import type { HarnessTransport } from "@polvo/kernel/harness";

/** The answer to one request, as a value: a JSON-RPC error, a timeout, or a peer that went away. */
export type RpcResult<T> =
  | { ok: true; value: T }
  | { ok: false; kind: "error"; code: number; message: string; data?: unknown }
  | { ok: false; kind: "timeout" | "closed"; code: null; message: string };

export interface AcpConnection {
  /** Sends a request. Never throws. `timeoutMs` absent: waits as long as the peer lives. */
  call<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<RpcResult<T>>;
  /** Sends a notification, best effort. */
  notify(method: string, params: Record<string, unknown>): void;
  /** Lines the peer wrote that were not JSON-RPC, so far. */
  dropped(): number;
  /** Stops reading; pending calls answer `closed`. Idempotent. */
  close(): void;
}

export interface ConnectionHandlers {
  /** `session/update` params, raw, in the order received. */
  onUpdate(params: Record<string, unknown>): void;
  /** `session/request_permission` params, raw; resolves to the response's result. */
  onPermission(params: Record<string, unknown>): Promise<Record<string, unknown>>;
}

const PERMISSION_METHOD = "session/request_permission";
const UPDATE_METHOD = "session/update";

/** One line as a JSON-RPC message, or null when it is not one. */
function parseMessage(line: string): Record<string, unknown> | null {
  if (!line.trim()) return null;
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : null;
  } catch {
    // ignore: a line that is not JSON is counted as dropped by the caller
    return null;
  }
}

/** The transport's lines as the SDK's message stream, with updates handed to `onUpdate` first. */
function readableOf(
  transport: HarnessTransport,
  onUpdate: (params: Record<string, unknown>) => void,
  counter: { dropped: number },
): ReadableStream<AnyMessage> {
  const lines = transport.lines[Symbol.asyncIterator]();
  return new ReadableStream<AnyMessage>({
    async pull(controller) {
      for (;;) {
        const next = await lines.next();
        if (next.done) return controller.close();
        const message = parseMessage(next.value);
        if (!message) {
          if (next.value.trim()) counter.dropped += 1;
          continue;
        }
        if (message.method === UPDATE_METHOD && message.id === undefined) {
          onUpdate(isRecord(message.params) ? message.params : {});
          continue;
        }
        controller.enqueue(message as AnyMessage);
        return;
      }
    },
  });
}

/** Opens the client side of an ACP connection over `transport`. */
export function openConnection(
  transport: HarnessTransport,
  handlers: ConnectionHandlers,
): AcpConnection {
  const counter = { dropped: 0 };
  const writable = new WritableStream<AnyMessage>({
    write(message) {
      transport.write(JSON.stringify(message));
    },
  });
  const app = client({ name: "polvo" }).onRequest("*", (ctx) => {
    if (ctx.method !== PERMISSION_METHOD) throw RequestError.methodNotFound(ctx.method);
    return handlers.onPermission(isRecord(ctx.params) ? ctx.params : {});
  });
  const conn = app.connect({ writable, readable: readableOf(transport, (params) => handlers.onUpdate(params), counter) });

  async function call<T>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<RpcResult<T>> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<RpcResult<T>>((resolve) => {
      if (timeoutMs === undefined) return;
      const message = `no answer to ${method} within ${Math.round(timeoutMs / 1000)} s`;
      timer = setTimeout(() => resolve({ ok: false, kind: "timeout", code: null, message }), timeoutMs);
    });
    const answered = conn.agent.request<T, Record<string, unknown>>(method, params).then(
      (value): RpcResult<T> => ({ ok: true, value }),
      (err: unknown): RpcResult<T> => {
        if (conn.signal.aborted || !(err instanceof RequestError))
          return { ok: false, kind: "closed", code: null, message: "the agent went away" };
        return { ok: false, kind: "error", code: err.code, message: err.message, ...(err.data !== undefined ? { data: err.data } : {}) };
      },
    );
    try {
      return await Promise.race([answered, timedOut]);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    call,
    notify(method, params) {
      if (conn.signal.aborted) return;
      void conn.agent.notify(method, params).catch(() => undefined); // ignore: best effort, the kill follows
    },
    dropped: () => counter.dropped,
    close: () => conn.close(),
  };
}
