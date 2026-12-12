// Smart HTTP for one granted GitHub repository. The path is rebuilt from the matched owner and
// repo; the only upstream host is github.com. The GitHub token is added on the host and stripped
// from the answer. Redirects are not followed.

import { request as httpsRequest } from "node:https";

import type { RefUpdate } from "./push-policy.js";

const SEG = /^[A-Za-z0-9_.-]+$/;

function repoKey(owner: string, name: string): string | null {
  if (!SEG.test(owner) || !SEG.test(name)) return null;
  if (owner === "." || owner === ".." || name === "." || name === "..") return null;
  return `${owner}/${name}`.toLowerCase();
}

const GIT_PATH =
  /^\/git\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\.git(\/info\/refs|\/git-upload-pack|\/git-receive-pack)$/;

export interface GitTarget {
  repo: string;
  kind: "info" | "upload" | "receive";
  /** Path on github.com, starting with `/owner/repo.git`. */
  path: string;
  search: string;
}

export function parseGitTarget(rawUrl: string): GitTarget | null {
  let url: URL;
  try {
    url = new URL(rawUrl, "http://127.0.0.1");
  } catch {
    // ignore: a path that is not a URL is not a git target
    return null;
  }
  const m = GIT_PATH.exec(url.pathname);
  if (!m) return null;
  const owner = m[1] ?? "";
  const name = m[2] ?? "";
  const suffix = m[3] ?? "";
  const repo = repoKey(owner, name);
  if (!repo) return null;
  const path = `/${owner}/${name}.git${suffix}`;
  if (suffix === "/info/refs") {
    const service = url.searchParams.get("service");
    if (service !== "git-upload-pack" && service !== "git-receive-pack") return null;
    if ([...url.searchParams.keys()].some((k) => k !== "service")) return null;
    return { repo, kind: "info", path, search: `?service=${service}` };
  }
  if (url.search) return null;
  return {
    repo,
    kind: suffix === "/git-receive-pack" ? "receive" : "upload",
    path,
    search: "",
  };
}

export type ReceivePack =
  | { ok: true; updates: RefUpdate[] }
  | { ok: false };

/**
 * Commands before the first flush, after any `shallow` lines a shallow clone sends first. Anything
 * else (a push certificate, a malformed line) is unreadable, and the push is refused.
 */
export function parseReceivePack(body: Buffer): ReceivePack {
  const updates: RefUpdate[] = [];
  let offset = 0;
  let sawFlush = false;
  while (offset + 4 <= body.length) {
    const hex = body.subarray(offset, offset + 4).toString("ascii");
    if (!/^[0-9a-f]{4}$/i.test(hex)) return { ok: false };
    const n = Number.parseInt(hex, 16);
    if (n === 0) {
      sawFlush = true;
      break;
    }
    if (n < 4 || offset + n > body.length) return { ok: false };
    const line = body.subarray(offset + 4, offset + n).toString("utf8").replace(/\n$/, "");
    if (updates.length === 0 && /^shallow [0-9a-f]{40,64}$/i.test(line)) {
      offset += n;
      continue;
    }
    const cmd = line.split("\0")[0] ?? "";
    const ref = /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) (refs\/\S+)$/i.exec(cmd);
    if (!ref) return { ok: false };
    updates.push({ oldSha: (ref[1] ?? "").toLowerCase(), newSha: (ref[2] ?? "").toLowerCase(), ref: ref[3] ?? "" });
    offset += n;
  }
  return sawFlush ? { ok: true, updates } : { ok: false };
}

export function redactBytes(body: Buffer, secret: string): Buffer {
  if (secret.length === 0 || body.length < secret.length) return body;
  const needle = Buffer.from(secret);
  const out = Buffer.from(body);
  let at = 0;
  while ((at = out.indexOf(needle, at)) !== -1) {
    out.fill(0x2a, at, at + needle.length);
    at += needle.length;
  }
  return out;
}

export function redactText(text: string, secret: string): string {
  return secret ? text.split(secret).join("*".repeat(secret.length)) : text;
}

export interface GitForwardInput {
  method: string;
  path: string;
  search: string;
  headers: Record<string, string>;
  body: Buffer | null;
  token: string;
}

export interface GitForwardResult {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

/** `https://github.com` only. A 3xx is returned as-is; the token is not sent again. */
export function forwardGitHub(input: GitForwardInput, maxBody = 32 * 1024 * 1024): Promise<GitForwardResult> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {
      ...input.headers,
      host: "github.com",
      authorization: `Basic ${Buffer.from(`x-access-token:${input.token}`).toString("base64")}`,
    };
    if (input.body) headers["content-length"] = String(input.body.length);
    const req = httpsRequest(
      {
        host: "github.com",
        method: input.method,
        path: `${input.path}${input.search}`,
        headers,
        timeout: 60_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > maxBody) {
            req.destroy(new Error("github answer is too large"));
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => {
          const out: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            if (v === undefined) continue;
            const key = k.toLowerCase();
            if (key === "transfer-encoding" || key === "connection" || key === "set-cookie" || key === "authorization")
              continue;
            out[key] = Array.isArray(v) ? v.join(", ") : v;
          }
          resolve({ status: res.statusCode ?? 502, headers: out, body: Buffer.concat(chunks) });
        });
      },
    );
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("github timed out")));
    req.end(input.body ?? undefined);
  });
}
