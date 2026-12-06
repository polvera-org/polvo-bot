/*
 * The forms server, as the waitlist sees it. One endpoint, `POST <base>/f/waitlist`:
 *
 *   step 1:  { form, version, step, answers, hidden }          → { token }
 *   later:   { form, version, step, answers, hidden, token }   → { token }  (same submission)
 *
 * The last step also sends `complete: true`. `hidden` is what the page captured without asking
 * (capture.ts) plus `last_step`. The whole contract is in this file, so a change on the server is
 * a change here.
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
  form: string;
  version: number;
  step: number;
  answers: Record<string, Answer>;
  hidden: Record<string, string | null>;
  complete?: boolean;
}

export class FormsError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "FormsError";
  }
}

export type SaveStep = (payload: StepPayload, token: string | null) => Promise<string>;

/**
 * Saves one step and resolves with the submission's token. Without a token it starts a new
 * submission; with one it updates that submission.
 */
export function createClient(base: string = FORMS_API, fetcher: typeof fetch = fetch): SaveStep {
  return async (payload, token) => {
    let res: Response;
    try {
      res = await fetcher(`${base}/f/waitlist`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(token ? { ...payload, token } : payload),
        credentials: "omit",
        keepalive: true,
      });
    } catch {
      throw new FormsError("network");
    }
    if (!res.ok) throw new FormsError(`status ${res.status}`, res.status);
    const body: unknown = await res.json().catch(() => null);
    const next =
      body && typeof body === "object" && "token" in body && typeof body.token === "string"
        ? body.token
        : token;
    if (!next) throw new FormsError("no token");
    return next;
  };
}
