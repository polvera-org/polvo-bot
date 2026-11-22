// The credential broker (agent's computer design 4.2-4.4, gap G7): a route on the MCP tool
// proxy's listener that lends the space's GitHub token to git's credential helper and to the `gh`
// shim, for one command. The token is decrypted only inside the store's `lendToken` callback and
// goes straight into one answer; it is never put in the run's env, a file, a log or an error.
//
// Wire format (the helper and the shim in deploy/agent/ must match it):
//
//   POST /broker/git-credential
//   Authorization: Bearer <run broker token: 64 hex, read from $POLVO_BROKER_TOKEN_FILE>
//   Content-Type: text/plain
//
//   protocol=https
//   host=github.com            (or api.github.com)
//   path=owner/repo.git        (optional; git sends it with credential.useHttpPath)
//
// The body is git's credential protocol: `key=value` lines, ended by a blank line or the end of
// the body, at most 4 KiB. Unknown keys are ignored. The helper can pipe git's stdin through as is.
//
//   200  text/plain   username=x-access-token\npassword=<token>\n
//        git's helper prints it unchanged; the gh shim takes `password=` as GH_TOKEN for one exec.
//   400  error=<what>  the body is not a credential request (no host, not https, a bad path)
//   401  error=unauthorized   no live broker token (unknown, revoked, or the run ended)
//   403  error=<what>  a host other than github.com or api.github.com, or a repository that is not
//                      one of the run's folders, or no path and no default credential, or a host
//                      outside the credential's own `allowedHosts`, or a `basic` credential
//   405  POST only     408  the body took too long     413  the body is over 4 KiB
//   429  the run's lend cap is reached     503  the lend failed
//
// The method and the bearer are checked before the body is read; a refusal then, an oversized
// body and a slow one are answered and the connection is closed, never drained.
//
// On anything but 200 the helper prints nothing (git then fails the command) and the shim runs
// no gh. No answer but 200 carries a secret.
//
// Rules: the bearer is compared in constant time (sha256, `timingSafeEqual`); a run gets a token
// only with the `credential` grant and never when it is untrusted; a token lends only its own
// space's credentials; at most `maxLendsPerRun` lends; every lend is a log line (run, host,
// repository) and the first lend of each (host, repository) in a run is an audit row
// `computer.credential`. Never a header, a body or the token.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chown, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { Logger, RunComputer, SpaceRef } from "@polvo/kernel";

import type { EngineAudit } from "../audit/index.js";
import type { SecretRedactor } from "../redact/index.js";
import type { CredentialStore } from "../secrets/index.js";

export const BROKER_PATH = "/broker/git-credential";
/** The hosts a lent token may be asked for (design 4.2). */
export const BROKER_HOSTS = ["github.com", "api.github.com"] as const;
/** Lends per run (design 4.2). */
export const BROKER_MAX_LENDS = 600;
export const BROKER_AUDIT_ACTION = "computer.credential";

const MAX_BODY = 4096;
/** How long the body may take to arrive (review m2). */
export const BROKER_BODY_TIMEOUT_MS = 5000;
const BEARER = /^Bearer ([0-9a-f]{64})$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** What the runner (step A6) tells the broker about one run. */
export interface BrokerGrant {
  space: SpaceRef;
  runId: string;
  agentId: string;
  /** The run's computer grants. No token without `box` and `credential`. */
  computer: RunComputer | null | undefined;
  /** An untrusted run never gets a token, whatever `computer` says. */
  untrusted: boolean;
  /** The run's folders: `owner/name` of the GitHub remote, and that folder's push credential. */
  repos: readonly { repo: string; credentialId: string }[];
  /** Lent when the request names no repository (gh in a scratch run). Null: such asks are refused. */
  defaultCredentialId: string | null;
}

export interface IssuedBrokerToken {
  /** 64 hex characters. Goes to the run in a 0600 file only; never env, argv or a log. */
  token: string;
  revoke(): void;
}

export interface CredentialBroker {
  /** A token for the run, or null when the run may not borrow the credential. */
  issue(grant: BrokerGrant): IssuedBrokerToken | null;
  /** Revokes every token of a run (the run's network closed). */
  revokeRun(runId: string): void;
  /** Serves `POST /broker/git-credential`. Mounted on the tool proxy's listener. */
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
  /** Live tokens. */
  readonly size: number;
}

