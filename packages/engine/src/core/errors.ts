// Errors the engine throws to its callers (the API, automations through the service keys). Each
// has a stable `code`, and a message that is safe to show: no stack, no secret, no host path.
import { CodedError } from "@polvo/base";

export type EngineErrorCode =
  | "not_found"
  | "busy"
  | "invalid"
  | "shutting_down"
  | "agent_unavailable"
  | "harness_unavailable"
  | "workspace_unavailable"
  | "unsaved_work"
  | "not_a_chat"
  | "no_checkout"
  | "refused"
  /** The run cannot be made safe (design §6.1): refused instead of degraded. */
  | "unavailable"
  /** The state moved under the caller, e.g. a pinned ref is no longer at the expected commit. */
  | "conflict"
  // Chats and orchestration. Each is a 409 with `details.reason` = the code.
  /** Not allowed on an agent's default chat (archive, rename). */
  | "default_chat"
  /** Not allowed on a child chat (the owner cannot archive or move it; its lead does). */
  | "child_chat"
  /** Not allowed on a lead chat while it has open children (archive). */
  | "lead_chat"
  /** The chat is archived. */
  | "archived"
  /** The chat's agent was deleted: it takes no new messages. */
  | "agent_deleted"
  /** The child is closed: its copy is removed and it never runs again. */
  | "closed"
  /** The child is running or queued. */
  | "child_busy"
  /** The review item is no longer open. */
  | "not_open"
  /** The review item is of the other kind for this decision. */
  | "wrong_kind";

export class EngineError extends CodedError<EngineErrorCode> {
  constructor(
    code: EngineErrorCode,
    message: string,
    detail?: Record<string, unknown>,
    options: { cause?: unknown } = {},
  ) {
    super(code, message, { ...options, details: detail });
    this.name = "EngineError";
  }
  /** The same object as `details`. The API's mapping spreads it into the response's details. */
  get detail(): Record<string, unknown> | undefined {
    return this.details;
  }
}

/** The refusal for any new work given to an agent its owner paused. `detail.reason` is `paused`. */
export const pausedError = (name: string): EngineError =>
  new EngineError(
    "agent_unavailable",
    `${name} is paused, so it takes no new work. Resume it on its page first.`,
    { reason: "paused" },
  );

export const isEngineError = (err: unknown, code?: EngineErrorCode): err is EngineError =>
  err instanceof EngineError && (code === undefined || err.code === code);
