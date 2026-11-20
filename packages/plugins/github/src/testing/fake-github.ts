// A local fake of the GitHub REST endpoints the plugin calls, for tests and the live check
// (`POLVO_GITHUB_API_BASE`). State is plain data the test edits; every write is recorded. With
// `gitRoot` it also serves bare repositories over smart HTTP through `git http-backend`, so a
// managed workspace can clone from it and a fix branch can be pushed to it
// (`POLVO_GITHUB_GIT_BASE`); `gitPull` and `pushToHead` make real pull requests there. Every ref
// update a push asks for (over smart HTTP, or `receive` without a bare repository) is recorded in
// `refUpdates` with whether it was a fast-forward, so a test can assert nothing was ever forced.
// Review comments open threads that a test replies in and resolves (`fake-threads.ts`), read back
// through `POST /graphql`.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { pushCommands, refUpdatesOf, type FakeRefUpdate } from "./fake-push.js";
import { threadsAnswer, type FakeThread, type FakeThreadComment, type FakeThreadUser } from "./fake-threads.js";

/** git with no user or system config, as a fixed author. Throws on failure. */
function runGit(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "dev",
      GIT_AUTHOR_EMAIL: "dev@example.invalid",
      GIT_COMMITTER_NAME: "dev",
      GIT_COMMITTER_EMAIL: "dev@example.invalid",
    },
  });
  if (r.status !== 0) throw new Error(`fake GitHub: git ${args[0]} failed: ${r.stderr}`);
  return r.stdout.trim();
}

