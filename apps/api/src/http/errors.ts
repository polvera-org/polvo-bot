// The API error contract: every error answers `{ error: { code, message, details? } }` with the
// status from shared's `API_ERROR_STATUS`. Package errors are mapped here and nowhere else, so a
// route only throws. Ported from ref-a `lib/errors.ts` and the error handler of `app.ts`.
import { AutomationError } from "@polvo/automations";
import { CodedError } from "@polvo/base";
import { EngineError, HarnessLoginError } from "@polvo/engine";
import type { EngineErrorCode, HarnessLoginErrorCode } from "@polvo/engine";
import { KernelError, PluginConfigError } from "@polvo/kernel";
import type { KernelErrorCode } from "@polvo/kernel";
import type { AssistResult } from "@polvo/router";
import { API_ERROR_STATUS } from "@polvo/shared";
import type { ApiErrorBody, ApiErrorCode } from "@polvo/shared";
import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import { hasZodFastifySchemaValidationErrors } from "fastify-type-provider-zod";
import { ZodError } from "zod";

/** Every code the API sends is in shared's list (`csrf_forbidden` moved there at integration). */
export type ErrorCode = ApiErrorCode;

export function statusOf(code: ErrorCode): number {
  return API_ERROR_STATUS[code];
}

export function errorBody(code: ErrorCode, message: string, details?: unknown): ApiErrorBody {
  return {
    error: { code, message, ...(details === undefined ? {} : { details }) },
  };
}

/** Thrown by routes; the error handler answers it as is. */
export class ApiError extends CodedError<ErrorCode, unknown> {
  readonly status: number;
  constructor(
    code: ErrorCode,
    message: string,
    details?: unknown,
    status?: number,
    options: { cause?: unknown } = {},
  ) {
    super(code, message, { ...options, details });
    this.name = "ApiError";
    this.status = status ?? statusOf(code);
  }
  /** Fastify's and `@polvo/pages`' error handlers read this name. */
  get statusCode(): number {
    return this.status;
  }
}

export const notFound = (what = "That"): ApiError => new ApiError("not_found", `${what} was not found.`);
/** A 404 that names nothing: the voice listener answers it for every path and refused call alike. */
export const PLAIN_NOT_FOUND = "Not found.";
export const conflict = (message: string, details?: unknown): ApiError =>
  new ApiError("conflict", message, details);
export const invalid = (message: string, details?: unknown): ApiError =>
  new ApiError("validation_error", message, details);

/** A failed help call: no key is 503 `not_configured`; anything else is the model's fault. */
export function assistFailure(r: Extract<AssistResult, { ok: false }>): ApiError {
  if (r.reason === "unavailable")
    return new ApiError(
      "not_configured",
      "Writing help needs an OpenRouter key, and none is set. Write it yourself, or add a key in Settings.",
    );
  if (r.reason === "invalid_input") return invalid("That is too long for the helper. Shorten it and try again.");
  return new ApiError("upstream_error", "The helper did not answer. Try again, or write it by hand.");
}

const ENGINE_CODES: Record<EngineErrorCode, ErrorCode> = {
  not_found: "not_found",
  busy: "conflict",
  invalid: "validation_error",
  shutting_down: "service_unavailable",
  agent_unavailable: "conflict",
  harness_unavailable: "conflict",
  workspace_unavailable: "conflict",
  unsaved_work: "conflict",
  not_a_chat: "conflict",
  no_checkout: "conflict",
  refused: "conflict",
  unavailable: "conflict",
  conflict: "conflict",
  default_chat: "conflict",
  child_chat: "conflict",
  lead_chat: "conflict",
  archived: "conflict",
  agent_deleted: "conflict",
  closed: "conflict",
  child_busy: "conflict",
  not_open: "conflict",
  wrong_kind: "conflict",
};

const KERNEL_CODES: Partial<Record<KernelErrorCode, ErrorCode>> = {
  unknown_plugin: "not_found",
  unknown_action: "not_found",
  requirement_disabled: "conflict",
  invalid_config: "validation_error",
  unknown_space: "service_unavailable",
};

