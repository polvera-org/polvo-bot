/*
 * The forms server (polvo-cloud), as the waitlist sees it. JSON in, JSON out:
 *
 *   step 1:  POST <base>/f/<slug>            { ...answers, ...hidden, _gotcha }
 *            → 201 { token, nextStep }
 *   later:   POST <base>/f/<slug>/s/<token>  { _step, ...answers }
 *            → 201 { token, nextStep }, or { completed: true } after the last step
 *
 * Unanswered fields are left out (the server stores them as empty). Errors: 403 origin not
 * allowed, 409 a step out of order or a finished submission, or on step 1 `{ code:
 * "already_joined" }` when the email is already on the list, 410 the token expired (start again),
 * 422 invalid answers, 429 too many requests. The whole contract is in this file.
 *
 * The client only ever sends the steps in order, so a 409 on a step sent with a token means the
 * server already holds it (the visitor went Back, or the reply was lost): the wizard moves on, and
 * on the last step treats the submission as finished. A request that takes longer than
 * FORMS_TIMEOUT_MS is dropped and fails like a lost connection.
 */
import type { Answer } from "./form";

/** `VITE_FORMS_API` at build time; the public forms server otherwise. */
export const FORMS_API = formsApi(import.meta.env.VITE_FORMS_API);

export function formsApi(configured: unknown): string {
  const base =
    typeof configured === "string" && configured.trim() !== ""
      ? configured.trim()
      : "https://api.polvo.work";
  return base.replace(/\/+$/, "");
}

export interface StepPayload {
  slug: string;
  step: number;
  answers: Record<string, Answer>;
  /** What the page captured without asking; sent with step 1 only. */
  hidden: Record<string, string | null>;
  /** The honeypot field and what is in it (empty unless a bot filled it); sent with step 1. */
  honeypot?: { name: string; value: string };
}

export class FormsError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** The server's error code, such as `already_joined`, when it sent one. */
    readonly code?: string,
  ) {
    super(message);
    this.name = "FormsError";
  }
}

/**
 * Saves one step and resolves with the submission's token (the same one after the last step,
 * where the server sends none). Without a token it starts a new submission.
 */
export type SaveStep = (payload: StepPayload, token: string | null) => Promise<string>;

function filled(values: Record<string, Answer | string | null>) {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null));
}

export function stepRequest(base: string, payload: StepPayload, token: string | null) {
  const url = token
    ? `${base}/f/${payload.slug}/s/${encodeURIComponent(token)}`
    : `${base}/f/${payload.slug}`;
  const body = token
    ? { _step: payload.step, ...filled(payload.answers) }
    : {
        ...filled(payload.hidden),
        ...filled(payload.answers),
        ...(payload.honeypot ? { [payload.honeypot.name]: payload.honeypot.value } : {}),
      };
  return { url, body };
}

/** How long one save may take before the visitor is told it failed and can try again. */
export const FORMS_TIMEOUT_MS = 15_000;

function timedOut(error: unknown): boolean {
  /* a DOMException, which not every runtime makes an Error */
  const name = typeof error === "object" && error !== null && "name" in error ? error.name : null;
  return name === "TimeoutError" || name === "AbortError";
}

export function createClient(
  base: string = FORMS_API,
  fetcher: typeof fetch = fetch,
  timeoutMs: number = FORMS_TIMEOUT_MS,
): SaveStep {
  return async (payload, token) => {
    const { url, body } = stepRequest(base, payload, token);
    let res: Response;
    try {
      res = await fetcher(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
        credentials: "omit",
        keepalive: true,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new FormsError(timedOut(error) ? "timeout" : "network");
    }
    const reply: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const code =
        reply && typeof reply === "object" && "code" in reply && typeof reply.code === "string"
          ? reply.code
          : undefined;
      throw new FormsError(`status ${res.status}`, res.status, code);
    }
    const next =
      reply && typeof reply === "object" && "token" in reply && typeof reply.token === "string"
        ? reply.token
        : token;
    if (!next) throw new FormsError("no token");
    return next;
  };
}
