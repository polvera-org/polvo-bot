/** Ported from ref-a `packages/shared/src/errors.ts`. */

/** Error code -> HTTP status. Source of truth for the API error contract. */
export const API_ERROR_STATUS = {
  validation_error: 400,
  unauthenticated: 401,
  forbidden: 403,
  space_forbidden: 403,
  /** A state-changing request from another origin than the app's own (CSRF). */
  csrf_forbidden: 403,
  not_found: 404,
  /** A method the address does not take (a static folder takes GET and HEAD only). */
  method_not_allowed: 405,
  conflict: 409,
  rate_limited: 429,
  not_implemented: 501,
  internal: 500,
  upstream_error: 502,
  service_unavailable: 503,
  not_configured: 503,
} as const;

export type ApiErrorCode = keyof typeof API_ERROR_STATUS;

/** Every API error response body. */
export interface ApiErrorBody {
  error: { code: ApiErrorCode; message: string; details?: unknown };
}
