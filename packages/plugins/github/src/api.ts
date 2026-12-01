// The GitHub REST client, plus GraphQL for review threads (github-autofix design §2.4) and their
// replies (github-loop design §5). Host-side only: the token is attached here and nowhere else, to
// the configured API host only, and redirects are never followed with it (design §6.8, S-15). A CI
// job's log is the one redirect followed, without the token, to GitHub's log hosts only
// (github-loop design §3.1). Every answer is parsed with a
// small schema of the fields the plugin reads; everything GitHub sends is untrusted text.
import { CodedError } from "@polvo/base";
import { z } from "zod";

import type { GithubEnv } from "./env.js";
import { isLogHost, JOB_LOG_BYTES, lastBytes } from "./log-hosts.js";

export type GithubErrorKind =
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "rate_limited"
  | "invalid"
  | "network"
  | "other";

export interface GithubErrorOptions {
  /** GitHub's HTTP status, when it answered. */
  status?: number | null;
  /** `x-accepted-github-permissions` of a 403: what the token lacks, e.g. `pull_requests=write`. */
  acceptedPermissions?: string | null;
  /** For `rate_limited`: when the limit resets. */
  resetAt?: Date | null;
  cause?: unknown;
}

export class GithubError extends CodedError<GithubErrorKind> {
  /** The error's `code`, by its older name. */
  readonly kind: GithubErrorKind;
  readonly status: number | null;
  readonly acceptedPermissions: string | null;
  readonly resetAt: Date | null;
  constructor(kind: GithubErrorKind, message: string, options: GithubErrorOptions = {}) {
    super(kind, message, { cause: options.cause });
    this.name = "GithubError";
    this.kind = kind;
    this.status = options.status ?? null;
    this.acceptedPermissions = options.acceptedPermissions ?? null;
    this.resetAt = options.resetAt ?? null;
  }
}

export const isGithubError = (e: unknown): e is GithubError => e instanceof GithubError;

export interface RateLimit {
  limit: number;
  remaining: number;
  resetsAt: string;
}

export interface GithubApiOptions {
  env: GithubEnv;
  token: string;
  signal?: AbortSignal;
  /** Called with the rate-limit headers of every answer. */
  onRate?: (r: RateLimit) => void;
  fetch?: typeof fetch;
}