/** Writes the files in a work tree and commits them; answers the new sha. */
function commitFiles(work: string, files: Record<string, string>, message: string): string {
  for (const [rel, body] of Object.entries(files)) {
    const file = join(work, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
  runGit(work, "add", "-A");
  runGit(work, "commit", "-q", "--allow-empty", "-m", message);
  return runGit(work, "rev-parse", "HEAD");
}

export type { FakeRefUpdate, FakeThread, FakeThreadComment, FakeThreadUser };

export interface FakeUser {
  id: number;
  login: string;
  avatar_url?: string;
}

export interface FakeToken {
  user: FakeUser;
  /** `github-authentication-token-expiration`, e.g. "2026-12-01 00:00:00 UTC". */
  expiration?: string;
  /** Permission → access. Absent permission: write. */
  permissions?: Partial<Record<"contents" | "pull_requests" | "issues" | "metadata", "none" | "read" | "write">>;
  /** Classic token scopes header. */
  oauthScopes?: string;
}

export interface FakePull {
  number: number;
  title: string;
  body?: string;
  state?: "open" | "closed";
  /** Closed by a merge. The merge (or squash) commit is `merge_commit_sha`. */
  merged?: boolean;
  merge_commit_sha?: string | null;
  draft?: boolean;
  user: { login: string; id: number };
  head: { ref: string; sha: string; repo: { full_name: string } | null };
  base: { ref: string; sha?: string; repo?: { full_name: string } };
  additions?: number;
  deletions?: number;
  updated_at?: string;
  files?: { filename: string; patch?: string; status?: string }[];
}

export interface FakeCommit {
  sha: string;
  message: string;
  authorId?: number | null;
  committerId?: number | null;
  /** Parent shas, as GitHub lists them. */
  parents?: string[];
}

export interface FakeRepo {
  full_name: string;
  private?: boolean;
  default_branch?: string;
  archived?: boolean;
  push?: boolean;
  pulls: FakePull[];
  commits: FakeCommit[];
  comments: Record<number, { id: number; body: string; user: { login: string; id: number }; html_url: string }[]>;
  labels: Record<number, string[]>;
  /**
   * Branch tips for a repo with no bare repository behind it, so `POST /pulls` can open a PR from a
   * branch a test says was pushed. With `gitRoot`, the bare repository's refs are read instead.
   */
  branches?: Record<string, { sha: string; message: string; parents?: string[] }>;
  /** Branches GitHub reports as protected. */
  protectedBranches?: string[];
}

export interface FakeWrite {
  method: string;
  path: string;
  body: unknown;
  token: string;
}

export interface FakeGithubState {
  tokens: Record<string, FakeToken>;
  repos: Record<string, FakeRepo>;
  /** Every request, in order. */
  requests: { method: string; path: string; ifNoneMatch: string | null }[];
  /** Every POST/PATCH/PUT/DELETE. */
  writes: FakeWrite[];
  /** Remaining core rate limit. At 0 every call answers 403 rate-limited. */
  rateRemaining: number;
  /** Fail the next N calls to this path prefix with this status. */
  failNext: { prefix: string; status: number; count: number }[];
  /** Every push over smart HTTP: the repo and whether the token was accepted. */
  pushes: { repo: string; token: string | null; accepted: boolean }[];
  /** Every ref update a push asked for, smart HTTP or `receive`, in order. */
  refUpdates: FakeRefUpdate[];
  /** Review threads, every repo, in the order they were opened. */
  threads: FakeThread[];
  /** Users `GET /users/:login` knows, besides the tokens' own. */
  users: FakeUser[];
}


export interface FakeGithub {
  url: string;
  /** The smart-HTTP git base, when `gitRoot` was given. */
  gitUrl: string | null;
  state: FakeGithubState;
  /** Adds a repo (and returns it for editing). */
  repo(fullName: string, o?: Partial<Omit<FakeRepo, "full_name" | "pulls" | "commits" | "comments" | "labels">>): FakeRepo;
  /** Adds or replaces a PR, with its head commit. */
  pull(fullName: string, p: Partial<FakePull> & { number: number; sha: string }, commit?: Partial<FakeCommit>): FakePull;
  reviews(fullName?: string): FakeWrite[];
  /** Every `POST /repos/:o/:r/pulls` (fix PRs). */
  openedPulls(fullName?: string): FakeWrite[];
  /**
   * With `gitRoot`: a real PR. Makes the bare repository `<gitRoot>/<owner>/<repo>.git` if needed
   * (one commit on `base`), commits `files` on the head branch, sets `refs/pull/<n>/head` and
   * adds the PR, with its patches, to the API.
   */
  gitPull(
    fullName: string,
    p: { number: number; files: Record<string, string>; title?: string; body?: string; base?: string; headRef?: string; message?: string },
  ): FakePull;
  /** With `gitRoot`: the author pushes again to the PR's branch (its head moves). */
  pushToHead(fullName: string, number: number, files: Record<string, string>, message?: string): FakePull;
  /**
   * Without a bare repository: a push of `commit` to `branch`, as GitHub takes it. A branch that
   * exists moves only by a fast-forward (its tip is one of the commit's parents) unless `force`.
   * Open PRs on that branch get the new head. Recorded in `refUpdates`. Throws when refused.
   */
  receive(fullName: string, branch: string, commit: FakeCommit, o?: { force?: boolean }): FakeRefUpdate;
  /** A PR's review threads. */
  threads(fullName: string, number: number): FakeThread[];
  /** Opens a thread as `user` (as a review comment would), for a test that needs one GitHub-side. */
  openThread(fullName: string, number: number, user: FakeThreadUser, body: string, at?: { path?: string; line?: number | null }): FakeThread;
  /** `user` replies in a thread. */
  reply(threadId: string, user: FakeThreadUser, body: string): FakeThreadComment;
  /** `user` resolves a thread. */
  resolve(threadId: string, user: FakeThreadUser): FakeThread;
  close(): Promise<void>;
}

const now = () => new Date().toISOString();
const etagOf = (body: string) => `W/"${createHash("sha1").update(body).digest("hex")}"`;

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = body === null ? "" : JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(text);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text; // not JSON: kept as text for the record
  }
}

