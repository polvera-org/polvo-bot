// Downloads for the harness installer: the vendor's HTTPS URL only, streamed to a file on the
// install volume while it is hashed, with a stall timeout and a size cap. The API process (the
// service user `polvo`) fetches; the per-uid firewall and the egress proxy apply to the pool uids
// only, so nothing here goes through an agent's egress rules.
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { CodedError } from "@polvo/base";

export type InstallFailureKind = "network" | "http" | "integrity" | "disk" | "run" | "other";

/** A failure the owner can read, with what to do. `kind` (its code) is for tests and the log. */
export class InstallFailure extends CodedError<InstallFailureKind> {
  constructor(kind: InstallFailureKind, message: string, options: { cause?: unknown } = {}) {
    super(kind, message, options);
    this.name = "InstallFailure";
  }
  get kind(): InstallFailureKind {
    return this.code;
  }
}

const NETWORK_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

/** The `code` of an error or of any error in its `cause` chain. */
function codesOf(err: unknown): string[] {
  const out: string[] = [];
  for (let e: unknown = err, i = 0; e && typeof e === "object" && i < 5; i++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string") out.push(code);
    e = (e as { cause?: unknown }).cause;
  }
  return out;
}

export const isDiskFull = (err: unknown): boolean =>
  codesOf(err).some((c) => c === "ENOSPC" || c === "EDQUOT");

export interface FetchOptions {
  /** `fetch` (tests: none needed, they serve on loopback). */
  fetch?: typeof fetch;
  /** No byte for this long: the download is given up. */
  stallMs: number;
  /** The scheme every URL and every redirect must keep: `https:` in production. */
  scheme: string;
}

async function get(url: string, o: FetchOptions, signal: AbortSignal): Promise<Response> {
  const host = new URL(url).host;
  if (new URL(url).protocol !== o.scheme)
    throw new InstallFailure("other", `Refused to download from ${host}: not ${o.scheme}//.`);
  let res: Response;
  try {
    res = await (o.fetch ?? fetch)(url, { redirect: "follow", signal });
  } catch (err) {
    if (
      signal.aborted ||
      codesOf(err).some((c) => NETWORK_CODES.has(c)) ||
      err instanceof TypeError
    )
      throw new InstallFailure(
        "network",
        `Could not reach ${host}. Check that this server can reach the internet, then try again.`,
      );
    throw err;
  }
  if (new URL(res.url || url).protocol !== o.scheme) {
    await res.body?.cancel();
    throw new InstallFailure(
      "other",
      `${host} redirected the download away from ${o.scheme}//. Nothing was changed.`,
    );
  }
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    throw new InstallFailure(
      "http",
      `${host} answered ${res.status} for ${new URL(url).pathname}. The pinned version may no longer be served; try again later.`,
    );
  }
  return res;
}

/** A timer that aborts when nothing arrives for `ms`; `kick()` on every chunk. */
function stallGuard(ms: number): { signal: AbortSignal; kick(): void; done(): void } {
  const ac = new AbortController();
  let t = setTimeout(() => ac.abort(), ms);
  return {
    signal: ac.signal,
    kick() {
      clearTimeout(t);
      t = setTimeout(() => ac.abort(), ms);
    },
    done: () => clearTimeout(t),
  };
}

/** A small file (a manifest, a signature), read whole. Refused above `maxBytes`. */
export async function fetchBytes(url: string, maxBytes: number, o: FetchOptions): Promise<Buffer> {
  const guard = stallGuard(o.stallMs);
  try {
    const res = await get(url, o, guard.signal);
    const chunks: Buffer[] = [];
    let n = 0;
    try {
      for await (const c of Readable.fromWeb(res.body as never) as AsyncIterable<Buffer>) {
        guard.kick();
        n += c.length;
        if (n > maxBytes)
          throw new InstallFailure(
            "integrity",
            `${new URL(url).pathname} is larger than expected. Nothing was changed.`,
          );
        chunks.push(c);
      }
    } catch (err) {
      if (err instanceof InstallFailure) throw err;
      throw new InstallFailure(
        "network",
        `The download from ${new URL(url).host} stopped. Try again.`,
        { cause: err },
      );
    }
    return Buffer.concat(chunks);
  } finally {
    guard.done();
  }
}

/**
 * Streams `url` into `file` (created 0600) and answers its SHA-256 and size. `onBytes` sees the
 * running count and the announced total. Refused above `maxBytes`.
 */
export async function fetchToFile(
  url: string,
  file: string,
  maxBytes: number,
  o: FetchOptions,
  onBytes: (received: number, total: number | null) => void,
): Promise<{ sha256: string; bytes: number }> {
  const guard = stallGuard(o.stallMs);
  const host = new URL(url).host;
  try {
    const res = await get(url, o, guard.signal);
    const announced = Number(res.headers.get("content-length"));
    const total = Number.isFinite(announced) && announced > 0 ? announced : null;
    if (total !== null && total > maxBytes) {
      await res.body?.cancel();
      throw new InstallFailure(
        "integrity",
        `The download from ${host} is larger than expected. Nothing was changed.`,
      );
    }
    const hash = createHash("sha256");
    let n = 0;
    onBytes(0, total);
    try {
      await pipeline(
        Readable.fromWeb(res.body as never),
        async function* (src: AsyncIterable<Buffer>) {
          for await (const c of src) {
            guard.kick();
            n += c.length;
            if (n > maxBytes)
              throw new InstallFailure(
                "integrity",
                `The download from ${host} is larger than expected. Nothing was changed.`,
              );
            hash.update(c);
            onBytes(n, total);
            yield c;
          }
        },
        createWriteStream(file, { mode: 0o600 }),
      );
    } catch (err) {
      if (err instanceof InstallFailure || isDiskFull(err)) throw err;
      if (codesOf(err).some((c) => c.startsWith("E") && !NETWORK_CODES.has(c))) throw err;
      throw new InstallFailure("network", `The download from ${host} stopped. Try again.`, {
        cause: err,
      });
    }
    return { sha256: hash.digest("hex"), bytes: n };
  } finally {
    guard.done();
  }
}