const user = z.object({ id: z.number(), login: z.string(), avatar_url: z.string().nullable().optional() });
const repo = z.object({
  full_name: z.string(),
  private: z.boolean(),
  default_branch: z.string().default("main"),
  archived: z.boolean().default(false),
  permissions: z.object({ push: z.boolean().optional() }).partial().optional(),
});
const branchRef = z.object({ ref: z.string(), sha: z.string(), repo: z.object({ full_name: z.string() }).nullable().optional() });
const pull = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string().nullable().optional(),
  html_url: z.string(),
  state: z.string(),
  draft: z.boolean().default(false),
  merged: z.boolean().optional(),
  merged_at: z.string().nullable().optional(),
  user: z.object({ login: z.string(), id: z.number().optional() }).nullable(),
  head: branchRef,
  base: branchRef,
  /** Null while GitHub is still computing it (github-loop design §4.2). */
  mergeable: z.boolean().nullable().optional(),
  /** `clean`, `dirty` (conflict), `behind`, `blocked`, `unstable`, `unknown`… */
  mergeable_state: z.string().optional(),
  additions: z.number().optional(),
  deletions: z.number().optional(),
  updated_at: z.string(),
});
const prFile = z.object({ filename: z.string(), patch: z.string().optional(), status: z.string() });
const commit = z.object({
  sha: z.string(),
  commit: z.object({ message: z.string() }),
  author: z.object({ id: z.number() }).nullable().optional(),
  committer: z.object({ id: z.number() }).nullable().optional(),
  parents: z.array(z.object({ sha: z.string() })).optional(),
});
const comment = z.object({
  id: z.number(),
  html_url: z.string(),
  body: z.string().nullable().optional(),
  user: z.object({ login: z.string(), id: z.number() }).nullable(),
  /** The writer's tie to the repository (`OWNER`, `MEMBER`, `COLLABORATOR`, `CONTRIBUTOR`, `NONE`…). */
  author_association: z.string().optional(),
});
const review = z.object({ id: z.number(), html_url: z.string() });
const reviewComment = z.object({ id: z.number(), html_url: z.string() });
/** A GraphQL actor: a user (or bot) has a numeric `databaseId`; some actors have none. */
const actor = z.object({ login: z.string(), databaseId: z.number().nullable().optional() }).nullable();
const thread = z.object({
  id: z.string(),
  isResolved: z.boolean(),
  resolvedBy: actor.optional(),
  comments: z.object({
    nodes: z.array(
      z.object({
        databaseId: z.number().nullable().optional(),
        body: z.string(),
        author: actor.optional(),
        authorAssociation: z.string().nullable().optional(),
      }),
    ),
  }),
});
const threadsPage = z.object({
  data: z
    .object({
      repository: z
        .object({
          pullRequest: z
            .object({
              reviewThreads: z.object({
                pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
                nodes: z.array(thread),
              }),
            })
            .nullable(),
        })
        .nullable(),
    })
    .nullable()
    .optional(),
  errors: z.array(z.object({ message: z.string() })).optional(),
});
const branch = z.object({ name: z.string(), protected: z.boolean().default(false) });
const fileContent = z.object({ type: z.string(), encoding: z.string().optional(), content: z.string().optional() });
const label = z.object({ name: z.string() });
const branchTip = z.object({ commit: z.object({ sha: z.string() }).optional() });
const checkRun = z.object({
  name: z.string().optional(),
  /** The app that made it: `github-actions` for an Actions job. */
  app: z.object({ slug: z.string().optional() }).nullable().optional(),
  status: z.string(),
  conclusion: z.string().nullable().optional(),
  html_url: z.string().nullable().optional(),
});
const checkRuns = z.object({ check_runs: z.array(checkRun) });
const actionsRun = z.object({
  id: z.number(),
  name: z.string().nullable().optional(),
  workflow_id: z.number().optional(),
  event: z.string().optional(),
  head_sha: z.string(),
  status: z.string().nullable(),
  conclusion: z.string().nullable().optional(),
  html_url: z.string(),
  run_attempt: z.number().optional(),
});
const actionsRuns = z.object({ workflow_runs: z.array(actionsRun) });
const actionsJob = z.object({
  id: z.number(),
  run_id: z.number(),
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable().optional(),
  html_url: z.string().nullable().optional(),
  run_attempt: z.number().optional(),
  /** The steps that ran; `[]` for a job no runner ever picked up (`neverStarted` in `ci.ts`). */
  steps: z.array(z.unknown()).optional(),
  /** The runner that ran it: null (or 0) when none did. */
  runner_id: z.number().nullable().optional(),
  runner_name: z.string().nullable().optional(),
});
const actionsJobs = z.object({ jobs: z.array(actionsJob) });
const updateBranchAnswer = z.object({ message: z.string().optional() });
const threadReply = z.object({
  data: z
    .object({
      addPullRequestReviewThreadReply: z
        .object({ comment: z.object({ databaseId: z.number().nullable().optional(), url: z.string().optional() }).nullable() })
        .nullable(),
    })
    .nullable()
    .optional(),
  errors: z.array(z.object({ message: z.string() })).optional(),
});
const threadResolve = z.object({
  data: z
    .object({ resolveReviewThread: z.object({ thread: z.object({ id: z.string(), isResolved: z.boolean() }).nullable() }).nullable() })
    .nullable()
    .optional(),
  errors: z.array(z.object({ message: z.string() })).optional(),
});
const commitStatus = z.object({ state: z.string(), context: z.string().optional(), target_url: z.string().nullable().optional() });
const combinedStatus = z.object({ statuses: z.array(commitStatus) });

export type GhUser = z.infer<typeof user>;
export type GhRepoInfo = z.infer<typeof repo>;
export type GhPull = z.infer<typeof pull>;
export type GhPrFile = z.infer<typeof prFile>;
export type GhCommit = z.infer<typeof commit>;
export type GhComment = z.infer<typeof comment>;
export type GhActionsRun = z.infer<typeof actionsRun>;
export type GhActionsJob = z.infer<typeof actionsJob>;
export type GhCheckRun = z.infer<typeof checkRun>;

