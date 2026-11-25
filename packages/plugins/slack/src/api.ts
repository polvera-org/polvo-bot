// The Slack Web API over `fetch`, ported from `cib:packages/slack/src/hub.ts` (no SDK).
//
// A token never lives in this module: every call takes a `TokenSource` that lends the token for
// the length of one request (the kernel's `secrets.use`). Errors carry the method and Slack's
// error code, never the token, the request body or the response body.
import { CodedError, sleep } from "@polvo/base";

export const SLACK_API_BASE = "https://slack.com/api";

export type SlackParams = Record<string, unknown>;
/** Slack bodies are open-ended JSON; callers read the fields they need. */
export interface SlackBody {
  ok: boolean;
  error?: string;
  needed?: string;
  [key: string]: unknown;
}

/** Lends a token for one request. The plugin passes `(fn) => ctx.secrets.use(slot, ...)`. */
export type TokenSource = <T>(fn: (token: string) => Promise<T>) => Promise<T>;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** A failed call. Its `code` is Slack's error code, the same as `slackError`. */
export class SlackApiError extends CodedError<string> {
  constructor(
    readonly method: string,
    /** Slack's `error` field (`invalid_auth`, `channel_not_found`, ...), or `http_<status>`, or `network`. */
    readonly slackError: string,
    readonly status: number | null,
    readonly retryAfterMs: number | null,
    readonly needed: string | null,
  ) {
    super(slackError, `slack ${method}: ${slackError}${needed ? ` (needs ${needed})` : ""}`);
    this.name = "SlackApiError";
  }
  /** Worth another try: rate limited, a server error or the network. */
  get retryable(): boolean {
    return (
      this.retryAfterMs !== null ||
      this.slackError === "ratelimited" ||
      this.slackError === "network" ||
      (this.status !== null && this.status >= 500)
    );
  }
}

/** What the plugin refuses or cannot do itself, apart from a failed Slack call (`SlackApiError`). */
export type SlackErrorCode =
  /** Asked of the plugin while it is switched off. */
  | "switched_off"
  /** An argument the plugin cannot use (a message id that is not Slack's, a size too small). */
  | "invalid_input"
  /** A post failed for a reason other than a Slack answer (`cause` holds it). */
  | "post_failed"
  /** This Node cannot open the Socket Mode connection. */
  | "unsupported";

export class SlackError extends CodedError<SlackErrorCode> {
  constructor(code: SlackErrorCode, message: string, options: { cause?: unknown } = {}) {
    super(code, message, options);
    this.name = "SlackError";
  }
}

/** Token problems: retrying changes nothing until the owner pastes a new token. */
export const AUTH_ERRORS = new Set([
  "invalid_auth",
  "not_authed",
  "account_inactive",
  "token_revoked",
  "token_expired",
  "not_allowed_token_type",
  "missing_scope",
  "no_permission",
  "team_access_not_granted",
  "invalid_token",
]);

export const isAuthError = (err: unknown): err is SlackApiError =>
  err instanceof SlackApiError && AUTH_ERRORS.has(err.slackError);

export interface SlackApiOptions {
  base?: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  /** Retries for a retryable failure. Default 3. */
  retries?: number;
}

export interface SlackApi {
  call(method: string, params: SlackParams, token: TokenSource): Promise<SlackBody>;
}

export function createSlackApi(o: SlackApiOptions = {}): SlackApi {
  const base = (o.base ?? SLACK_API_BASE).replace(/\/$/, "");
  const doFetch: FetchLike = o.fetch ?? ((url, init) => fetch(url, init));
  const pause = o.sleep ?? sleep;
  const retries = o.retries ?? 3;

  async function once(method: string, params: SlackParams, token: TokenSource) {
    let res: Response;
    try {
      res = await token((t) =>
        doFetch(`${base}/${method}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${t}`,
            "Content-Type": "application/json; charset=utf-8",
          },
          body: JSON.stringify(params),
        }),
      );
    } catch (err) {
      if (err instanceof SlackApiError) throw err;
      // The message of a network error may echo the request; keep none of it, not even as the
      // cause, so no log line can carry it.
      throw new SlackApiError(method, "network", null, null, null);
    }
    // ignore: a body that is not JSON is reported as the HTTP status just below
    const body = (await res.json().catch(() => null)) as SlackBody | null;
    if (body?.ok) return body;
    const retryAfter = Number(res.headers.get("retry-after"));
    throw new SlackApiError(
      method,
      typeof body?.error === "string" ? body.error : `http_${res.status}`,
      res.status,
      res.headers.has("retry-after") && Number.isFinite(retryAfter) ? retryAfter * 1000 : null,
      typeof body?.needed === "string" ? body.needed : null,
    );
  }

  return {
    async call(method, params, token) {
      for (let attempt = 0; ; attempt++) {
        try {
          return await once(method, params, token);
        } catch (err) {
          if (!(err instanceof SlackApiError) || !err.retryable || attempt >= retries) throw err;
          await pause(err.retryAfterMs ?? Math.min(8_000, 500 * 2 ** attempt));
        }
      }
    },
  };
}
