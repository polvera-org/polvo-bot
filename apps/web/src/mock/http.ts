import { API_ERROR_STATUS, type ApiErrorCode } from "@polvo/shared";

import type { MockDb } from "./store";
import type { RunPlayer } from "./player";

export type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

/** Thrown by handlers; the server turns it into an `ApiErrorBody` response. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: unknown;
  constructor(code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.code = code;
    this.status = API_ERROR_STATUS[code];
    this.details = details;
  }
}

export const notFound = (what: string) => new HttpError("not_found", `${what} not found`);
export const conflict = (message: string) => new HttpError("conflict", message);
export const invalid = (message: string, details?: unknown) =>
  new HttpError("validation_error", message, details);

/** Services handlers can reach: the store, the run player, the clock and an id source. */
export interface MockServices {
  db: MockDb;
  player: RunPlayer;
  now: () => string;
  uuid: () => string;
  /** Run `fn` after `ms` (scaled by the server's pace), for background work like clones. */
  later: (ms: number, fn: () => void) => void;
  /** Wipe all data back to the fixtures. */
  reset: () => void;
}

export interface MockContext extends MockServices {
  method: Method;
  path: string;
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  /** `x-space-id` header (or `?space=` on SSE), null when absent. */
  spaceId: string | null;
  /** The active space id; throws 403 when missing or unknown. */
  space: () => string;
}

/**
 * Return value of a handler: a JSON body (status 200/201), `undefined` for 204, or a `Response`
 * sent as it is (a file: a picture a run read).
 */
export type MockResult = unknown;

export interface MockRoute {
  method: Method;
  /** Real API path pattern, `:param` segments: `/sessions/:id/messages`. */
  path: string;
  /** 201 for creates; default 200 (204 when the handler returns undefined). */
  status?: number;
  /** Returns a `MockResult`, or a promise of one. */
  handler: (ctx: MockContext) => unknown;
}

export const route = (
  method: Method,
  path: string,
  handler: MockRoute["handler"],
  status?: number,
): MockRoute => ({ method, path, handler, ...(status ? { status } : {}) });

/** Parse a body with a zod-like schema, mapping failures to a 400 like the real API. */
export function parse<T>(
  schema: {
    safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: unknown };
  },
  body: unknown,
): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw invalid("Invalid request body", r.error);
  return r.data;
}