/** A review thread as the GraphQL API has it, with numeric ids flattened. Untrusted text. */
export interface GhThread {
  id: string;
  isResolved: boolean;
  /** Who resolved it: numeric id, or null (unresolved, or an actor with no id). */
  resolvedBy: { id: number | null; login: string } | null;
  /**
   * In thread order: the first one opened the thread. `association` is GitHub's
   * `authorAssociation` (`OWNER`, `MEMBER`, `COLLABORATOR`, `NONE`…), null when it sent none.
   */
  comments: { id: number | null; body: string; author: { id: number | null; login: string } | null; association: string | null }[];
}

/** Review threads per GraphQL page, comments read per thread, and pages read at most. */
const THREADS_PER_PAGE = 50;
const COMMENTS_PER_THREAD = 100;
const THREAD_PAGES = 5;

const THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: ${THREADS_PER_PAGE}, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          isResolved
          resolvedBy { login databaseId }
          comments(first: ${COMMENTS_PER_THREAD}) {
            nodes { databaseId body authorAssociation author { login ... on User { databaseId } ... on Bot { databaseId } } }
          }
        }
      }
    }
  }
}`;

type ThreadsPage = z.infer<typeof threadsPage>;
type ThreadList = NonNullable<NonNullable<NonNullable<ThreadsPage["data"]>["repository"]>["pullRequest"]>["reviewThreads"];

const actorOf = (a: z.infer<typeof actor> | undefined) => (a ? { id: a.databaseId ?? null, login: a.login } : null);

const REPLY_MUTATION = `mutation($thread: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) {
    comment { databaseId url }
  }
}`;

const RESOLVE_MUTATION = `mutation($thread: ID!) {
  resolveReviewThread(input: { threadId: $thread }) { thread { id isResolved } }
}`;

export interface InlineComment {
  path: string;
  line: number;
  side: "RIGHT";
  body: string;
}

interface Answer {
  status: number;
  headers: Headers;
  body: unknown;
}

function rateOf(h: Headers): RateLimit | null {
  const limit = Number(h.get("x-ratelimit-limit"));
  const remaining = Number(h.get("x-ratelimit-remaining"));
  const reset = Number(h.get("x-ratelimit-reset"));
  if (!h.has("x-ratelimit-limit") || !Number.isFinite(limit) || !Number.isFinite(remaining))
    return null;
  return {
    limit,
    remaining,
    resetsAt: new Date((Number.isFinite(reset) ? reset : 0) * 1000).toISOString(),
  };
}

function failure(a: Answer, what: string): GithubError {
  const message =
    a.body && typeof a.body === "object" && typeof (a.body as { message?: unknown }).message === "string"
      ? String((a.body as { message: string }).message).slice(0, 200)
      : `HTTP ${a.status}`;
  const rate = rateOf(a.headers);
  const limited = (a.status === 403 || a.status === 429) && rate !== null && rate.remaining === 0;
  if (limited || a.status === 429)
    return new GithubError("rate_limited", `GitHub's rate limit is used up (${what}).`, {
      status: a.status,
      resetAt: rate ? new Date(rate.resetsAt) : null,
    });
  if (a.status === 401) return new GithubError("unauthorized", `GitHub refused the token (${what}).`, { status: 401 });
  if (a.status === 403)
    return new GithubError("forbidden", `GitHub refused ${what}: ${message}`, {
      status: 403,
      acceptedPermissions: a.headers.get("x-accepted-github-permissions"),
    });
  if (a.status === 404) return new GithubError("not_found", `GitHub has no ${what}.`, { status: 404 });
  if (a.status === 422) return new GithubError("invalid", `GitHub refused ${what}: ${message}`, { status: 422 });
  return new GithubError("other", `GitHub answered ${a.status} to ${what}: ${message}`, { status: a.status });
}

const enc = encodeURIComponent;
const repoPath = (fullName: string) => {
  const [o = "", r = ""] = fullName.split("/");
  return `/repos/${enc(o)}/${enc(r)}`;
};