export interface CredentialBrokerDeps {
  lend: CredentialStore["lendToken"];
  audit: Pick<EngineAudit, "record">;
  redactor: Pick<SecretRedactor, "redactError">;
  log: Logger;
  /** Default `BROKER_HOSTS`. */
  hosts?: readonly string[];
  /** Default `BROKER_MAX_LENDS`. */
  maxLendsPerRun?: number;
  /** Default `BROKER_BODY_TIMEOUT_MS`. */
  bodyTimeoutMs?: number;
}

interface Live {
  hash: Buffer;
  grant: BrokerGrant;
  lends: number;
  audited: Set<string>;
}

const digest = (token: string) => createHash("sha256").update(token).digest();

/** `owner/repo` from what git sends as `path`, or null when it is not one. */
export function repoOfPath(path: string): string | null {
  let p = path.trim().replace(/^\/+/, "").replace(/\/+$/, "");
  if (p.toLowerCase().endsWith(".git")) p = p.slice(0, -4);
  return REPO.test(p) && !p.split("/").some((s) => s === "." || s === "..") ? p.toLowerCase() : null;
}

/** Git's credential protocol: `key=value` lines up to the first blank line. */
export function parseCredentialRequest(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of body.split("\n")) {
    const l = line.replace(/\r$/, "");
    if (l === "") break;
    const eq = l.indexOf("=");
    if (eq <= 0) continue;
    const key = l.slice(0, eq);
    if (!out.has(key)) out.set(key, l.slice(eq + 1));
  }
  return out;
}

/**
 * Writes a run's broker token to `path`, mode 0600, refusing a file that is already there (so a
 * planted symlink is not followed). `owner`: the run user, when the API runs as another uid.
 */
export async function writeBrokerTokenFile(
  path: string,
  token: string,
  owner?: { uid: number; gid: number } | null,
): Promise<void> {
  await writeFile(path, token, { mode: 0o600, flag: "wx" });
  if (owner) await chown(path, owner.uid, owner.gid);
}

