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

export function createClient(base: string = FORMS_API, fetcher: typeof fetch = fetch): SaveStep {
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
      });
    } catch {
      throw new FormsError("network");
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
