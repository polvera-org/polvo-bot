// The credential broker (agent's computer design 4.2-4.4, gap G7): a route on the MCP tool
// proxy's listener. The GitHub token is decrypted only inside `lendToken` and used on the host.
// It is never written into an answer, the run's env, a file, a log or an error.
//
//   POST /broker/git-credential
//     403 `error=the credential stays on the host`. Does not call `lend`.
//   GET  /git/github.com/<owner>/<repo>.git/info/refs?service=git-upload-pack|git-receive-pack
//   POST /git/github.com/<owner>/<repo>.git/git-upload-pack|git-receive-pack
//     Broker token as Bearer, or Basic user `x-polvo-broker`. Smart HTTP is forwarded to
//     https://github.com with the GitHub token, which is then redacted. A receive-pack is
//     checked against the ref policy before it is forwarded; one it cannot read is refused.
//   POST /broker/gh            JSON { args, stdin, repo?, branch? }. The host runs gh in an empty
//     folder, never the checkout. Token redacted.
//   POST /broker/push-check    one pre-push line. 200 `ok` or 403. Does not lend.
//
// 401 no live token. 405 wrong method. 408 too slow. 413 too large. 429 lend cap. 503 lend failed.
// Production protection is read per operation. Missing or throwing means on.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chown, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { Logger, RunComputer, SpaceRef } from "@polvo/kernel";

import type { EngineAudit } from "../audit/index.js";
import type { SecretRedactor } from "../redact/index.js";
import type { CredentialStore } from "../secrets/index.js";
import { decideGh, withHead } from "./gh-policy.js";
import {
  forwardGitHub,
  parseGitTarget,
  parseReceivePack,
  redactBytes,
  redactText,
  type GitForwardInput,
  type GitForwardResult,
} from "./git-proxy.js";
import { decideUpdates, type ChildGrant, type PushPolicyInput, type RefUpdate } from "./push-policy.js";

export const BROKER_PATH = "/broker/git-credential";
export const BROKER_GH_PATH = "/broker/gh";
export const BROKER_PUSH_PATH = "/broker/push-check";
/** A pack the proxy will buffer. Larger pushes are refused with a clear limit. */
export const BROKER_GIT_MAX_BODY = 32 * 1024 * 1024;
/** The hosts a lent token may be asked for (design 4.2). */
export const BROKER_HOSTS = ["github.com", "api.github.com"] as const;
/** Lends per run (design 4.2). */
export const BROKER_MAX_LENDS = 600;
export const BROKER_AUDIT_ACTION = "computer.credential";

const MAX_BODY = 4096;
/** How long the body may take to arrive (review m2). */
export const BROKER_BODY_TIMEOUT_MS = 5000;
const BEARER = /^Bearer ([0-9a-f]{64})$/;
const BASIC = /^Basic ([A-Za-z0-9+/=]+)$/;
const TOKEN = /^[0-9a-f]{64}$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
/** A branch name safe to write into a git config file: no quotes, spaces, `..` or a leading `-`. */
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*\.lock$)[A-Za-z0-9._/-]{1,200}(?<![/.])$/;
const UNREADABLE_PUSH = "polvo could not read this push, so it was not sent";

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
  repos: readonly { repo: string; credentialId: string; baseBranch?: string | null }[];
  /** Lent when `gh` names no repository. Null: `gh` is refused. Git always names a repository. */
  defaultCredentialId: string | null;
  /**
   * Set for a child started for a pull request, from the same read as the hook's variables.
   * Null on any other run. Absent on a grant issued before this field: no child limit.
   */
  child?: ChildGrant | null;
}

/**
 * One host `gh` command. It never runs in the run's checkout: `repo` (one of the grant's) and
 * `branch` (what the shim read from the checkout's HEAD, checked) are all it learns of it.
 */
