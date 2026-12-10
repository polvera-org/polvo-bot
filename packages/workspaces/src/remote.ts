// Remote URLs, git credentials and the GitHub PR call. Credentials arrive as arguments for the
// duration of one call (the engine decrypts them); they go to git through a temporary askpass helper
// or ssh key file in a private temp directory, never into a URL, argv, or any repository's config.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Logger } from "@polvo/kernel";

import { WorkspaceError } from "./errors.js";
import { AGENT_BRANCH_RE, POLVO_REMOTE_BRANCH_RE, assertBranchName } from "./paths.js";
import type { Protocol } from "./proc.js";

export type GitAuth =
  | {
      kind: "ssh_key";
      privateKey: string;
      /** known_hosts lines for the remote host. Without them, `knownHostsFile` (TOFU) must be set. */
      knownHosts?: string;
    }
  | { kind: "token"; username: string; token: string };

export type RemoteKind = "file" | "https" | "ssh" | "http";

const SCP_RE = /^([A-Za-z0-9._-]+@)?([A-Za-z0-9.-]+):(?!\/\/)(.+)$/;

/**
 * Plain http to a loopback literal, checked on the raw string (no user-info, no shorthand like
 * `127.1`, no other host): `127.0.0.1`, `[::1]` or `localhost`, an optional port, then a path.
 */
const LOOPBACK_HTTP_RE = /^http:\/\/(?:127\.0\.0\.1|\[::1\]|localhost)(?::\d{1,5})?(?:\/|$)/i;

/** True for an `http://` URL whose host is a loopback literal and that carries no credentials. */
export function isLoopbackHttpUrl(url: string): boolean {
  if (typeof url !== "string" || !LOOPBACK_HTTP_RE.test(url) || /[\0\s]/.test(url)) return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" && !u.username && !u.password;
  } catch {
    // ignore: not a URL, so not a loopback one
    return false;
  }
}

/** An `http://` remote under `allowLoopbackHttp`: no credentials, and a loopback literal host. */
function checkLoopbackHttp(url: string): "http" {
  let u: URL;
  try {
    u = new URL(url);
  } catch (err) {
    throw new WorkspaceError("config", "unsupported remote URL", { cause: err });
  }
  if (u.username || u.password) {
    throw new WorkspaceError(
      "config",
      "credentials must not be part of the URL; store a credential instead",
    );
  }
  if (!isLoopbackHttpUrl(url))
    throw new WorkspaceError("config", "plain http is allowed only to a loopback host");
  return "http";
}