export function createCredentialBroker(deps: CredentialBrokerDeps): CredentialBroker {
  const hosts = new Set((deps.hosts ?? BROKER_HOSTS).map((h) => h.toLowerCase()));
  const maxLends = deps.maxLendsPerRun ?? BROKER_MAX_LENDS;
  const bodyTimeoutMs = deps.bodyTimeoutMs ?? BROKER_BODY_TIMEOUT_MS;
  const live = new Map<string, Live>(); // sha256(token) hex -> grant

  const find = (token: string): Live | null => {
    const hash = digest(token);
    const l = live.get(hash.toString("hex"));
    return l && timingSafeEqual(l.hash, hash) ? l : null;
  };

  function text(res: ServerResponse, status: number, body: string): void {
    if (res.writableEnded) return;
    res.writeHead(status, {
      "content-type": "text/plain; charset=utf-8",
      "content-length": Buffer.byteLength(body),
      "cache-control": "no-store",
    });
    res.end(body);
  }

  /** Answers and closes the connection without reading what is left of the body (review m2). */
  function refuse(req: IncomingMessage, res: ServerResponse, status: number, body: string): void {
    if (!res.headersSent) res.setHeader("connection", "close");
    text(res, status, body);
    if (res.writableFinished) req.destroy();
    else res.once("finish", () => req.destroy());
  }

  /** At most `MAX_BODY` bytes within `bodyTimeoutMs`; stops reading the moment either is passed. */
  function readBody(req: IncomingMessage): Promise<{ body: string } | { fail: "too_large" | "timeout" | "error" }> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let done = false;
      const finish = (v: { body: string } | { fail: "too_large" | "timeout" | "error" }) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        req.off("data", onData);
        if ("fail" in v) req.pause();
        resolve(v);
      };
      const timer = setTimeout(() => finish({ fail: "timeout" }), bodyTimeoutMs);
      const onData = (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY) finish({ fail: "too_large" });
        else chunks.push(c);
      };
      req.on("data", onData);
      req.on("end", () => finish({ body: Buffer.concat(chunks).toString("utf8") }));
      req.on("error", () => finish({ fail: "error" }));
    });
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== "POST") return refuse(req, res, 405, "error=POST only\n");
    // The bearer is in a header: checked before a byte of the body is read.
    const token = BEARER.exec(req.headers.authorization ?? "")?.[1];
    const l = token ? find(token) : null;
    if (!l) return refuse(req, res, 401, "error=unauthorized\n");
    const read = await readBody(req);
    if ("fail" in read && read.fail === "too_large") return refuse(req, res, 413, "error=request too large\n");
    if ("fail" in read && read.fail === "timeout") return refuse(req, res, 408, "error=request too slow\n");
    if ("fail" in read) return refuse(req, res, 400, "error=the request could not be read\n");
    const raw = read.body;

    const ask = parseCredentialRequest(raw);
    const host = (ask.get("host") ?? "").toLowerCase();
    if (ask.get("protocol") !== "https" || !host)
      return text(res, 400, "error=an https host is needed\n");
    const { grant } = l;
    if (!hosts.has(host)) {
      deps.log.warn({ runId: grant.runId, host: host.slice(0, 200) }, "broker refused a host");
      return text(res, 403, "error=this host gets no credential\n");
    }
    const path = ask.get("path");
    let repo: string | null = null;
    let credentialId: string | null;
    if (path !== undefined && path !== "") {
      repo = repoOfPath(path);
      if (!repo) return text(res, 400, "error=the path is not owner/repo\n");
      credentialId = grant.repos.find((r) => r.repo.toLowerCase() === repo)?.credentialId ?? null;
      if (!credentialId) {
        deps.log.warn({ runId: grant.runId, host, repo }, "broker refused a repository");
        return text(res, 403, "error=this repository is not one of the run's folders\n");
      }
    } else {
      credentialId = grant.defaultCredentialId;
      if (!credentialId) return text(res, 403, "error=name the repository\n");
    }

    if (l.lends >= maxLends) {
      deps.log.warn({ runId: grant.runId, lends: l.lends }, "broker lend cap reached");
      return text(res, 429, "error=this run has borrowed the credential too many times\n");
    }
    l.lends += 1;

    try {
      await deps.lend(grant.space, credentialId, host, (lent) => {
        text(res, 200, `username=${lent.username}\npassword=${lent.token}\n`);
        return Promise.resolve();
      });
    } catch (err) {
      // Review M2: the credential's own host list, or a type never lent (a user's password).
      const code = (err as { code?: unknown } | null)?.code;
      if (code === "host_not_allowed" || code === "wrong_type") {
        deps.log.warn({ runId: grant.runId, host, repo, reason: code }, "broker refused a credential");
        return text(
          res,
          403,
          code === "host_not_allowed"
            ? "error=the credential is not allowed for this host\n"
            : "error=this credential cannot be lent\n",
        );
      }
      deps.log.error(
        { runId: grant.runId, host, repo, err: deps.redactor.redactError(err) },
        "broker lend failed",
      );
      return text(res, 503, "error=the credential could not be lent\n");
    }
    deps.log.info({ runId: grant.runId, host, repo, lends: l.lends }, "credential lent");
    const key = `${host} ${repo ?? ""}`;
    if (!l.audited.has(key)) {
      l.audited.add(key);
      await deps.audit.record(grant.space, {
        actor: { kind: "agent", ref: grant.agentId },
        action: BROKER_AUDIT_ACTION,
        target: grant.runId,
        detail: { runId: grant.runId, host, repository: repo },
      });
    }
  }

  return {
    issue(grant) {
      if (grant.untrusted || !grant.computer?.box || !grant.computer.credential) return null;
      const token = randomBytes(32).toString("hex");
      const hash = digest(token);
      const key = hash.toString("hex");
      live.set(key, { hash, grant, lends: 0, audited: new Set() });
      return { token, revoke: () => void live.delete(key) };
    },
    revokeRun(runId) {
      for (const [key, l] of live) if (l.grant.runId === runId) live.delete(key);
    },
    handle,
    get size() {
      return live.size;
    },
  };
}
