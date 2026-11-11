// A local fake of the GitHub REST endpoints the plugin calls, for tests and the live check
// (`POLVO_GITHUB_API_BASE`). State is plain data the test edits; every write is recorded. With
// `gitRoot` it also serves bare repositories over smart HTTP through `git http-backend`, so a
// managed workspace can clone from it (`POLVO_GITHUB_GIT_BASE`).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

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
  const state: FakeGithubState = { tokens: {}, repos: {}, requests: [], writes: [], rateRemaining: 5000, failNext: [] };
  let url = "";
  let nextId = 1000;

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
        permissions: { push: repo.push ?? true },
      }, h);
    if (rest === "/pulls" && method === "GET") {
      const st = query.get("state") ?? "open";
      const list = repo.pulls
        .filter((p) => st === "all" || (p.state ?? "open") === st)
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
    pm = /^\/pulls\/(\d+)\/reviews$/.exec(rest);
    if (pm && method === "POST") {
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

  /** Smart HTTP through `git http-backend` (CGI), for clones of `<gitRoot>/<owner>/<repo>.git`. */
  function git(req: IncomingMessage, res: ServerResponse, path: string, query: string): void {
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
    req.pipe(cgi.stdin);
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
    cgi.on("close", () => res.end());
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

  return {
    url,
    gitUrl: o.gitRoot ? `${url}/git` : null,
    state,
    repo: addRepo,
    pull(fullName, p, commit = {}) {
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
    },
    reviews(fullName) {
      return state.writes.filter(
        (w) => w.method === "POST" && /\/pulls\/\d+\/reviews$/.test(w.path) && (!fullName || w.path.startsWith(`/repos/${fullName}/`)),
      );
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
