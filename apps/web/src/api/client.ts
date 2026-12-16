import type { ApiErrorBody } from "@polvo/shared";

import { getActiveSpaceId } from "../state/activeSpace";
import { transportFetch } from "./transport";

/** Same-origin `/api` by default (the Vite dev proxy forwards it to the API on :4420). */
export function apiBase(): string {
  const env = import.meta.env.VITE_API_URL as unknown;
  return (typeof env === "string" && env !== "" ? env : "/api").replace(/\/+$/, "");
}

/** Typed API failure. `code` is the ApiErrorBody code. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  /** Seconds the server asked to wait (`retry-after` on a 429), when it said. */
  readonly retryAfterS?: number;
  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown,
    o: { retryAfterS?: number } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
    if (o.retryAfterS !== undefined) this.retryAfterS = o.retryAfterS;
  }
}

/** The `reason` the API puts in an error's details ("not_on_disk", "not_git"), or null. */
export function reasonOf(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const d = err.details;
  return typeof d === "object" && d !== null && "reason" in d && typeof d.reason === "string"
    ? d.reason
    : null;
}

/** `retry-after` in seconds (the API sends whole seconds), or undefined when absent or unreadable. */
function retryAfterOf(res: Response): number | undefined {
  const raw = res.headers.get("retry-after");
  const s = raw === null || raw.trim() === "" ? NaN : Number(raw);
  return Number.isFinite(s) && s >= 0 ? s : undefined;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/** Accepts our ApiErrorBody and a bare `{ message, code }`; anything else becomes `unknown`. */
export function parseErrorBody(status: number, body: unknown): ApiError {
  if (isRecord(body)) {
    const err = body.error;
    if (isRecord(err) && typeof err.message === "string") {
      const eb = body as unknown as ApiErrorBody;
      return new ApiError(status, String(eb.error.code), eb.error.message, eb.error.details);
    }
    if (typeof body.message === "string") {
      return new ApiError(
        status,
        typeof body.code === "string" ? body.code : "unknown",
        body.message,
      );
    }
  }
  return new ApiError(status, "unknown", `Request failed (${status})`);
}

/* ---- what the app does about some errors wherever they happen ---- */

type ApiErrorListener = (err: ApiError, path: string) => void;
const errorListeners = new Set<ApiErrorListener>();

/**
 * Hear every failed request, whichever screen made it. The query client uses it to send the owner
 * to sign-in on a 401 and to drop a space that is gone. Returns an unsubscribe fn.
 */
export function addApiErrorListener(fn: ApiErrorListener): () => void {
  errorListeners.add(fn);
  return () => errorListeners.delete(fn);
}

/** Paths whose 401 is an answer, not a lost sign-in: who is signed in, setup, signing in. */
const AUTH_PATHS = /^\/(me|setup|auth\/)/;

/** True when a 401 from `path` means the sign-in ran out (not a wrong password). */
export const isSignedOutError = (err: unknown, path: string): boolean =>
  err instanceof ApiError && err.status === 401 && !AUTH_PATHS.test(path);

/** Statuses a proxy answers when the API behind it is down or restarting. */
const UNREACHABLE = new Set([500, 502, 503, 504]);

/** Codes whose server message is not for the owner, in plain words. */
const PLAIN: Record<string, string> = {
  network_error: "Can't reach polvo. Check that it is running, then try again.",
  csrf_forbidden:
    "polvo refused a request from this page. Open the app at its own address and try again.",
  space_forbidden: "This space isn't available any more. Pick another one.",
  internal: "Something went wrong on polvo's side. Try again.",
};

/**
 * What to tell the owner about a failure: the server's own sentence where it wrote one for people,
 * a plain-words line for the few codes whose message is technical, else `fallback`.
 */
export function errorMessage(err: unknown, fallback: string): string {
  if (!(err instanceof ApiError)) return fallback;
  return PLAIN[err.code] ?? (err.message && err.code !== "unknown" ? err.message : fallback);
}

/** `{ timeZone }` from the browser, or nothing when it cannot say (sent with setup and new spaces). */
export function browserTimeZone(): { timeZone?: string } {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz ? { timeZone: tz } : {};
  } catch {
    return {};
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /**
   * Sent as JSON; a `Blob` is sent as it is, with its own type (a recording); `FormData` as
   * multipart, the browser writing its type and boundary (a chat upload).
   */
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  /** Send `x-space-id` (default true). Host-level routes ignore it. */
  space?: boolean;
  signal?: AbortSignal;
  /** Outlives the page: a request sent while the tab closes (hang up a call) is still delivered. */
  keepalive?: boolean;
}

/** The only place in the app that issues HTTP requests (through the transport switch). */
export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  const form = typeof FormData !== "undefined" && opts.body instanceof FormData ? opts.body : null;
  const raw = typeof Blob !== "undefined" && opts.body instanceof Blob ? opts.body : null;
  if (opts.body !== undefined && !form)
    headers["content-type"] = raw ? raw.type || "application/octet-stream" : "application/json";
  if (opts.space !== false) {
    const space = getActiveSpaceId();
    if (space) headers["x-space-id"] = space;
  }
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) qs.set(k, String(v));
  const url = `${apiBase()}${path}${qs.size > 0 ? `?${qs.toString()}` : ""}`;

  let res: Response;
  try {
    res = await transportFetch(url, {
      method: opts.method ?? "GET",
      credentials: "include",
      headers,
      ...(opts.body !== undefined ? { body: form ?? raw ?? JSON.stringify(opts.body) } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.keepalive ? { keepalive: true } : {}),
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    throw notify(new ApiError(0, "network_error", "Cannot reach the server"), path);
  }

  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let parsed: unknown = undefined;
  if (text !== "") {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
  }
  if (!res.ok) throw notify(failureOf(res, parsed), path);
  return parsed as T;
}

/** The error a failed response stands for, with the server's `retry-after` when it sent one. */
function failureOf(res: Response, parsed: unknown): ApiError {
  // No error body at all from a 5xx: the dev proxy (or a gateway) answered for an API that is
  // down or restarting. Say so, rather than "request failed".
  if (parsed === undefined && UNREACHABLE.has(res.status))
    return new ApiError(res.status, "network_error", "Cannot reach the server");
  const err = parseErrorBody(res.status, parsed);
  const retryAfterS = retryAfterOf(res);
  return retryAfterS === undefined
    ? err
    : new ApiError(err.status, err.code, err.message, err.details, { retryAfterS });
}

function notify(err: ApiError, path: string): ApiError {
  for (const fn of errorListeners) {
    try {
      fn(err, path);
    } catch {
      /* a listener never breaks the request that failed */
    }
  }
  return err;
}