const AUTOMATION_CODES: Record<AutomationError["code"], ErrorCode> = {
  not_found: "not_found",
  invalid_graph: "validation_error",
  already_running: "conflict",
  over_budget: "conflict",
  wrong_state: "conflict",
  plugin_disabled: "conflict",
  edited: "conflict",
  agent_deleted: "conflict",
  space_closed: "service_unavailable",
  invalid_input: "validation_error",
};

/** Errors of the engine's credential store, by `code` (they share no base class). */
const CREDENTIAL_CODES: Record<string, ErrorCode> = {
  CredentialsNotConfiguredError: "not_configured",
  CredentialNotFoundError: "not_found",
  SlotEmptyError: "conflict",
  CredentialNotGrantedError: "forbidden",
  CredentialTypeError: "validation_error",
};

export const SETTINGS_ISSUES_MESSAGE = "Some settings need another look.";

const HARNESS_LOGIN_CODES: Record<HarnessLoginErrorCode, ErrorCode> = {
  unavailable: "conflict",
  not_installed: "conflict",
  busy: "conflict",
  no_session: "not_found",
  not_waiting: "conflict",
  bad_code: "validation_error",
};

/** Turns anything a route threw into an {@link ApiError}, or null for an unexpected error. */
export function toApiError(err: unknown): ApiError | null {
  if (err instanceof ApiError) return err;
  if (err instanceof PluginConfigError)
    return new ApiError("validation_error", SETTINGS_ISSUES_MESSAGE, { issues: err.issues });
  if (err instanceof KernelError) {
    const code = KERNEL_CODES[err.code];
    return code ? new ApiError(code, err.message) : null;
  }
  if (err instanceof EngineError) {
    const code = ENGINE_CODES[err.code];
    return new ApiError(code, err.message, err.detail ? { reason: err.code, ...err.detail } : { reason: err.code });
  }
  // A sign-in's refusals: fixed sentences that never repeat the pasted code.
  if (err instanceof HarnessLoginError)
    return new ApiError(
      HARNESS_LOGIN_CODES[err.code],
      err.message,
      err.code === "bad_code" ? { reason: err.code, issues: [{ key: "code", message: err.message }] } : { reason: err.code },
    );
  if (err instanceof AutomationError) {
    const code = AUTOMATION_CODES[err.code];
    return new ApiError(
      code,
      err.message,
      err.issues.length ? { reason: err.code, issues: err.issues } : { reason: err.code },
    );
  }
  if (err instanceof Error && err.name in CREDENTIAL_CODES) {
    const code = CREDENTIAL_CODES[err.name]!;
    const message =
      code === "not_configured"
        ? "Saving logins is not set up on this server (CREDENTIALS_MASTER_KEY)."
        : err.message;
    return new ApiError(code, message);
  }
  if (err instanceof ZodError)
    return new ApiError("validation_error", "The request is not valid.", { issues: err.issues });
  return null;
}

/** The app's error handler. Unexpected errors are logged and answered without detail. */
export function handleError(err: FastifyError, req: FastifyRequest, reply: FastifyReply) {
  if (hasZodFastifySchemaValidationErrors(err)) {
    return reply.code(400).send(
      errorBody("validation_error", "The request is not valid.", {
        issues: err.validation.map((v) => ({
          path: v.instancePath,
          message: v.message ?? "invalid",
        })),
      }),
    );
  }
  const mapped = toApiError(err);
  if (mapped) {
    if (mapped.status >= 500) req.log.warn({ err }, "request failed");
    return reply.code(mapped.status).send(errorBody(mapped.code, mapped.message, mapped.details));
  }
  const status = typeof err.statusCode === "number" ? err.statusCode : 500;
  if (status >= 400 && status < 500) {
    const code: ErrorCode =
      status === 401
        ? "unauthenticated"
        : status === 403
          ? "forbidden"
          : status === 404
            ? "not_found"
            : status === 409
              ? "conflict"
              : status === 429
                ? "rate_limited"
                : "validation_error";
    return reply.code(status).send(errorBody(code, err.message));
  }
  req.log.error({ err }, "unhandled error");
  return reply.code(500).send(errorBody("internal", "Something went wrong on the server."));
}