export interface HostGhInput {
  args: string[];
  stdin: string;
  token: string;
  repo: string | null;
  branch: string | null;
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
  /** Serves the broker paths. Mounted on the tool proxy's listener. */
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
  /**
   * The owner's production switch, read for each push and merge. Absent, or a throw: on.
   * Not stored on the token.
   */
  protectProduction?: (space: SpaceRef) => Promise<boolean>;
  /** Extra protected branch names from host config. Never read from the run. */
  protectedBranches?: readonly string[];
  /** Host `gh`. Absent: `POST /broker/gh` is 503, and the token is not lent. */
  runGh?: (o: HostGhInput) => Promise<{
    code: number;
    stdout: string;
    stderr: string;
  }>;
  /** Default: `forwardGitHub`. Tests inject this so nothing is sent to GitHub. */
  gitUpstream?: (input: GitForwardInput) => Promise<GitForwardResult>;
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

  function bytes(
    res: ServerResponse,
    status: number,
    body: Buffer,
    contentType: string,
  ): void {
    if (res.writableEnded) return;
    res.writeHead(status, {
      "content-type": contentType,
      "content-length": body.length,
      "cache-control": "no-store",
    });
    res.end(body);
  }

  /** Stops reading the moment the cap or the timeout is passed. */
  function readLimited(
    req: IncomingMessage,
    max: number,
    timeoutMs: number,
  ): Promise<{ body: Buffer } | { fail: "too_large" | "timeout" | "error" }> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let done = false;
      const finish = (v: { body: Buffer } | { fail: "too_large" | "timeout" | "error" }) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        req.off("data", onData);
        if ("fail" in v) req.pause();
        resolve(v);
      };
      const timer = setTimeout(() => finish({ fail: "timeout" }), timeoutMs);
      const onData = (c: Buffer) => {
        size += c.length;
        if (size > max) finish({ fail: "too_large" });
        else chunks.push(c);
      };
      req.on("data", onData);
      req.on("end", () => finish({ body: Buffer.concat(chunks) }));
      req.on("error", () => finish({ fail: "error" }));
    });
  }

  function readFailed(
    req: IncomingMessage,
    res: ServerResponse,
    read: { body: Buffer } | { fail: "too_large" | "timeout" | "error" },
  ): boolean {
    if (!("fail" in read)) return false;
    if (read.fail === "too_large") refuse(req, res, 413, "error=request too large\n");
    else if (read.fail === "timeout") refuse(req, res, 408, "error=request too slow\n");
    else refuse(req, res, 400, "error=the request could not be read\n");
    return true;
  }

  /** Bearer, or Basic with username `x-polvo-broker`. The password is the broker token, not GitHub's. */
  function tokenOf(header: string | undefined): string | null {
    const bearer = BEARER.exec(header ?? "");
    if (bearer) return bearer[1] ?? null;
    const basic = BASIC.exec(header ?? "");
    if (!basic?.[1]) return null;
    const decoded = Buffer.from(basic[1], "base64").toString("utf8");
    const colon = decoded.indexOf(":");
    if (colon < 0 || decoded.slice(0, colon) !== "x-polvo-broker") return null;
    const pass = decoded.slice(colon + 1);
    return TOKEN.test(pass) ? pass : null;
  }

  async function protection(space: SpaceRef): Promise<boolean> {
    if (!deps.protectProduction) return true;
    try {
      return (await deps.protectProduction(space)) !== false;
    } catch (err) {
      deps.log.warn({ err, spaceId: space.id }, "production protection could not be read; it stays on");
      return true;
    }
  }

  function policyOf(grant: BrokerGrant, protectProduction: boolean): PushPolicyInput {
    return {
      protectProduction,
      protectedBranches: deps.protectedBranches ?? [],
      baseBranches: grant.repos.flatMap((r) => (r.baseBranch ? [r.baseBranch] : [])),
      child: grant.child ?? null,
    };
  }

  function noteLend(l: Live, host: string, repo: string | null): void {
    const { grant } = l;
    deps.log.info({ runId: grant.runId, host, repo, lends: l.lends }, "credential used");
    const key = `${host} ${repo ?? ""}`;
    if (l.audited.has(key)) return;
    l.audited.add(key);
    void deps.audit.record(grant.space, {
      actor: { kind: "agent", ref: grant.agentId },
      action: BROKER_AUDIT_ACTION,
      target: grant.runId,
      detail: { runId: grant.runId, host, repository: repo },
    });
  }

  function lendError(res: ServerResponse, l: Live, host: string, repo: string | null, err: unknown): void {
    const code = (err as { code?: unknown } | null)?.code;
    if (code === "host_not_allowed" || code === "wrong_type") {
      deps.log.warn({ runId: l.grant.runId, host, repo, reason: code }, "broker refused a credential");
      text(
        res,
        403,
        code === "host_not_allowed"
          ? "error=the credential is not allowed for this host\n"
          : "error=this credential cannot be lent\n",
      );
      return;
    }
    const safe = new Error(deps.redactor.redactError(err));
    deps.log.error({ runId: l.grant.runId, host, repo, err: safe }, "broker lend failed");
    text(res, 503, "error=the credential could not be lent\n");
  }

  async function handleCredential(req: IncomingMessage, res: ServerResponse, l: Live): Promise<void> {
    const read = await readLimited(req, MAX_BODY, bodyTimeoutMs);
    if (readFailed(req, res, read)) return;
    // Authenticated, and still no secret. A leftover helper cannot print the GitHub token.
    deps.log.info({ runId: l.grant.runId }, "broker refused to return the credential");
    text(res, 403, "error=the credential stays on the host\n");
  }

  async function handlePush(req: IncomingMessage, res: ServerResponse, l: Live): Promise<void> {
    const read = await readLimited(req, 64 * 1024, bodyTimeoutMs);
    if (readFailed(req, res, read) || !("body" in read)) return;
    const protect = await protection(l.grant.space);
    const updates: RefUpdate[] = [];
    let unparsed = false;
    for (const line of read.body.toString("utf8").split("\n")) {
      if (!line.trim()) continue;
      const parts = line.trim().split(/\s+/);
      const remoteRef = parts[2];
      const localSha = parts[1];
      const remoteSha = parts[3];
      if (!remoteRef?.startsWith("refs/") || !localSha || !remoteSha) {
        unparsed = true;
        break;
      }
      updates.push({ oldSha: remoteSha, newSha: localSha, ref: remoteRef });
    }
    if (unparsed) return text(res, 403, `error=${UNREADABLE_PUSH}\n`);
    const decided = decideUpdates(policyOf(l.grant, protect), updates);
    if (!decided.ok) return text(res, 403, `error=polvo: ${decided.reason}\n`);
    text(res, 200, "ok\n");
  }

  async function handleGh(req: IncomingMessage, res: ServerResponse, l: Live): Promise<void> {
    const read = await readLimited(req, 1024 * 1024, 20_000);
    if (readFailed(req, res, read) || !("body" in read)) return;
    let parsed: { args?: unknown; stdin?: unknown; repo?: unknown; branch?: unknown };
    try {
      parsed = JSON.parse(read.body.toString("utf8")) as typeof parsed;
    } catch {
      // ignore: a body that is not JSON is a 400, and the body is not logged
      return text(res, 400, "error=the request is not json\n");
    }
    const args = parsed.args;
    if (!Array.isArray(args) || !args.every((a) => typeof a === "string"))
      return text(res, 400, "error=args must be strings\n");
    const stdin = typeof parsed.stdin === "string" ? parsed.stdin : "";
    // The checkout's repository when it is one of the grant's, else the first folder's.
    const asked = typeof parsed.repo === "string" ? parsed.repo.toLowerCase() : "";
    const repo =
      l.grant.repos.find((r) => r.repo.toLowerCase() === asked)?.repo ?? l.grant.repos[0]?.repo ?? null;
    const branch = typeof parsed.branch === "string" && BRANCH.test(parsed.branch) ? parsed.branch : null;
    const protect = await protection(l.grant.space);
    const decided = decideGh(args, policyOf(l.grant, protect), stdin);
    if (!decided.ok) return text(res, 403, `error=polvo: ${decided.reason}\n`);
    if (!deps.runGh) return text(res, 503, "error=gh is not available on this host\n");
    const credentialId = l.grant.defaultCredentialId;
    if (!credentialId) return text(res, 403, "error=no GitHub credential for this run\n");
    const host = "github.com";
    if (!hosts.has(host)) return text(res, 403, "error=this host gets no credential\n");
    if (l.lends >= maxLends) {
      deps.log.warn({ runId: l.grant.runId, lends: l.lends }, "broker lend cap reached");
      return text(res, 429, "error=this run has borrowed the credential too many times\n");
    }
    l.lends += 1;
    try {
      await deps.lend(l.grant.space, credentialId, host, async (lent) => {
        const ran = await deps.runGh!({ args: withHead(args, branch), stdin, token: lent.token, repo, branch });
        const payload = JSON.stringify({
          code: ran.code ?? 1,
          stdout: redactText(ran.stdout, lent.token),
          stderr: redactText(ran.stderr, lent.token),
        });
        bytes(res, 200, Buffer.from(payload), "application/json; charset=utf-8");
      });
    } catch (err) {
      return lendError(res, l, host, null, err);
    }
    noteLend(l, host, null);
  }

  async function handleGit(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const target = parseGitTarget(req.url ?? "");
    if (!target) return refuse(req, res, 404, "error=not found\n");
    const methodOk =
      (target.kind === "info" && req.method === "GET") || (target.kind !== "info" && req.method === "POST");
    if (!methodOk) return refuse(req, res, 405, "error=wrong method\n");
    const token = tokenOf(req.headers.authorization);
    const l = token ? find(token) : null;
    if (!l) {
      // git sends the helper's credential only to a 401 that names a scheme it can answer.
      res.setHeader("www-authenticate", 'Basic realm="polvo"');
      return refuse(req, res, 401, "error=unauthorized\n");
    }
    const row = l.grant.repos.find((r) => r.repo.toLowerCase() === target.repo);
    if (!row) {
      deps.log.warn({ runId: l.grant.runId, repo: target.repo }, "broker refused a repository");
      return text(res, 403, "error=this repository is not one of the run's folders\n");
    }
    const host = "github.com";
    if (!hosts.has(host)) return text(res, 403, "error=this host gets no credential\n");
    let body: Buffer | null = null;
    if (req.method === "POST") {
      const read = await readLimited(req, BROKER_GIT_MAX_BODY, 60_000);
      if (readFailed(req, res, read) || !("body" in read)) return;
      body = read.body;
    }
    if (target.kind === "receive") {
      const protect = await protection(l.grant.space);
      const parsed = parseReceivePack(body ?? Buffer.alloc(0));
      // In both switch positions: the child grant, tags and deletes are checked from these commands.
      if (!parsed.ok) return text(res, 403, `error=${UNREADABLE_PUSH}\n`);
      const decided = decideUpdates(policyOf(l.grant, protect), parsed.updates);
      if (!decided.ok) return text(res, 403, `error=polvo: ${decided.reason}\n`);
    }
    if (l.lends >= maxLends) {
      deps.log.warn({ runId: l.grant.runId, lends: l.lends }, "broker lend cap reached");
      return text(res, 429, "error=this run has borrowed the credential too many times\n");
    }
    l.lends += 1;
    const headers: Record<string, string> = {};
    const contentType = req.headers["content-type"];
    if (typeof contentType === "string") headers["content-type"] = contentType;
    if (typeof req.headers.accept === "string") headers.accept = req.headers.accept;
    if (typeof req.headers["git-protocol"] === "string") headers["git-protocol"] = req.headers["git-protocol"];
    const upstream = deps.gitUpstream ?? forwardGitHub;
    try {
      await deps.lend(l.grant.space, row.credentialId, host, async (lent) => {
        const forwarded = await upstream({
          method: req.method ?? "GET",
          path: target.path,
          search: target.search,
          headers,
          body,
          token: lent.token,
        });
        const out = redactBytes(forwarded.body, lent.token);
        const type = forwarded.headers["content-type"] ?? "application/octet-stream";
        bytes(res, forwarded.status, out, type);
      });
    } catch (err) {
      return lendError(res, l, host, target.repo, err);
    }
    noteLend(l, host, target.repo);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? "").split("?")[0] ?? "";
    if (path.startsWith("/git/")) return handleGit(req, res);
    if (req.method !== "POST") return refuse(req, res, 405, "error=POST only\n");
    const token = tokenOf(req.headers.authorization);
    const l = token ? find(token) : null;
    if (!l) return refuse(req, res, 401, "error=unauthorized\n");
    if (path === BROKER_GH_PATH) return handleGh(req, res, l);
    if (path === BROKER_PUSH_PATH) return handlePush(req, res, l);
    if (path === BROKER_PATH) return handleCredential(req, res, l);
    return refuse(req, res, 404, "error=not found\n");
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
