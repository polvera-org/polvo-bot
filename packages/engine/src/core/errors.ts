// Errors the engine throws to its callers (the API, automations through the service keys). Each
// has a stable `code`, and a message that is safe to show: no stack, no secret, no host path.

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
  | "refused";

export class EngineError extends Error {
  readonly code: EngineErrorCode;
  readonly detail: Record<string, unknown> | undefined;
  constructor(code: EngineErrorCode, message: string, detail?: Record<string, unknown>) {
    super(message);
    this.name = "EngineError";
    this.code = code;
    this.detail = detail;
  }
}

export const isEngineError = (err: unknown, code?: EngineErrorCode): err is EngineError =>
  err instanceof EngineError && (code === undefined || err.code === code);