/** Classify a remote URL. Refuses option-like URLs, credentials in URLs and unknown transports. */
export function classifyRemoteUrl(
  url: string,
  o: {
    allowLocal: boolean;
    /** Accept `http://` to a loopback literal (dev and test fake GitHub only). Default false. */
    allowLoopbackHttp?: boolean;
  },
): RemoteKind {
  if (
    typeof url !== "string" ||
    !url ||
    url.length > 2048 ||
    /[\0\s]/.test(url) ||
    url.startsWith("-")
  ) {
    throw new WorkspaceError("config", "unsupported remote URL");
  }
  if (url.startsWith("/") || url.startsWith("file://")) {
    if (!o.allowLocal)
      throw new WorkspaceError("config", "local paths are not allowed as a remote here");
    return "file";
  }
  if (/^https:\/\//i.test(url)) {
    let u: URL;
    try {
      u = new URL(url);
    } catch (err) {
      throw new WorkspaceError("config", "unsupported remote URL", { cause: err });
    }
    if (u.username || u.password) {
      throw new WorkspaceError(
        "config",
        "credentials must not be part of the URL; store a credential instead",
      );
    }
    return "https";
  }
  if (o.allowLoopbackHttp && /^http:\/\//i.test(url)) return checkLoopbackHttp(url);
  if (/^ssh:\/\//i.test(url)) {
    let u: URL;
    try {
      u = new URL(url);
    } catch (err) {
      throw new WorkspaceError("config", "unsupported remote URL", { cause: err });
    }
    if (u.password) throw new WorkspaceError("config", "credentials must not be part of the URL");
    return "ssh";
  }
  if (SCP_RE.test(url) && !url.includes("::")) return "ssh";
  throw new WorkspaceError(
    "config",
    "unsupported remote URL (use https://, ssh:// or user@host:path)",
  );
}

/** Remove user-info (`user:token@`) from an https URL. ssh logins (`git@`) are kept. */
export function stripUserInfo(url: string): string {
  if (/^https?:\/\//i.test(url)) {
    try {
      const u = new URL(url);
      u.username = "";
      u.password = "";
      return u.toString();
    } catch {
      // ignore: not a URL, so there is no user-info to strip
      return url;
    }
  }
  if (/^ssh:\/\//i.test(url)) {
    try {
      const u = new URL(url);
      u.password = "";
      return u.toString();
    } catch {
      // ignore: not a URL, so there is no user-info to strip
      return url;
    }
  }
  return url;
}

const shQuote = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

/**
 * Run `fn` with the env and protocols one remote operation needs. Secrets live in a 0700 temp
 * directory removed afterwards, and in the child's env (never its argv).
 */
export async function withRemoteEnv<T>(
  url: string,
  auth: GitAuth | undefined,
  o: {
    allowLocal: boolean;
    /** See `classifyRemoteUrl`. Adds `http` to this call's protocols only for a loopback remote. */
    allowLoopbackHttp?: boolean;
    knownHostsFile?: string;
    tmpRoot?: string;
  },
  fn: (extraEnv: Record<string, string>, protocols: Protocol[]) => Promise<T>,
): Promise<T> {
  const kind = classifyRemoteUrl(url, {
    allowLocal: o.allowLocal,
    allowLoopbackHttp: Boolean(o.allowLoopbackHttp),
  });
  if (kind === "file") return fn({}, ["file"]);
  if (!auth) return fn({}, [kind]);
  const dir = await mkdtemp(path.join(o.tmpRoot ?? tmpdir(), "polvo-git-auth-"));
  try {
    if (auth.kind === "token") {
      // http is only ever classified for a loopback literal with the option set.
      if (kind !== "https" && kind !== "http")
        throw new WorkspaceError("config", "a token credential needs an https URL");
      const askpass = path.join(dir, "askpass.sh");
      await writeFile(
        askpass,
        '#!/bin/sh\ncase "$1" in\n  [Uu]sername*) printf \'%s\\n\' "$POLVO_GIT_USERNAME" ;;\n  *) printf \'%s\\n\' "$POLVO_GIT_TOKEN" ;;\nesac\n',
        { mode: 0o700 },
      );
      return await fn(
        {
          GIT_ASKPASS: askpass,
          POLVO_GIT_USERNAME: auth.username,
          POLVO_GIT_TOKEN: auth.token,
        },
        [kind],
      );
    }
    if (kind !== "ssh")
      throw new WorkspaceError("config", "an ssh key credential needs an ssh URL");
    const keyFile = path.join(dir, "id");
    const key = auth.privateKey.endsWith("\n") ? auth.privateKey : `${auth.privateKey}\n`;
    await writeFile(keyFile, key, { mode: 0o600 });
    let hostsOpts: string[];
    if (auth.knownHosts) {
      const kh = path.join(dir, "known_hosts");
      await writeFile(kh, auth.knownHosts, { mode: 0o600 });
      hostsOpts = ["-o", "StrictHostKeyChecking=yes", "-o", `UserKnownHostsFile=${shQuote(kh)}`];
    } else if (o.knownHostsFile) {
      hostsOpts = [
        "-o",
        "StrictHostKeyChecking=accept-new",
        "-o",
        `UserKnownHostsFile=${shQuote(o.knownHostsFile)}`,
      ];
    } else {
      throw new WorkspaceError("config", "ssh needs known_hosts for the remote host");
    }
    const ssh = [
      "ssh",
      "-F",
      "/dev/null",
      "-i",
      shQuote(keyFile),
      "-o",
      "IdentitiesOnly=yes",
      "-o",
      "BatchMode=yes",
      ...hostsOpts,
    ].join(" ");
    return await fn({ GIT_SSH_COMMAND: ssh }, ["ssh"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---- push guards -----------------------------------------------------------------------------------

/** The guard behind every push: only an agent/* branch, never the base branch. */
export function assertPushable(branch: string, baseBranch?: string): void {
  if (!AGENT_BRANCH_RE.test(branch) || branch === baseBranch) {
    throw new WorkspaceError(
      "refused",
      `refusing to push "${branch}": only agent/* branches can be pushed`,
    );
  }
}

/**
 * The guard on the name a push lands on: the agent branch's own name, or a `polvo/<slug>` name
 * (at most 60 characters), and never the base branch. `anyBranch` (landing a fix with
 * `landFixes: "same_repo"`): any valid name but the base branch.
 */
export function assertRemoteBranch(name: string, baseBranch?: string, anyBranch = false): void {
  const ok =
    (anyBranch || AGENT_BRANCH_RE.test(name) || (POLVO_REMOTE_BRANCH_RE.test(name) && name.length <= 60)) &&
    name !== baseBranch;
  if (!ok)
    throw new WorkspaceError(
      "refused",
      `refusing to push to "${name}": only agent/* or polvo/* branches can be pushed`,
    );
  assertBranchName(name);
}

/** Why a pull request's branch is not open to a child started for it, or the branch that is. */
export type PrPushTarget =
  | { ok: true; branch: string }
  | { ok: false; rule: "closed" | "fork" | "not_polvo" | "unreadable"; message: string };

/**
 * The branch a child started for pull request #`number` may push to (#530): the head of a pull
 * request that is open, in the folder's own repository (`repo`, `owner/name`), on a `polvo/*`
 * branch. Anything else is refused with a sentence that names the rule.
 */
export function prPushTarget(
  pr: Pick<PrState, "number" | "state" | "merged" | "headRef" | "headRepo">,
  repo: string,
): PrPushTarget {
  const n = `pull request #${pr.number}`;
  if (pr.state !== "open" || pr.merged)
    return {
      ok: false,
      rule: "closed",
      message: `${n} is ${pr.merged ? "merged" : "closed"}, so its branch is not open to you (closed pull request rule).`,
    };
  if (pr.headRepo === null || pr.headRepo !== repo.toLowerCase())
    return {
      ok: false,
      rule: "fork",
      message: `${n}'s branch is not in this folder's repository, so it is not open to you (own repository rule).`,
    };
  if (!POLVO_REMOTE_BRANCH_RE.test(pr.headRef) || pr.headRef.length > 60)
    return {
      ok: false,
      rule: "not_polvo",
      message: `${n}'s branch "${pr.headRef.slice(0, 80)}" is not a polvo/* branch, so it is not open to you (polvo/* rule).`,
    };
  return { ok: true, branch: pr.headRef };
}

/**
 * Refspec for one push: the local agent branch onto the same name, or onto `remoteBranch`. No `+`,
 * so never a force push.
 */
export function pushRefspec(
  branch: string,
  baseBranch?: string,
  remoteBranch?: string,
  anyBranch = false,
): string {
  assertPushable(branch, baseBranch);
  const to = remoteBranch ?? branch;
  assertRemoteBranch(to, baseBranch, anyBranch);
  return `refs/heads/${branch}:refs/heads/${to}`;
}

/**
 * Why a `git push --porcelain` failed, in one line of at most 400 characters: the server's
 * `remote:` lines (GH007 private email, GH013 rules, a missing workflow scope), each rejected ref
 * from the porcelain `!` lines with its reason, then git's final `error:`/`fatal:` line. Any
 * `user:token@` inside a URL is removed.
 */
export function pushFailureDetail(stdout: string, stderr: string): string {
  const lines = (t: string) =>
    t
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  const err = lines(stderr);
  const remote = err
    .filter((l) => /^remote:/.test(l))
    .map((l) => l.replace(/^remote:\s*/, "").trim())
    .filter((l) => l && !/^[-=*\s]+$/.test(l));
  // Porcelain: `!\t<from>:<to>\t[rejected] (reason)`; the reason is the useful part.
  const rejected = lines(stdout)
    .filter((l) => l.startsWith("!"))
    .map((l) => {
      const f = l.split("\t");
      return `${f[1] ?? ""} ${f.slice(2).join(" ")}`.trim();
    });
  const last = [...err].reverse().find((l) => /^(error|fatal):/.test(l));
  const parts = [...remote, ...rejected, ...(last ? [last] : [])];
  const text = (parts.length ? parts : err.slice(-3)).join(" | ");
  const clean = text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1");
  return clean.length > 400 ? `${clean.slice(0, 399)}…` : clean;
}

/**
 * A plain next step for a push failure the owner can fix, or null. GitHub refuses a token without
 * the `workflow` scope when the pushed branch's workflow files differ from the repository's: a
 * branch made on an older base carries the old ones, and syncing the folder with its base first
 * brings the current ones in.
 */
export function pushFailureHint(output: string): string | null {
  if (/without [`'"]?workflow[`'"]? scope/i.test(output))
    return "The branch was made on an older base whose workflow files differ from the current ones. Sync the folder with its base first (Fetch and sync), then try again.";
  return null;
}

/**
 * Why a fetch, clone or `ls-remote` failed, in a few plain words for a notice, or null when the
 * output says nothing we recognise (#227). Never quotes the output: the caller's own message keeps
 * the detail for the log. GitHub answers a private repository and a missing one alike, so a login
 * it asks for names both.
 */
export function remoteFailureCause(output: string): string | null {
  if (/could not read (Username|Password)|terminal prompts disabled/i.test(output))
    return "the remote asked for a login polvo does not have (the repository is private or does not exist)";
  if (
    /Authentication failed|Invalid username or password|HTTP Basic: Access denied|returned error: 40[13]\b|Permission denied \(publickey/i.test(
      output,
    )
  )
    return "the remote refused polvo's login";
  if (
    /Repository not found|repository '[^']*' not found|does not appear to be a git repository|returned error: 404\b/i.test(
      output,
    )
  )
    return "the repository was not found";
  if (
    /Could not resolve host|unable to access|Connection (refused|reset|timed out)|Failed to connect|Network is unreachable|No route to host|timed out after/i.test(
      output,
    )
  )
    return "polvo could not reach the remote";
  return null;
}

// ---- GitHub ----------------------------------------------------------------------------------------

/** `owner/repo` for a github.com remote, or null for any other host. */
export function parseGithubRemote(url: string): { owner: string; repo: string } | null {
  const m =
    /^https:\/\/(?:[^@/]+@)?github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/i.exec(
      url,
    ) ??
    /^ssh:\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/i.exec(
      url,
    ) ??
    /^(?:[A-Za-z0-9._-]+@)?github\.com:([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?$/i.exec(url);
  if (!m) return null;
  return { owner: m[1]!, repo: m[2]! };
}

export function compareUrl(owner: string, repo: string, base: string, branch: string): string {
  const enc = (ref: string) => ref.split("/").map(encodeURIComponent).join("/");
  return `https://github.com/${owner}/${repo}/compare/${enc(base)}...${enc(branch)}?expand=1`;
}

export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  /** Read for the rate-limit headers when present (the global `fetch` has them). */
  headers?: { get(name: string): string | null };
}>;

/** The headers of every GitHub API call. The token goes in the header only. */
function githubHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "polvo",
    "Content-Type": "application/json",
  };
}

const repoPathOf = (gh: { owner: string; repo: string }) =>
  `/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}`;

export interface OpenPrInput {
  remoteUrl: string;
  base: string;
  branch: string;
  title: string;
  body: string;
  /** GitHub token with pull-request write access. Null returns the compare URL only. */
  token: string | null;
  /** Open as a draft (contract G8). */
  draft?: boolean;
  /** The repository, when the remote URL is not a github.com one (a GitHub API stand-in). */
  repo?: { owner: string; repo: string };
}

export interface OpenPrResult {
  url: string | null;
  /** Null when the remote is not on github.com. */
  compareUrl: string | null;
  number: number | null;
}

/**
 * Open a PR through the GitHub REST API (ported from agentd remote.ts). A PR that already exists for
 * the branch is returned. Any failure falls back to the compare URL; the token never appears in the
 * result or in an error.
 */
export async function openPr(
  i: OpenPrInput,
  o: { apiBase: string; fetch: FetchLike; timeoutMs?: number; log?: Logger },
): Promise<OpenPrResult> {
  assertRemoteBranch(i.branch, i.base);
  const gh = i.repo ?? parseGithubRemote(i.remoteUrl);
  if (!gh) return { url: null, compareUrl: null, number: null };
  const fallback: OpenPrResult = {
    url: null,
    compareUrl: compareUrl(gh.owner, gh.repo, i.base, i.branch),
    number: null,
  };
  if (!i.token) return fallback;
  const headers = githubHeaders(i.token);
  const repoPath = repoPathOf(gh);
  const signal = AbortSignal.timeout(o.timeoutMs ?? 20_000);
  const asPr = (v: unknown): { url: string; number: number | null } | null => {
    const r = v as { html_url?: unknown; number?: unknown } | null;
    if (!r || typeof r.html_url !== "string") return null;
    return { url: r.html_url, number: typeof r.number === "number" ? r.number : null };
  };
  try {
    const res = await o.fetch(`${o.apiBase}${repoPath}/pulls`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        title: i.title.slice(0, 256),
        head: i.branch,
        base: i.base,
        body: i.body.slice(0, 60_000),
        ...(i.draft ? { draft: true } : {}),
      }),
      signal,
    });
    if (res.status === 201) {
      const pr = asPr(await res.json());
      if (pr) return { ...fallback, ...pr };
    }
    if (res.status === 422) {
      const head = encodeURIComponent(`${gh.owner}:${i.branch}`);
      const list = await o.fetch(`${o.apiBase}${repoPath}/pulls?state=open&head=${head}`, {
        headers,
        signal,
      });
      if (list.ok) {
        const body = await list.json();
        const pr = Array.isArray(body) ? asPr(body[0]) : null;
        if (pr) return { ...fallback, ...pr };
      }
    }
  } catch (err) {
    // A network or parse failure: the compare URL still lets the owner open the PR by hand.
    o.log?.warn(
      { err, repo: `${gh.owner}/${gh.repo}` },
      "github pull request not opened: the compare URL is given",
    );
  }
  return fallback;
}

/** One pull request on GitHub, as the proposals watcher reads it. */
export interface PrRef {
  remoteUrl: string;
  number: number;
  /** GitHub token with pull-request access. Null: the call is skipped (`no_token`). */
  token: string | null;
  /** The repository, when the remote URL is not a github.com one (a GitHub API stand-in). */
  repo?: { owner: string; repo: string };
}

export interface UpdatePrInput extends PrRef {
  /** The new base branch (a retarget). */
  base?: string;
  title?: string;
  body?: string;
}

export interface PrState {
  number: number;
  state: "open" | "closed";
  merged: boolean;
  /** The base branch's name. */
  base: string;
  headRef: string;
  headSha: string;
  /** `owner/repo` (lower case) the head branch lives in: a fork's differs. Null when GitHub gave none. */
  headRepo: string | null;
  title: string;
  body: string;
  /** A merged pull request's merge, squash or rebase commit. */
  mergeCommitSha: string | null;
  /**
   * The parents of `mergeCommitSha`. A merge commit has the head among them; a squash or rebase
   * merge does not. Null when not merged or not known (`getPr` only).
   */
  mergeParents: string[] | null;
}

/**
 * Why a GitHub read or write did not happen: no token, not a GitHub remote, the token was refused
 * (401, or 403 without a rate limit), the pull request is not there, a rate limit (with when to
 * try again, when GitHub said), or anything else (network, 5xx, a body that is not a pull request).
 * Never carries the token or GitHub's text.
 */
export type GithubFailure = {
  ok: false;
  reason: "no_token" | "not_github" | "auth" | "not_found" | "rate_limited" | "failed";
  status: number | null;
  /** Epoch milliseconds: the earliest time to call again, when GitHub said. */
  retryAt: number | null;
};
export type GithubResult<T> = { ok: true; value: T } | GithubFailure;

const failure = (
  reason: GithubFailure["reason"],
  status: number | null = null,
  retryAt: number | null = null,
): GithubFailure => ({ ok: false, reason, status, retryAt });

/** 429, or 403 with no rate left (GitHub's primary and secondary limits); when to call again. */
function rateLimitOf(
  res: { status: number; headers?: { get(name: string): string | null } },
  now: number,
): { limited: boolean; retryAt: number | null } {
  const h = (n: string) => res.headers?.get(n) ?? null;
  const after = Number(h("retry-after"));
  const remaining = h("x-ratelimit-remaining");
  const reset = Number(h("x-ratelimit-reset"));
  const limited =
    res.status === 429 || (res.status === 403 && (remaining === "0" || h("retry-after") !== null));
  if (!limited) return { limited: false, retryAt: null };
  if (Number.isFinite(after) && after > 0) return { limited, retryAt: now + after * 1000 };
  if (Number.isFinite(reset) && reset > 0) return { limited, retryAt: reset * 1000 };
  return { limited, retryAt: null };
}

function failureOf(
  res: { status: number; headers?: { get(name: string): string | null } },
  now: number,
): GithubFailure {
  const rate = rateLimitOf(res, now);
  if (rate.limited) return failure("rate_limited", res.status, rate.retryAt);
  if (res.status === 401 || res.status === 403) return failure("auth", res.status);
  if (res.status === 404) return failure("not_found", res.status);
  return failure("failed", res.status);
}

function prStateOf(v: unknown): PrState | null {
  const r = v as {
    number?: unknown;
    state?: unknown;
    merged?: unknown;
    merged_at?: unknown;
    merge_commit_sha?: unknown;
    title?: unknown;
    body?: unknown;
    base?: { ref?: unknown } | null;
    head?: { ref?: unknown; sha?: unknown; repo?: { full_name?: unknown } | null } | null;
  } | null;
  if (!r || typeof r.number !== "number" || (r.state !== "open" && r.state !== "closed")) return null;
  if (typeof r.base?.ref !== "string" || typeof r.head?.sha !== "string") return null;
  const merged = r.merged === true || (typeof r.merged_at === "string" && r.merged_at !== "");
  return {
    number: r.number,
    state: r.state,
    merged,
    base: r.base.ref,
    headRef: typeof r.head.ref === "string" ? r.head.ref : "",
    headSha: r.head.sha,
    headRepo: typeof r.head.repo?.full_name === "string" ? r.head.repo.full_name.toLowerCase() : null,
    title: typeof r.title === "string" ? r.title : "",
    body: typeof r.body === "string" ? r.body : "",
    mergeCommitSha: merged && typeof r.merge_commit_sha === "string" ? r.merge_commit_sha : null,
    mergeParents: null,
  };
}

export interface GithubCallOptions {
  apiBase: string;
  fetch: FetchLike;
  /** For the whole call (both reads of `getPr`). Default 20 s. */
  timeoutMs?: number;
  /** Aborts the call early (a shutdown). An aborted call answers `failed`. */
  signal?: AbortSignal;
  now?: () => number;
  /** Where a call that answers `failed` for a thrown error says why. */
  log?: Logger;
}

const signalOf = (o: GithubCallOptions): AbortSignal => {
  const timeout = AbortSignal.timeout(o.timeoutMs ?? 20_000);
  return o.signal ? AbortSignal.any([timeout, o.signal]) : timeout;
};

function prTarget(i: PrRef): { owner: string; repo: string } | GithubFailure {
  if (!Number.isSafeInteger(i.number) || i.number <= 0)
    throw new WorkspaceError("config", "invalid pull request number");
  const gh = i.repo ?? parseGithubRemote(i.remoteUrl);
  if (!gh) return failure("not_github");
  if (!i.token) return failure("no_token");
  return gh;
}

/** A commit's parent shas (`GET /commits/:sha`), or null when they cannot be read. */
async function parentsOf(
  url: string,
  o: { fetch: FetchLike; headers: Record<string, string>; signal: AbortSignal; failed: OnFailed },
): Promise<string[] | null> {
  try {
    const res = await o.fetch(url, { headers: o.headers, signal: o.signal });
    if (!res.ok) return null;
    const body = (await res.json()) as { parents?: unknown } | null;
    if (!Array.isArray(body?.parents)) return null;
    return body.parents
      .map((p) => (p as { sha?: unknown } | null)?.sha)
      .filter((sha): sha is string => typeof sha === "string");
  } catch (err) {
    o.failed(err, "merge parents");
    return null;
  }
}

type OnFailed = (err: unknown, call: string) => void;

/** Logs a call that threw (network, timeout, a body not JSON), unless the caller aborted it. */
const onFailed =
  (o: GithubCallOptions, repo: { owner: string; repo: string }, pr: number): OnFailed =>
  (err, call) => {
    if (o.signal?.aborted) return;
    const name = `${repo.owner}/${repo.repo}`;
    o.log?.warn({ err, repo: name, pr, call }, "github pull request call failed");
  };

/**
 * Reads a pull request: open or closed, merged or not, its base and head. For a merged one, the
 * merge commit's parents too (a second read), so a caller can tell a merge commit from a squash or
 * rebase merge. Never throws for a GitHub or network failure; the token never appears in the result.
 */
export async function getPr(
  i: PrRef,
  o: GithubCallOptions,
): Promise<GithubResult<PrState>> {
  const gh = prTarget(i);
  if ("ok" in gh) return gh;
  const now = o.now ?? Date.now;
  const headers = githubHeaders(i.token!);
  const repoPath = repoPathOf(gh);
  const signal = signalOf(o);
  try {
    const res = await o.fetch(`${o.apiBase}${repoPath}/pulls/${i.number}`, { headers, signal });
    if (!res.ok) return failureOf(res, now());
    const pr = prStateOf(await res.json());
    if (!pr) return failure("failed", res.status);
    if (pr.mergeCommitSha && /^[0-9a-f]{40,64}$/i.test(pr.mergeCommitSha))
      pr.mergeParents = await parentsOf(`${o.apiBase}${repoPath}/commits/${pr.mergeCommitSha}`, {
        fetch: o.fetch,
        headers,
        signal,
        failed: onFailed(o, gh, i.number),
      });
    return { ok: true, value: pr };
  } catch (err) {
    onFailed(o, gh, i.number)(err, "read");
    return failure("failed");
  }
}

/**
 * Changes a pull request's base, title or body (`PATCH /pulls/:n`). A base is checked as a branch
 * name; title and body are capped as in `openPr`. Never throws for a GitHub or network failure.
 */
export async function updatePr(
  i: UpdatePrInput,
  o: GithubCallOptions,
): Promise<GithubResult<PrState>> {
  if (i.base !== undefined) assertBranchName(i.base);
  const gh = prTarget(i);
  if ("ok" in gh) return gh;
  const patch = {
    ...(i.base !== undefined ? { base: i.base } : {}),
    ...(i.title !== undefined ? { title: i.title.slice(0, 256) } : {}),
    ...(i.body !== undefined ? { body: i.body.slice(0, 60_000) } : {}),
  };
  if (Object.keys(patch).length === 0)
    throw new WorkspaceError("config", "nothing to change in the pull request");
  const now = o.now ?? Date.now;
  try {
    const res = await o.fetch(`${o.apiBase}${repoPathOf(gh)}/pulls/${i.number}`, {
      method: "PATCH",
      headers: githubHeaders(i.token!),
      body: JSON.stringify(patch),
      signal: signalOf(o),
    });
    if (!res.ok) return failureOf(res, now());
    const pr = prStateOf(await res.json());
    return pr ? { ok: true, value: pr } : failure("failed", res.status);
  } catch (err) {
    onFailed(o, gh, i.number)(err, "update");
    return failure("failed");
  }
}

/** A full commit sha (core.ts has the same; it imports this file, so it is not imported here). */
const SHA_RE_GH = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** A merged pull request of a `pulls` list: its number, page, base and head commit; else null. */
function mergedPrOf(
  item: unknown,
): { number: number; url: string; base: string | null; headSha: string } | null {
  const r = item as {
    number?: unknown;
    html_url?: unknown;
    merged_at?: unknown;
    base?: { ref?: unknown } | null;
    head?: { sha?: unknown } | null;
  } | null;
  if (typeof r?.number !== "number" || typeof r.html_url !== "string") return null;
  if (typeof r.merged_at !== "string" || r.merged_at === "") return null;
  const base = typeof r.base?.ref === "string" && r.base.ref !== "" ? r.base.ref : null;
  const headSha = r.head?.sha;
  if (typeof headSha !== "string" || !SHA_RE_GH.test(headSha)) return null;
  return { number: r.number, url: r.html_url, base, headSha };
}

export interface LandedPrInput {
  remoteUrl: string;
  /** The remote branch the pull request was opened from. */
  branch: string;
  /** The commit to look for: a full sha. */
  sha: string;
  /**
   * The bases a merged pull request must have merged into to count (the proposal's base, the
   * folder's base). One merged into another branch (a lower `polvo/*` one) may never have reached
   * them. Absent: any base.
   */
  bases?: readonly string[];
  /** GitHub token with pull-request access. Null: the call is skipped (`no_token`). */
  token: string | null;
  /** The repository, when the remote URL is not a github.com one (a GitHub API stand-in). */
  repo?: { owner: string; repo: string };
}

/** Whether a pull request merged into `base` counts for `bases` (absent: any base does). */
function mergedInto(base: string | null, bases: readonly string[] | undefined): boolean {
  if (!bases) return true;
  return base !== null && bases.includes(base);
}

/**
 * Whether GitHub's compare at `url` (`head...sha`) says the commit is in the pull request's head:
 * `behind` (an ancestor of it) or `identical`. False when the compare cannot be read.
 */
async function headHolds(
  url: string,
  o: { fetch: FetchLike; headers: Record<string, string>; signal: AbortSignal },
): Promise<boolean> {
  const cmp = await o.fetch(url, { headers: o.headers, signal: o.signal });
  if (!cmp.ok) return false;
  const status = ((await cmp.json()) as { status?: unknown } | null)?.status;
  return status === "behind" || status === "identical";
}

/** A merged pull request that holds a commit already. */
export interface LandedPr {
  number: number;
  url: string;
}

/**
 * The merged pull request of `branch` (into one of `bases`, when given) whose head holds `sha` (the
 * commit itself, or one after it): what that commit's push would have sent already landed. Null
 * when there is none: no merged pull request of the branch into those bases, or none that holds the
 * commit (GitHub's compare, `behind` or `identical`). Never throws for a GitHub or network failure.
 */
export async function landedPr(
  i: LandedPrInput,
  o: GithubCallOptions,
): Promise<GithubResult<LandedPr | null>> {
  assertBranchName(i.branch);
  for (const b of i.bases ?? []) assertBranchName(b);
  if (!SHA_RE_GH.test(i.sha)) throw new WorkspaceError("config", "landedPr needs a full commit sha");
  const gh = i.repo ?? parseGithubRemote(i.remoteUrl);
  if (!gh) return failure("not_github");
  if (!i.token) return failure("no_token");
  const now = o.now ?? Date.now;
  const headers = githubHeaders(i.token);
  const repoPath = repoPathOf(gh);
  const signal = signalOf(o);
  const head = encodeURIComponent(`${gh.owner}:${i.branch}`);
  try {
    const res = await o.fetch(
      `${o.apiBase}${repoPath}/pulls?state=closed&head=${head}&per_page=10`,
      { headers, signal },
    );
    if (!res.ok) return failureOf(res, now());
    const body = await res.json();
    if (!Array.isArray(body)) return failure("failed", res.status);
    for (const item of body) {
      const merged = mergedPrOf(item);
      // Merged into another branch (a lower one of a stack): it may never reach these bases.
      if (!merged || !mergedInto(merged.base, i.bases)) continue;
      const pr = { number: merged.number, url: merged.url };
      if (merged.headSha === i.sha) return { ok: true, value: pr };
      const compare = `${o.apiBase}${repoPath}/compare/${merged.headSha}...${i.sha}`;
      if (await headHolds(compare, { fetch: o.fetch, headers, signal }))
        return { ok: true, value: pr };
    }
    return { ok: true, value: null };
  } catch (err) {
    if (!o.signal?.aborted)
      o.log?.warn(
        { err, repo: `${gh.owner}/${gh.repo}`, call: "landed" },
        "github pull request call failed",
      );
    return failure("failed");
  }
}

