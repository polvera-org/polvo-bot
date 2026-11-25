// Where GitHub keeps CI job logs, and how much of one is read (github-loop design §3.1). The token
// never goes to these hosts: `api.ts` follows the log redirect without it.

/**
 * Where GitHub keeps CI job logs: `GET /actions/jobs/:id/logs` redirects to a signed URL on one of
 * these. The log is fetched there without the token (the URL is its own credential).
 */
export const LOG_HOST_RES: readonly RegExp[] = [
  /^[a-z0-9-]+(\.[a-z0-9-]+)*\.actions\.githubusercontent\.com$/,
  /^[a-z0-9-]+(\.[a-z0-9-]+)*\.blob\.core\.windows\.net$/,
];
/** The log hosts as the plugin page lists them. Never among the token's hosts. */
export const LOG_HOSTS = ["*.actions.githubusercontent.com", "*.blob.core.windows.net"] as const;
export const isLogHost = (host: string): boolean => LOG_HOST_RES.some((re) => re.test(host.toLowerCase()));

/** A CI job's log is read up to this much, its end kept. */
export const JOB_LOG_BYTES = 1024 * 1024;
/** How long reading one CI job's log may take, the redirect and the whole body included. */
export const JOB_LOG_TIMEOUT_MS = 60_000;

/**
 * Reads a body to its end, keeping only its last `max` bytes. `signal` stops the read even where
 * the fetch does not tie the body to it (a stalled log host ends there); it then throws its reason.
 */
export async function lastBytes(res: Response, max: number, signal?: AbortSignal): Promise<string> {
  if (!res.body) return "";
  signal?.throwIfAborted();
  const reader = res.body.getReader();
  // A cancelled read ends as done; `throwIfAborted` below turns that into the signal's error.
  // ignore: the reader is already being dropped, and the signal's reason is what is thrown
  const stop = () => void reader.cancel(signal?.reason).catch(() => undefined);
  signal?.addEventListener("abort", stop, { once: true });
  let kept = Buffer.alloc(0);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      kept = Buffer.concat([kept, Buffer.from(value)]);
      if (kept.length > max * 2) kept = kept.subarray(kept.length - max);
    }
  } finally {
    signal?.removeEventListener("abort", stop);
  }
  signal?.throwIfAborted();
  if (kept.length > max) kept = kept.subarray(kept.length - max);
  return kept.toString("utf8");
}