const NEEDS: { re: RegExp; method?: string; perm: "contents" | "pull_requests" | "issues" | "metadata"; access: "read" | "write" }[] = [
  { re: /\/pulls\/\d+\/reviews$/, method: "POST", perm: "pull_requests", access: "write" },
  { re: /\/pulls\/\d+\/comments$/, method: "POST", perm: "pull_requests", access: "write" },
  { re: /^\/graphql$/, perm: "pull_requests", access: "read" },
  { re: /\/pulls$/, method: "POST", perm: "pull_requests", access: "write" },
  { re: /\/pulls\/\d+$/, method: "PATCH", perm: "pull_requests", access: "write" },
  { re: /\/issues\/\d+\/(comments|labels)/, method: "POST", perm: "issues", access: "write" },
  { re: /\/issues\/\d+\/labels\//, method: "DELETE", perm: "issues", access: "write" },
  { re: /\/pulls/, perm: "pull_requests", access: "read" },
  { re: /\/commits\//, perm: "contents", access: "read" },
  { re: /\/issues\/\d+\/comments$/, perm: "issues", access: "read" },
];
const RANK = { none: 0, read: 1, write: 2 } as const;

function pullJson(repo: FakeRepo, p: FakePull, url: string) {
  return {
    number: p.number,
    title: p.title,
    body: p.body ?? "",
    html_url: `${url}/${repo.full_name}/pull/${p.number}`,
    state: p.state ?? "open",
    merged: p.merged ?? false,
    merged_at: p.merged ? (p.updated_at ?? now()) : null,
    merge_commit_sha: p.merge_commit_sha ?? null,
    draft: p.draft ?? false,
    user: p.user,
    head: p.head,
    base: { ref: p.base.ref, sha: p.base.sha ?? "0".repeat(40), repo: p.base.repo ?? { full_name: repo.full_name } },
    additions: p.additions ?? 10,
    deletions: p.deletions ?? 2,
    updated_at: p.updated_at ?? now(),
  };
}

export async function startFakeGithub(o: { gitRoot?: string; port?: number } = {}): Promise<FakeGithub> {
  const state: FakeGithubState = {
    tokens: {},
    repos: {},
    requests: [],
    writes: [],
    rateRemaining: 5000,
    failNext: [],
    pushes: [],
    refUpdates: [],
    threads: [],
    users: [],
  };
  /** Push access: the repo says so, else the token's Contents permission. */
  const canPush = (repo: FakeRepo, t: FakeToken) => repo.push ?? RANK[t.permissions?.contents ?? "write"] >= RANK.write;
  const bareOf = (fullName: string) => (o.gitRoot ? join(o.gitRoot, `${fullName}.git`) : null);
  /** A branch tip and its message: the test's record, else the bare repository. */
  function branchTip(repo: FakeRepo, branch: string): { sha: string; message: string; parents?: string[] } | null {
    const known = repo.branches?.[branch];
    if (known) return known;
    const bare = bareOf(repo.full_name);
    if (!bare || !existsSync(bare)) return null;
    const r = spawnSync("git", ["--git-dir", bare, "log", "-1", "--format=%H%n%P%n%B", `refs/heads/${branch}`, "--"], { encoding: "utf8" });
    if (r.status !== 0) return null;
    const [sha, parents, ...msg] = r.stdout.split("\n");
    return sha ? { sha, message: msg.join("\n").trim(), parents: (parents ?? "").split(" ").filter(Boolean) } : null;
  }
  let url = "";
  let nextId = 1000;
  let nextThread = 1;
  const openThread: FakeGithub["openThread"] = (fullName, number, user, body, at = {}) => {
    const id = nextId++;
    const t: FakeThread = {
      id: `PRRT_fake_${nextThread++}`,
      repo: fullName,
      pr: number,
      path: at.path ?? "",
      line: at.line ?? null,
      isResolved: false,
      resolvedBy: null,
      comments: [{ id, body, user: { login: user.login, id: user.id } }],
    };
    state.threads.push(t);
    return t;
  };
  const threadOf = (id: string) => {
    const t = state.threads.find((x) => x.id === id);
    if (!t) throw new Error(`fake GitHub: no thread ${id}`);
    return t;
  };

  function rateHeaders(): Record<string, string> {
    return {
      "x-ratelimit-limit": "5000",
      "x-ratelimit-remaining": String(Math.max(0, state.rateRemaining)),
      "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600),
    };
  }

  async function api(req: IncomingMessage, res: ServerResponse, path: string, query: URLSearchParams): Promise<void> {
    const method = req.method ?? "GET";
    const auth = req.headers.authorization ?? "";
    const token = auth.replace(/^(Bearer|token) /i, "");
    const t = state.tokens[token];
    if (!t) return send(res, 401, { message: "Bad credentials" });
    if (state.rateRemaining <= 0) return send(res, 403, { message: "API rate limit exceeded" }, rateHeaders());
    state.rateRemaining--;
    const fail = state.failNext.find((f) => f.count > 0 && path.startsWith(f.prefix));
    if (fail) {
      fail.count--;
      return send(res, fail.status, { message: `fake failure ${fail.status}` }, rateHeaders());
    }
    const h = rateHeaders();
    const t0 = () => ({ login: t.user.login, id: t.user.id });
    const body = method === "GET" ? null : await readBody(req);
    if (method !== "GET") state.writes.push({ method, path, body, token });
    const need = NEEDS.find((n) => n.re.test(path) && (!n.method || n.method === method));
    if (need) {
      const have = t.permissions?.[need.perm] ?? "write";
      if (RANK[have] < RANK[need.access])
        return send(res, 403, { message: "Resource not accessible by personal access token" }, {
          ...h,
          "x-accepted-github-permissions": `${need.perm}=${need.access}`,
        });
    }
    if (path === "/user") {
      return send(res, 200, t.user, {
        ...h,
        ...(t.expiration ? { "github-authentication-token-expiration": t.expiration } : {}),
        ...(t.oauthScopes !== undefined ? { "x-oauth-scopes": t.oauthScopes } : {}),
      });
    }
    if (path === "/graphql" && method === "POST") {
      const a = threadsAnswer(state.threads, body, (full) => !!state.repos[full]);
      return send(res, a.status, a.body, h);
    }
    const um = /^\/users\/([^/]+)$/.exec(path);
    if (um && method === "GET") {
      const login = decodeURIComponent(um[1]!).toLowerCase();
      const known = [...Object.values(state.tokens).map((x) => x.user), ...state.users].find((u) => u.login.toLowerCase() === login);
      return known ? send(res, 200, known, h) : send(res, 404, { message: "Not Found" }, h);
    }
    if (path === "/user/repos") {
      const all = Object.values(state.repos).map((r) => ({
        full_name: r.full_name,
        private: r.private ?? false,
        default_branch: r.default_branch ?? "main",
        archived: r.archived ?? false,
        permissions: { push: r.push ?? true },
      }));
      const page = Number(query.get("page") ?? "1");
      const per = Number(query.get("per_page") ?? "100");
      const slice = all.slice((page - 1) * per, page * per);
      return send(res, 200, slice, { ...h, ...(all.length > page * per ? { link: `<${url}/user/repos?page=${page + 1}>; rel="next"` } : {}) });
    }
    const m = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path);
    if (!m) return send(res, 404, { message: "Not Found" }, h);
    const full = `${decodeURIComponent(m[1]!)}/${decodeURIComponent(m[2]!)}`;
    const repo = state.repos[full];
    if (!repo) return send(res, 404, { message: "Not Found" }, h);
    const rest = m[3] ?? "";
    if (rest === "")
      return send(res, 200, {
        full_name: repo.full_name,
        private: repo.private ?? false,
        default_branch: repo.default_branch ?? "main",
        archived: repo.archived ?? false,
        permissions: { push: canPush(repo, t) },
      }, h);
    const bm = /^\/branches\/(.+)$/.exec(rest);
    if (bm && method === "GET") {
      const name = decodeURIComponent(bm[1]!);
      return send(res, 200, { name, protected: (repo.protectedBranches ?? []).includes(name) }, h);
    }
    if (rest === "/pulls" && method === "POST") {
      const b = (body ?? {}) as { title?: unknown; head?: unknown; base?: unknown; body?: unknown; draft?: unknown };
      if (typeof b.title !== "string" || typeof b.head !== "string" || typeof b.base !== "string")
        return send(res, 422, { message: "Validation Failed" }, h);
      const headRef = b.head.includes(":") ? b.head.split(":")[1]! : b.head;
      if (repo.pulls.some((p) => p.head.ref === headRef && (p.state ?? "open") === "open"))
        return send(res, 422, { message: `A pull request already exists for ${headRef}.` }, h);
      const tip = branchTip(repo, headRef);
      if (!tip) return send(res, 422, { message: "Validation Failed: head is invalid" }, h);
      const number = Math.max(0, ...repo.pulls.map((p) => p.number)) + 1;
      const p: FakePull = {
        number,
        title: b.title,
        body: typeof b.body === "string" ? b.body : "",
        draft: b.draft === true,
        user: { login: t.user.login, id: t.user.id },
        head: { ref: headRef, sha: tip.sha, repo: { full_name: repo.full_name } },
        base: { ref: b.base },
        updated_at: now(),
      };
      repo.pulls.push(p);
      if (!repo.commits.some((c) => c.sha === tip.sha))
        repo.commits.push({
          sha: tip.sha,
          message: tip.message,
          authorId: t.user.id,
          committerId: t.user.id,
          ...(tip.parents ? { parents: tip.parents } : {}),
        });
      return send(res, 201, pullJson(repo, p, url), h);
    }
    if (rest === "/pulls" && method === "GET") {
      const st = query.get("state") ?? "open";
      const head = query.get("head");
      const list = repo.pulls
        .filter((p) => st === "all" || (p.state ?? "open") === st)
        .filter((p) => !head || `${repo.full_name.split("/")[0]}:${p.head.ref}` === head)
        .map((p) => pullJson(repo, p, url))
        .slice(0, Number(query.get("per_page") ?? "30"));
      const text = JSON.stringify(list);
      const etag = etagOf(text);
      if (req.headers["if-none-match"] === etag) {
        state.rateRemaining++; // GitHub does not count a 304
        res.writeHead(304, { ...h, etag });
        return void res.end();
      }
      return send(res, 200, list, { ...h, etag });
    }
    let pm = /^\/pulls\/(\d+)$/.exec(rest);
    if (pm && method === "PATCH") {
      const p = repo.pulls.find((x) => x.number === Number(pm![1]));
      if (!p) return send(res, 404, { message: "Not Found" }, h);
      const b = (body ?? {}) as { title?: unknown; body?: unknown; base?: unknown; state?: unknown };
      if (b.base !== undefined && (typeof b.base !== "string" || !b.base))
        return send(res, 422, { message: "Validation Failed" }, h);
      if (typeof b.base === "string") {
        if (p.merged || (p.state ?? "open") !== "open")
          return send(res, 422, { message: "Cannot change the base branch of a closed pull request." }, h);
        p.base = { ref: b.base };
      }
      if (typeof b.title === "string") p.title = b.title;
      if (typeof b.body === "string") p.body = b.body;
      if (b.state === "open" || b.state === "closed") p.state = b.state;
      p.updated_at = now();
      return send(res, 200, pullJson(repo, p, url), h);
    }
    if (pm) {
      const p = repo.pulls.find((x) => x.number === Number(pm![1]));
      return p ? send(res, 200, pullJson(repo, p, url), h) : send(res, 404, { message: "Not Found" }, h);
    }
    pm = /^\/pulls\/(\d+)\/files$/.exec(rest);
    if (pm) {
      const p = repo.pulls.find((x) => x.number === Number(pm![1]));
      const page = Number(query.get("page") ?? "1");
      const files = (p?.files ?? []).map((f) => ({ status: "modified", ...f }));
      return send(res, 200, page === 1 ? files : [], h);
    }
    pm = /^\/pulls\/(\d+)\/comments$/.exec(rest);
    if (pm && method === "POST") {
      const n = Number(pm[1]);
      const p = repo.pulls.find((x) => x.number === n);
      const b = (body ?? {}) as { body?: unknown; commit_id?: unknown; path?: unknown; line?: unknown; subject_type?: unknown };
      if (!p) return send(res, 404, { message: "Not Found" }, h);
      if (typeof b.body !== "string" || typeof b.commit_id !== "string" || typeof b.path !== "string")
        return send(res, 422, { message: "Validation Failed" }, h);
      if (b.line === undefined && b.subject_type !== "file") return send(res, 422, { message: "Validation Failed: line or subject_type" }, h);
      if (p.files && !p.files.some((f) => f.filename === b.path))
        return send(res, 422, { message: "Validation Failed: path is not part of the diff" }, h);
      const t = openThread(full, n, t0(), b.body, { path: b.path, line: typeof b.line === "number" ? b.line : null });
      const c = t.comments[0]!;
      return send(res, 201, { id: c.id, node_id: `PRRC_fake_${c.id}`, html_url: `${url}/${full}/pull/${n}#discussion_r${c.id}`, body: c.body, user: c.user }, h);
    }
    pm = /^\/pulls\/(\d+)\/reviews$/.exec(rest);
    if (pm && method === "POST") {
      const r = (body ?? {}) as { comments?: { path?: unknown; line?: unknown; body?: unknown }[] };
      for (const k of r.comments ?? [])
        if (typeof k.body === "string" && typeof k.path === "string")
          openThread(full, Number(pm[1]), t0(), k.body, { path: k.path, line: typeof k.line === "number" ? k.line : null });
      const id = nextId++;
      return send(res, 200, { id, html_url: `${url}/${repo.full_name}/pull/${pm[1]}#pullrequestreview-${id}` }, h);
    }
    pm = /^\/commits\/([0-9a-f]+)$/.exec(rest);
    if (pm) {
      const c = repo.commits.find((x) => x.sha === pm![1]);
      if (!c) return send(res, 404, { message: "No commit found" }, h);
      return send(res, 200, {
        sha: c.sha,
        commit: { message: c.message },
        author: c.authorId ? { id: c.authorId } : null,
        committer: c.committerId ? { id: c.committerId } : null,
        parents: (c.parents ?? []).map((p) => ({ sha: p })),
      }, h);
    }
    pm = /^\/issues\/(\d+)\/comments$/.exec(rest);
    if (pm) {
      const n = Number(pm[1]);
      const list = (repo.comments[n] ??= []);
      if (method === "POST") {
        const id = nextId++;
        const text = (body as { body?: unknown } | null)?.body;
        const c = {
          id,
          body: typeof text === "string" ? text : "",
          user: { login: t.user.login, id: t.user.id },
          html_url: `${url}/${repo.full_name}/pull/${n}#issuecomment-${id}`,
        };
        list.push(c);
        return send(res, 201, c, h);
      }
      const page = Number(query.get("page") ?? "1");
      return send(res, 200, page === 1 ? list : [], h);
    }
    pm = /^\/issues\/(\d+)\/labels$/.exec(rest);
    if (pm && method === "POST") {
      const n = Number(pm[1]);
      const add = ((body as { labels?: string[] })?.labels ?? []).map(String);
      repo.labels[n] = [...new Set([...(repo.labels[n] ?? []), ...add])];
      return send(res, 200, repo.labels[n].map((name) => ({ name })), h);
    }
    pm = /^\/issues\/(\d+)\/labels\/(.+)$/.exec(rest);
    if (pm && method === "DELETE") {
      const n = Number(pm[1]);
      const name = decodeURIComponent(pm[2]!);
      if (!(repo.labels[n] ?? []).includes(name)) return send(res, 404, { message: "Label does not exist" }, h);
      repo.labels[n] = repo.labels[n]!.filter((l) => l !== name);
      return send(res, 200, repo.labels[n].map((x) => ({ name: x })), h);
    }
    return send(res, 404, { message: "Not Found" }, h);
  }

  /**
   * Smart HTTP through `git http-backend` (CGI), for clones of `<gitRoot>/<owner>/<repo>.git`.
   * Reads are open. A push needs basic auth whose password is a known token with Contents write.
   */
  function git(req: IncomingMessage, res: ServerResponse, path: string, query: string): void {
    if (/service=git-receive-pack/.test(query) || path.endsWith("/git-receive-pack")) {
      const m = /^\/([^/]+\/[^/]+)\.git\//.exec(path);
      const repo = m ? state.repos[m[1]!] : undefined;
      const auth = req.headers.authorization ?? "";
      const basic = /^Basic (.+)$/i.exec(auth);
      const password = basic ? Buffer.from(basic[1]!, "base64").toString("utf8").split(":").slice(1).join(":") : null;
      const t = password ? state.tokens[password] : undefined;
      if (!t) {
        res.writeHead(401, { "www-authenticate": 'Basic realm="fake GitHub"' });
        return void res.end();
      }
      const accepted = !!repo && canPush(repo, t);
      // Only the request that carries the pack counts as a push; the ref advertisement is a read.
      if (path.endsWith("/git-receive-pack")) state.pushes.push({ repo: m?.[1] ?? "", token: password, accepted });
      if (!accepted) {
        res.writeHead(403, { "content-type": "text/plain" });
        return void res.end("Permission to push denied.");
      }
      if (path.endsWith("/git-receive-pack") && repo) return void receivePack(req, res, path, query, repo.full_name);
    }
    backend(req, res, path, query);
  }

  /** A push over smart HTTP: the body is read whole, its ref updates recorded once it lands. */
  function receivePack(req: IncomingMessage, res: ServerResponse, path: string, query: string, fullName: string): void {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const commands = pushCommands(body, /gzip/i.test(String(req.headers["content-encoding"] ?? "")));
      backend(req, res, path, query, { body, done: () => state.refUpdates.push(...refUpdatesOf(bareOf(fullName)!, fullName, commands)) });
    });
  }

  /** `git http-backend` (CGI) for one request. `body`: already read; `done`: after the response. */
  function backend(req: IncomingMessage, res: ServerResponse, path: string, query: string, io: { body?: Buffer; done?: () => void } = {}): void {
    const cgi = spawn("git", ["http-backend"], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: o.gitRoot!,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: path,
        QUERY_STRING: query,
        REQUEST_METHOD: req.method ?? "GET",
        CONTENT_TYPE: req.headers["content-type"] ?? "",
        REMOTE_USER: "fake",
      },
    });
    if (io.body) cgi.stdin.end(io.body);
    else req.pipe(cgi.stdin);
    let head = Buffer.alloc(0);
    let headersDone = false;
    cgi.stdout.on("data", (chunk: Buffer) => {
      if (headersDone) return void res.write(chunk);
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) return;
      headersDone = true;
      let status = 200;
      for (const line of head.subarray(0, end).toString("utf8").split("\r\n")) {
        const i = line.indexOf(":");
        if (i < 0) continue;
        const k = line.slice(0, i).trim();
        const v = line.slice(i + 1).trim();
        if (k.toLowerCase() === "status") status = Number(v.split(" ")[0]);
        else res.setHeader(k, v);
      }
      res.statusCode = status;
      res.write(head.subarray(end + 4));
    });
    cgi.on("close", () => {
      io.done?.();
      res.end();
    });
    cgi.on("error", () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  }

  const server: Server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://fake");
    state.requests.push({
      method: req.method ?? "GET",
      path: u.pathname,
      ifNoneMatch: req.headers["if-none-match"] ?? null,
    });
    if (u.pathname.startsWith("/git/") && o.gitRoot) return git(req, res, u.pathname.slice(4), u.search.slice(1));
    api(req, res, u.pathname, u.searchParams).catch(() => {
      if (!res.headersSent) send(res, 500, { message: "fake crashed" });
      else res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(o.port ?? 0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const addRepo: FakeGithub["repo"] = (fullName, extra = {}) => {
    const r: FakeRepo = { full_name: fullName, pulls: [], commits: [], comments: {}, labels: {}, ...extra };
    state.repos[fullName] = r;
    return r;
  };

  const addPull: FakeGithub["pull"] = (fullName, p, commit = {}) => {
    const repo = state.repos[fullName] ?? addRepo(fullName);
    const { sha, ...rest } = p;
    const existing = repo.pulls.find((x) => x.number === p.number);
    const next: FakePull = {
      title: `PR ${p.number}`,
      user: { login: "dev", id: 7 },
      base: { ref: "main" },
      ...existing,
      ...rest,
      head: { ref: `feature-${p.number}`, repo: { full_name: fullName }, ...existing?.head, ...rest.head, sha },
      updated_at: now(),
    };
    repo.pulls = [...repo.pulls.filter((x) => x.number !== p.number), next];
    if (!repo.commits.some((c) => c.sha === sha))
      repo.commits.push({ sha, message: "Change things", authorId: 7, committerId: 7, ...commit });
    return next;
  };

  /** The bare repository of a repo, made with one commit on `main` when missing. */
  function needBare(fullName: string): string {
    const bare = bareOf(fullName);
    if (!bare) throw new Error("fake GitHub: start it with gitRoot to make real pull requests");
    if (!state.repos[fullName]) addRepo(fullName);
    if (existsSync(bare)) return bare;
    mkdirSync(bare, { recursive: true });
    runGit(bare, "init", "-q", "--bare", "-b", "main");
    runGit(bare, "config", "http.receivepack", "true");
    const work = mkdtempSync(join(tmpdir(), "fake-github-work-"));
    try {
      runGit(work, "init", "-q", "-b", "main");
      commitFiles(work, { "README.md": `# ${fullName}\n` }, "Initial commit");
      runGit(work, "push", "-q", bare, "HEAD:refs/heads/main");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
    return bare;
  }

  return {
    url,
    gitUrl: o.gitRoot ? `${url}/git` : null,
    state,
    repo: addRepo,
    pull: addPull,
    reviews(fullName) {
      return state.writes.filter(
        (w) => w.method === "POST" && /\/pulls\/\d+\/reviews$/.test(w.path) && (!fullName || w.path.startsWith(`/repos/${fullName}/`)),
      );
    },
    openedPulls(fullName) {
      return state.writes.filter(
        (w) => w.method === "POST" && /^\/repos\/[^/]+\/[^/]+\/pulls$/.test(w.path) && (!fullName || w.path === `/repos/${fullName}/pulls`),
      );
    },
    gitPull(fullName, p) {
      const bare = needBare(fullName);
      const base = p.base ?? "main";
      const headRef = p.headRef ?? `feature-${p.number}`;
      const work = mkdtempSync(join(tmpdir(), "fake-github-work-"));
      try {
        runGit(work, "clone", "-q", bare, ".");
        runGit(work, "checkout", "-q", "-B", headRef, `origin/${base}`);
        const sha = commitFiles(work, p.files, p.message ?? `Change things in #${p.number}`);
        runGit(work, "push", "-q", "-f", "origin", `HEAD:refs/heads/${headRef}`);
        runGit(bare, "update-ref", `refs/pull/${p.number}/head`, sha);
        const files = Object.keys(p.files).map((filename) => {
          const diff = runGit(work, "diff", `origin/${base}`, "HEAD", "--", filename);
          const at = diff.indexOf("\n@@");
          return { filename, patch: at < 0 ? "" : diff.slice(at + 1) };
        });
        return addPull(
          fullName,
          { number: p.number, sha, title: p.title ?? `PR ${p.number}`, body: p.body ?? "", base: { ref: base }, head: { ref: headRef, sha, repo: { full_name: fullName } }, files },
          { message: p.message ?? `Change things in #${p.number}` },
        );
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    },
    pushToHead(fullName, number, files, message = "Push again") {
      const bare = needBare(fullName);
      const pr = state.repos[fullName]?.pulls.find((x) => x.number === number);
      if (!pr) throw new Error(`fake GitHub: no PR ${fullName}#${number}`);
      const work = mkdtempSync(join(tmpdir(), "fake-github-work-"));
      try {
        runGit(work, "clone", "-q", "--branch", pr.head.ref, bare, ".");
        const sha = commitFiles(work, files, message);
        runGit(work, "push", "-q", "origin", `HEAD:refs/heads/${pr.head.ref}`);
        runGit(bare, "update-ref", `refs/pull/${number}/head`, sha);
        return addPull(fullName, { number, sha, head: { ...pr.head, sha } }, { message });
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    },
    receive(fullName, branch, commit, o = {}) {
      const repo = state.repos[fullName] ?? addRepo(fullName);
      const ref = `refs/heads/${branch}`;
      const open = repo.pulls.filter((p) => p.head.ref === branch && (p.state ?? "open") === "open" && p.head.repo?.full_name === fullName);
      const before = repo.branches?.[branch]?.sha ?? open[0]?.head.sha ?? null;
      const ff = before === null || (commit.parents ?? []).includes(before);
      const update: FakeRefUpdate = { repo: fullName, ref, before, after: commit.sha, forced: !ff, applied: ff || o.force === true };
      state.refUpdates.push(update);
      if (!update.applied) throw new Error(`fake GitHub: ${ref} is not a fast-forward of ${before}; refused`);
      repo.branches = { ...repo.branches, [branch]: { sha: commit.sha, message: commit.message, ...(commit.parents ? { parents: commit.parents } : {}) } };
      if (!repo.commits.some((c) => c.sha === commit.sha)) repo.commits.push(commit);
      for (const p of open) {
        p.head = { ...p.head, sha: commit.sha };
        p.updated_at = now();
      }
      return update;
    },
    threads: (fullName, number) => state.threads.filter((t) => t.repo === fullName && t.pr === number),
    openThread,
    reply(threadId, user, body) {
      const c: FakeThreadComment = { id: nextId++, body, user: { login: user.login, id: user.id } };
      threadOf(threadId).comments.push(c);
      return c;
    },
    resolve(threadId, user) {
      const t = threadOf(threadId);
      t.isResolved = true;
      t.resolvedBy = { login: user.login, id: user.id };
      return t;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
