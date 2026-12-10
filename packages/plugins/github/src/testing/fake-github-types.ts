// The shapes of `fake-github.ts`: the state a test edits and the handle `startFakeGithub` returns.
import type { FakeRefUpdate } from "./fake-push.js";
import type { FakeThread, FakeThreadComment, FakeThreadUser } from "./fake-threads.js";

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
  permissions?: Partial<Record<"contents" | "pull_requests" | "issues" | "metadata" | "actions", "none" | "read" | "write">>;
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
  /** GitHub's merge check: null while it computes. Absent: not in the answer. */
  mergeable?: boolean | null;
  /** `clean`, `dirty`, `behind`… `PUT /pulls/:n/update-branch` answers 202 and changes nothing. */
  mergeable_state?: string;
}

export interface FakeCommit {
  sha: string;
  message: string;
  authorId?: number | null;
  committerId?: number | null;
  /** ISO time GitHub gives as the commit's committer date. */
  committedAt?: string;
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
  /**
   * Issue comments per PR. `author_association` as GitHub sends it (`OWNER`, `MEMBER`,
   * `COLLABORATOR`, `CONTRIBUTOR`, `NONE`…); a comment the plugin posts is `COLLABORATOR`, the
   * token's account being one. A test that writes one by hand without it gets none back.
   */
  comments: Record<number, { id: number; body: string; user: { login: string; id: number }; html_url: string; author_association?: string }[]>;
  labels: Record<number, string[]>;
  /**
   * Branch tips for a repo with no bare repository behind it, so `POST /pulls` can open a PR from a
   * branch a test says was pushed. With `gitRoot`, the bare repository's refs are read instead.
   */
  branches?: Record<string, { sha: string; message: string; parents?: string[] }>;
  /** Branches GitHub reports as protected. */
  protectedBranches?: string[];
  /**
   * Files on the default branch, by path, for `GET /contents/:path`. With a bare repository and a
   * `?ref=`, the file is read from git at that ref instead.
   */
  files?: Record<string, string>;
  /**
   * Issues by number, for `GET /issues/:n`. A number that is a PR answers the PR as an issue, with
   * `pull_request` set. Comments are `comments[n]`, as a PR's.
   */
  issues?: Record<number, { title: string; body?: string; user: { login: string; id: number }; author_association?: string; state?: "open" | "closed" }>;
  /**
   * Checks on a commit, by sha, for `GET /commits/:sha/check-runs` and `/status`. `denied` lists
   * the reads that answer 403 (a token without the checks or statuses permission).
   */
  checks?: Record<
    string,
    {
      /** `app.slug` `github-actions` for an Actions job's own check run. */
      runs?: { name?: string; app?: { slug: string }; status: string; conclusion?: string | null; html_url?: string }[];
      statuses?: { state: string; target_url?: string | null }[];
      denied?: ("runs" | "statuses")[];
    }
  >;
  /**
   * Actions runs, every commit. `POST /actions/runs/:id/rerun-failed-jobs` puts a run back to
   * `queued` with its attempt raised. `GET /actions/jobs/:id/logs` redirects to `logUrl(jobId)`.
   */
  actions?: FakeActionsRun[];
}

/** An Actions workflow run on a commit, for `GET /actions/runs?head_sha=`. */
export interface FakeActionsRun {
  id: number;
  name?: string;
  workflow_id?: number;
  event?: string;
  head_sha: string;
  status: "queued" | "in_progress" | "completed";
  conclusion?: string | null;
  run_attempt?: number;
  /** The run's jobs, for `GET /actions/runs/:id/jobs`. */
  jobs?: {
    id: number;
    name: string;
    status: string;
    conclusion?: string | null;
    /** Left out: the job carries none of these (as the fake always did). */
    steps?: { name: string; status: string; conclusion: string | null; number: number }[];
    runner_id?: number | null;
    runner_name?: string | null;
  }[];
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
  /** With `gitRoot`: the author pushes again to the PR's branch (its head moves). A null file is deleted. */
  pushToHead(fullName: string, number: number, files: Record<string, string | null>, message?: string): FakePull;
  /**
   * With `gitRoot`: a commit of `files` pushed to `branch` (made from `main` when missing), as a
   * merge into a base would land. A null file is deleted. Answers the new tip.
   */
  pushTo(fullName: string, branch: string, files: Record<string, string | null>, message?: string): string;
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
