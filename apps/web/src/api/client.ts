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
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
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

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  /** Send `x-space-id` (default true). Host-level routes ignore it. */
  space?: boolean;
  signal?: AbortSignal;
}

/** The only place in the app that issues HTTP requests (through the transport switch). */
export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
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
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    throw new ApiError(0, "network_error", "Cannot reach the server");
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
  if (!res.ok) throw parseErrorBody(res.status, parsed);
  return parsed as T;
}