/** The REST calls the plugin makes. One per token use; nothing here keeps the token. */
export function createGithubApi(o: GithubApiOptions) {
  const doFetch = o.fetch ?? fetch;
  const base = new URL(o.env.apiBase);
  if (!o.env.allowedHosts.includes(base.host))
    throw new GithubError("other", `The GitHub token may not be sent to ${base.host}.`);

  async function call(
    method: string,
    path: string,
    opts: { body?: unknown; etag?: string | null; what: string },
  ): Promise<Answer> {
    const url = new URL(`${base.pathname.replace(/\/$/, "")}${path}`, base);
    if (url.host !== base.host) throw new GithubError("other", "Refused: a path left the API host.");
    let res: Response;
    try {
      res = await doFetch(url, {
        method,
        redirect: "manual",
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${o.token}`,
          "x-github-api-version": "2022-11-28",
          "user-agent": "polvo",
          ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
          ...(opts.etag ? { "if-none-match": opts.etag } : {}),
        },
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
        ...(o.signal ? { signal: o.signal } : {}),
      });
    } catch (err) {
      if (o.signal?.aborted) throw err;
      throw new GithubError("network", `Could not reach GitHub (${opts.what}).`, { cause: err });
    }
    const rate = rateOf(res.headers);
    if (rate) o.onRate?.(rate);
    const text = res.status === 204 || res.status === 304 ? "" : await res.text();
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null; // ignore: not JSON, which callers treat as an empty answer
      }
    }
    return { status: res.status, headers: res.headers, body };
  }

  async function json<T>(
    method: string,
    path: string,
    schema: z.ZodType<T>,
    opts: { body?: unknown; what: string },
  ): Promise<{ data: T; headers: Headers }> {
    const a = await call(method, path, opts);
    if (a.status < 200 || a.status >= 300) throw failure(a, opts.what);
    const parsed = schema.safeParse(a.body);
    if (!parsed.success) throw new GithubError("other", `GitHub sent an answer polvo cannot read (${opts.what}).`);
    return { data: parsed.data, headers: a.headers };
  }

  /** Follows `per_page=100` pages up to `maxPages`. `truncated`: more pages were left. */
  async function pages<T>(
    path: string,
    schema: z.ZodType<T>,
    o2: { maxPages: number; what: string },
  ): Promise<{ items: T[]; truncated: boolean }> {
    const items: T[] = [];
    for (let page = 1; page <= o2.maxPages; page++) {
      const sep = path.includes("?") ? "&" : "?";
      const { data, headers } = await json("GET", `${path}${sep}per_page=100&page=${page}`, z.array(schema), {
        what: o2.what,
      });
      items.push(...data);
      const more = /rel="next"/.test(headers.get("link") ?? "");
      if (!more) return { items, truncated: false };
    }
    return { items, truncated: true };
  }

  return {
    /** `GET /user`, with the token's expiry and classic scopes. */
    async user() {
      const { data, headers } = await json("GET", "/user", user, { what: "the token's account" });
      return {
        user: data,
        expiration: headers.get("github-authentication-token-expiration"),
        oauthScopes: headers.get("x-oauth-scopes"),
      };
    },
    /** The repos the token can see, at most 500. */
    repos: () =>
      pages("/user/repos?sort=full_name&affiliation=owner,collaborator,organization_member", repo, {
        maxPages: 5,
        what: "the repository list",
      }),
    repo: async (fullName: string) => (await json("GET", repoPath(fullName), repo, { what: fullName })).data,
    /** A branch: whether GitHub protects it. */
    branch: async (fullName: string, name: string) =>
      (
        await json("GET", `${repoPath(fullName)}/branches/${enc(name)}`, branch, {
          what: `the branch ${name} of ${fullName}`,
        })
      ).data,
    /** Open PRs, conditional on the stored ETag: `null` on 304. */
    async openPulls(fullName: string, etag: string | null) {
      const a = await call("GET", `${repoPath(fullName)}/pulls?state=open&per_page=100&sort=updated&direction=desc`, {
        etag,
        what: `the open pull requests of ${fullName}`,
      });
      if (a.status === 304) return null;
      if (a.status !== 200) throw failure(a, `the open pull requests of ${fullName}`);
      const parsed = z.array(pull).safeParse(a.body);
      if (!parsed.success) throw new GithubError("other", "GitHub sent a pull request list polvo cannot read.");
      return { pulls: parsed.data, etag: a.headers.get("etag") };
    },
    pulls: (fullName: string, state: "open" | "closed" | "all", limit: number) =>
      json("GET", `${repoPath(fullName)}/pulls?state=${state}&per_page=${limit}&sort=updated&direction=desc`, z.array(pull), {
        what: `the pull requests of ${fullName}`,
      }).then((r) => r.data),
    pull: async (fullName: string, n: number) =>
      (await json("GET", `${repoPath(fullName)}/pulls/${n}`, pull, { what: `${fullName}#${n}` })).data,
    pullFiles: async (fullName: string, n: number) =>
      (await pages(`${repoPath(fullName)}/pulls/${n}/files`, prFile, { maxPages: 30, what: `the files of ${fullName}#${n}` }))
        .items,
    commit: async (fullName: string, sha: string) =>
      (await json("GET", `${repoPath(fullName)}/commits/${enc(sha)}`, commit, { what: `commit ${sha.slice(0, 12)}` })).data,
    /** The latest comments on a PR's conversation, oldest first. */
    comments: async (fullName: string, n: number) =>
      (
        await pages(`${repoPath(fullName)}/issues/${n}/comments`, comment, {
          maxPages: 3,
          what: `the comments of ${fullName}#${n}`,
        })
      ).items,
    /** Always a COMMENT review: this client cannot approve or request changes. */
    review: async (
      fullName: string,
      n: number,
      r: { commitId: string; body: string; comments: InlineComment[] },
    ) =>
      (
        await json("POST", `${repoPath(fullName)}/pulls/${n}/reviews`, review, {
          body: { commit_id: r.commitId, body: r.body, event: "COMMENT", comments: r.comments },
          what: `a review on ${fullName}#${n}`,
        })
      ).data,
    /**
     * One review comment that opens its own thread: on `line` of `path` (the head's side) when
     * given, else on the file as a whole.
     */
    reviewComment: async (
      fullName: string,
      n: number,
      c: { commitId: string; path: string; line: number | null; body: string },
    ) =>
      (
        await json("POST", `${repoPath(fullName)}/pulls/${n}/comments`, reviewComment, {
          body: {
            body: c.body,
            commit_id: c.commitId,
            path: c.path,
            ...(c.line ? { line: c.line, side: "RIGHT" } : { subject_type: "file" }),
          },
          what: `a review comment on ${fullName}#${n}`,
        })
      ).data,
    /**
     * A PR's review threads (GraphQL: the resolved state exists nowhere else), at most 250, each
     * with its first 100 comments. `truncated`: more threads were left.
     */
    async reviewThreads(fullName: string, n: number): Promise<{ threads: GhThread[]; truncated: boolean }> {
      const [owner = "", name = ""] = fullName.split("/");
      const threads: GhThread[] = [];
      let cursor: string | null = null;
      const what = `the review threads of ${fullName}#${n}`;
      for (let page = 1; page <= THREAD_PAGES; page++) {
        const variables: Record<string, unknown> = { owner, name, number: n, cursor };
        const answer: { data: ThreadsPage } = await json("POST", "/graphql", threadsPage, {
          body: { query: THREADS_QUERY, variables },
          what,
        });
        const data: ThreadsPage = answer.data;
        if (data.errors?.length) throw new GithubError("other", `GitHub refused ${what}: ${data.errors[0]!.message.slice(0, 200)}`);
        const list: ThreadList | undefined = data.data?.repository?.pullRequest?.reviewThreads;
        if (!list) throw new GithubError("not_found", `GitHub has no ${what}.`, { status: 404 });
        for (const t of list.nodes)
          threads.push({
            id: t.id,
            isResolved: t.isResolved,
            resolvedBy: actorOf(t.resolvedBy),
            comments: t.comments.nodes.map((c) => ({ id: c.databaseId ?? null, body: c.body, author: actorOf(c.author), association: c.authorAssociation ?? null })),
          });
        if (!list.pageInfo.hasNextPage || !list.pageInfo.endCursor) return { threads, truncated: false };
        cursor = list.pageInfo.endCursor;
      }
      return { threads, truncated: true };
    },
    /**
     * A file's text at `ref` (the default branch when absent), at most 1 MB as GitHub serves it.
     * Null when there is no such file. Untrusted text.
     */
    async fileText(fullName: string, path: string, ref?: string): Promise<string | null> {
      const what = `${path} in ${fullName}`;
      const q = ref ? `?ref=${enc(ref)}` : "";
      const a = await call("GET", `${repoPath(fullName)}/contents/${path.split("/").map(enc).join("/")}${q}`, { what });
      if (a.status === 404) return null;
      if (a.status !== 200) throw failure(a, what);
      const parsed = fileContent.safeParse(a.body);
      if (!parsed.success || parsed.data.type !== "file" || parsed.data.encoding !== "base64") return null;
      return Buffer.from(parsed.data.content ?? "", "base64").toString("utf8");
    },
    /** A user by login: its numeric id, which never changes when the login does. */
    userByLogin: async (login: string) =>
      (await json("GET", `/users/${enc(login)}`, user, { what: `the GitHub user ${login}` })).data,
    comment: async (fullName: string, n: number, body: string) =>
      (
        await json("POST", `${repoPath(fullName)}/issues/${n}/comments`, comment, {
          body: { body },
          what: `a comment on ${fullName}#${n}`,
        })
      ).data,
    addLabels: async (fullName: string, n: number, labels: string[]) =>
      (
        await json("POST", `${repoPath(fullName)}/issues/${n}/labels`, z.array(label), {
          body: { labels },
          what: `labels on ${fullName}#${n}`,
        })
      ).data.map((l) => l.name),
    /** A branch's head commit, or null when GitHub has no such branch. */
    async branchHead(fullName: string, name: string): Promise<string | null> {
      const what = `the branch ${name} of ${fullName}`;
      const a = await call("GET", `${repoPath(fullName)}/branches/${enc(name)}`, { what });
      if (a.status === 404) return null;
      if (a.status !== 200) throw failure(a, what);
      const parsed = branchTip.safeParse(a.body);
      return parsed.success ? (parsed.data.commit?.sha ?? null) : null;
    },
    /** Pull requests whose head is `owner:branch` in this repository, any state, newest first. */
    pullsByHead: (fullName: string, branch: string) =>
      json(
        "GET",
        `${repoPath(fullName)}/pulls?state=all&head=${enc(`${fullName.split("/")[0] ?? ""}:${branch}`)}&per_page=10&sort=created&direction=desc`,
        z.array(pull),
        { what: `the pull requests of ${branch} in ${fullName}` },
      ).then((r) => r.data),
    /**
     * The check runs on a commit (at most 100). GitHub's list of what a fine-grained token's
     * permissions open has no Checks and no check-runs endpoint: on a private repository it is
     * refused (403). A classic token needs the `repo` scope for a private repository.
     */
    checkRuns: async (fullName: string, sha: string) =>
      (
        await json("GET", `${repoPath(fullName)}/commits/${enc(sha)}/check-runs?per_page=100`, checkRuns, {
          what: `the check runs of ${sha.slice(0, 12)}`,
        })
      ).data.check_runs,
    /** The commit statuses on a commit (the legacy status API), latest per context. */
    statuses: async (fullName: string, sha: string) =>
      (
        await json("GET", `${repoPath(fullName)}/commits/${enc(sha)}/status?per_page=100`, combinedStatus, {
          what: `the statuses of ${sha.slice(0, 12)}`,
        })
      ).data.statuses,
    /** The Actions workflow runs of a commit (at most 100), newest first. Needs Actions read. */
    actionsRuns: async (fullName: string, headSha: string) =>
      (
        await json("GET", `${repoPath(fullName)}/actions/runs?head_sha=${enc(headSha)}&per_page=100`, actionsRuns, {
          what: `the CI runs of ${headSha.slice(0, 12)}`,
        })
      ).data.workflow_runs,
    /** The jobs of a workflow run's latest attempt (at most 100). */
    runJobs: async (fullName: string, runId: number) =>
      (
        await json("GET", `${repoPath(fullName)}/actions/runs/${runId}/jobs?filter=latest&per_page=100`, actionsJobs, {
          what: `the jobs of CI run ${runId}`,
        })
      ).data.jobs,
    /**
     * The end of a CI job's log, at most `maxBytes`. GitHub answers with a redirect to a signed
     * URL; it is followed once, without the token, and only to GitHub's log hosts (`LOG_HOSTS`).
     * Null when the job has no log (yet). Untrusted text.
     */
    async jobLog(fullName: string, jobId: number, maxBytes = JOB_LOG_BYTES): Promise<string | null> {
      const what = `the log of CI job ${jobId}`;
      const a = await call("GET", `${repoPath(fullName)}/actions/jobs/${jobId}/logs`, { what });
      if (a.status === 404 || a.status === 410) return null;
      if (a.status !== 302 && a.status !== 301 && a.status !== 307) throw failure(a, what);
      let to: URL;
      try {
        to = new URL(a.headers.get("location") ?? "");
      } catch (err) {
        throw new GithubError("other", `GitHub sent no usable address for ${what}.`, { cause: err });
      }
      if (to.protocol !== "https:" || to.username || to.password || !isLogHost(to.hostname))
        throw new GithubError("other", `Refused: ${what} is on ${to.hostname || "no host"}, not a GitHub log host.`);
      let res: Response;
      try {
        // A fresh request: no Authorization, no cookies, no further redirect.
        res = await doFetch(to, {
          method: "GET",
          redirect: "manual",
          headers: { "user-agent": "polvo" },
          ...(o.signal ? { signal: o.signal } : {}),
        });
      } catch (err) {
        if (o.signal?.aborted) throw err;
        throw new GithubError("network", `Could not reach GitHub's log host (${what}).`, { cause: err });
      }
      if (res.status === 404) return null;
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => undefined); // ignore: the body is dropped; its status is the error
        throw new GithubError("other", `GitHub's log host answered ${res.status} to ${what}.`, { status: res.status });
      }
      return lastBytes(res, maxBytes, o.signal);
    },
    /** Re-runs the failed jobs of a finished workflow run. Needs Actions write. */
    async rerunFailedJobs(fullName: string, runId: number): Promise<void> {
      const what = `a re-run of CI run ${runId}`;
      const a = await call("POST", `${repoPath(fullName)}/actions/runs/${runId}/rerun-failed-jobs`, { body: {}, what });
      if (a.status < 200 || a.status >= 300) throw failure(a, what);
    },
    /**
     * Merges the base into the PR's branch on GitHub (github-loop design §4.3), only while its head
     * is `expectedHeadSha`. GitHub answers 202 and does it in the background.
     */
    updateBranch: async (fullName: string, n: number, expectedHeadSha: string) =>
      (
        await json("PUT", `${repoPath(fullName)}/pulls/${n}/update-branch`, updateBranchAnswer, {
          body: { expected_head_sha: expectedHeadSha },
          what: `an update of ${fullName}#${n} from its base`,
        })
      ).data,
    /** A reply in a review thread (GraphQL id), github-loop design §5. */
    async replyToThread(threadId: string, body: string): Promise<{ id: number | null; url: string | null }> {
      const what = "a reply in a review thread";
      const { data } = await json("POST", "/graphql", threadReply, {
        body: { query: REPLY_MUTATION, variables: { thread: threadId, body } },
        what,
      });
      if (data.errors?.length) throw new GithubError("other", `GitHub refused ${what}: ${data.errors[0]!.message.slice(0, 200)}`);
      const c = data.data?.addPullRequestReviewThreadReply?.comment;
      if (!c) throw new GithubError("not_found", `GitHub has no such review thread (${what}).`, { status: 404 });
      return { id: c.databaseId ?? null, url: c.url ?? null };
    },
    /** Resolves a review thread (GraphQL id). */
    async resolveThread(threadId: string): Promise<boolean> {
      const what = "resolving a review thread";
      const { data } = await json("POST", "/graphql", threadResolve, {
        body: { query: RESOLVE_MUTATION, variables: { thread: threadId } },
        what,
      });
      if (data.errors?.length) throw new GithubError("other", `GitHub refused ${what}: ${data.errors[0]!.message.slice(0, 200)}`);
      const t = data.data?.resolveReviewThread?.thread;
      if (!t) throw new GithubError("not_found", `GitHub has no such review thread (${what}).`, { status: 404 });
      return t.isResolved;
    },
    async removeLabel(fullName: string, n: number, name: string): Promise<string[]> {
      const a = await call("DELETE", `${repoPath(fullName)}/issues/${n}/labels/${enc(name)}`, {
        what: `a label on ${fullName}#${n}`,
      });
      if (a.status === 404) return [];
      if (a.status !== 200) throw failure(a, `a label on ${fullName}#${n}`);
      const parsed = z.array(label).safeParse(a.body);
      return parsed.success ? parsed.data.map((l) => l.name) : [];
    },
  };
}

export type GithubApi = ReturnType<typeof createGithubApi>;
