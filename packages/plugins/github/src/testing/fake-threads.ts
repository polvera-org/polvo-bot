// The fake GitHub's review threads (github-autofix design §2.4). A review comment, alone or inside a
// review, opens a thread; a test replies in it and resolves it as a given user. The one GraphQL
// query the plugin sends (`reviewThreads`) is answered from them, a page at a time, in the shape
// GitHub's GraphQL API uses. Ids are GraphQL node ids for threads and numbers for comments.

export interface FakeThreadUser {
  login: string;
  id: number;
  /**
   * The `authorAssociation` this user's comments carry (`OWNER`, `MEMBER`, `COLLABORATOR`,
   * `CONTRIBUTOR`, `NONE`…). Absent: `COLLABORATOR`, as for an account the repository added.
   */
  association?: string;
}

export interface FakeThreadComment {
  id: number;
  body: string;
  user: FakeThreadUser;
  association: string;
}

/** A comment as `user` writes it: the user's id and login, the association apart. */
const written = (id: number, body: string, user: FakeThreadUser): FakeThreadComment => ({
  id,
  body,
  user: { login: user.login, id: user.id },
  association: user.association ?? "COLLABORATOR",
});

export interface FakeThread {
  /** GraphQL node id, e.g. `PRRT_fake_1`. */
  id: string;
  repo: string;
  pr: number;
  path: string;
  /** Null: a comment on the file as a whole. */
  line: number | null;
  isResolved: boolean;
  resolvedBy: FakeThreadUser | null;
  /** In order: the first one opened the thread. */
  comments: FakeThreadComment[];
}

/** What `threadsAnswer` reads of a fake repository: its pull requests' authors. */
type FakeThreadsRepo = { pulls: { number: number; user: { login: string; id: number } }[] };

/**
 * A GraphQL answer for the `reviewThreads` query, with the pull request's `author` (null for a
 * PR the fake does not have), or an error answer for anything else. `repoOf`: the fake's repo.
 */
export function threadsAnswer(
  threads: FakeThread[],
  body: unknown,
  repoOf: (fullName: string) => FakeThreadsRepo | undefined,
): { status: number; body: unknown } {
  const b = (body ?? {}) as { query?: unknown; variables?: Record<string, unknown> };
  const query = typeof b.query === "string" ? b.query : "";
  if (!/reviewThreads/.test(query)) return { status: 200, body: { errors: [{ message: "The fake answers reviewThreads only." }] } };
  const v = b.variables ?? {};
  const fullName = `${String(v.owner)}/${String(v.name)}`;
  const repo = repoOf(fullName);
  if (!repo)
    return { status: 200, body: { data: { repository: null }, errors: [{ message: `Could not resolve to a Repository with the name '${fullName}'.` }] } };
  const first = Number(/reviewThreads\(first:\s*(\d+)/.exec(query)?.[1] ?? "50");
  const commentsFirst = Number(/comments\(first:\s*(\d+)/.exec(query)?.[1] ?? "100");
  const all = threads.filter((t) => t.repo === fullName && t.pr === Number(v.number));
  const from = typeof v.cursor === "string" ? Number(v.cursor) : 0;
  const page = all.slice(from, from + first);
  const next = from + page.length;
  const actor = (u: FakeThreadUser | null) => (u ? { login: u.login, databaseId: u.id } : null);
  return {
    status: 200,
    body: {
      data: {
        repository: {
          pullRequest: {
            author: actor(repo.pulls.find((p) => p.number === Number(v.number))?.user ?? null),
            reviewThreads: {
              pageInfo: { hasNextPage: next < all.length, endCursor: page.length ? String(next) : null },
              nodes: page.map((t) => ({
                id: t.id,
                isResolved: t.isResolved,
                resolvedBy: t.isResolved ? actor(t.resolvedBy) : null,
                comments: {
                  nodes: t.comments
                    .slice(0, commentsFirst)
                    .map((c) => ({ databaseId: c.id, body: c.body, authorAssociation: c.association, author: actor(c.user) })),
                },
              })),
            },
          },
        },
      },
    },
  };
}

/**
 * The two thread mutations the plugin sends (`addPullRequestReviewThreadReply`, as `user`, and
 * `resolveReviewThread`), in GitHub's GraphQL shape. Null: not one of them.
 */
export function threadMutation(
  threads: FakeThread[],
  body: unknown,
  user: FakeThreadUser,
  nextId: () => number,
): { status: number; body: unknown } | null {
  const b = (body ?? {}) as { query?: unknown; variables?: Record<string, unknown> };
  const query = typeof b.query === "string" ? b.query : "";
  const v = b.variables ?? {};
  const t = threads.find((x) => x.id === v.thread);
  const missing = { status: 200, body: { data: null, errors: [{ message: `Could not resolve to a node with the global id of '${String(v.thread)}'` }] } };
  if (/addPullRequestReviewThreadReply/.test(query)) {
    if (!t || typeof v.body !== "string") return missing;
    const c = written(nextId(), v.body, user);
    t.comments.push(c);
    return { status: 200, body: { data: { addPullRequestReviewThreadReply: { comment: { databaseId: c.id, url: `https://github.com/${t.repo}/pull/${t.pr}#discussion_r${c.id}` } } } } };
  }
  if (/resolveReviewThread/.test(query)) {
    if (!t) return missing;
    t.isResolved = true;
    t.resolvedBy = { login: user.login, id: user.id };
    return { status: 200, body: { data: { resolveReviewThread: { thread: { id: t.id, isResolved: true } } } } };
  }
  return null;
}

/** The threads of one fake GitHub: open, reply, resolve, and the two REST routes that open them. */
export function fakeThreads(threads: FakeThread[], nextId: () => number) {
  let nextThread = 1;
  const open = (repo: string, pr: number, user: FakeThreadUser, body: string, at: { path?: string; line?: number | null } = {}): FakeThread => {
    const t: FakeThread = {
      id: `PRRT_fake_${nextThread++}`,
      repo,
      pr,
      path: at.path ?? "",
      line: at.line ?? null,
      isResolved: false,
      resolvedBy: null,
      comments: [written(nextId(), body, user)],
    };
    threads.push(t);
    return t;
  };
  const find = (id: string) => {
    const t = threads.find((x) => x.id === id);
    if (!t) throw new Error(`fake GitHub: no thread ${id}`);
    return t;
  };
  return {
    open,
    list: (repo: string, pr: number) => threads.filter((t) => t.repo === repo && t.pr === pr),
    reply: (threadId: string, user: FakeThreadUser, body: string): FakeThreadComment => {
      const c = written(nextId(), body, user);
      find(threadId).comments.push(c);
      return c;
    },
    resolve: (threadId: string, user: FakeThreadUser): FakeThread => {
      const t = find(threadId);
      t.isResolved = true;
      t.resolvedBy = { login: user.login, id: user.id };
      return t;
    },
    /** `POST /pulls/:n/comments`: one comment, its own thread, on a line or (`subject_type`) a file. */
    comment(o: { repo: string; pr: number; files: { filename: string }[] | undefined; user: FakeThreadUser; body: unknown; url: string }): { status: number; body: unknown } {
      const b = (o.body ?? {}) as { body?: unknown; commit_id?: unknown; path?: unknown; line?: unknown; subject_type?: unknown };
      if (typeof b.body !== "string" || typeof b.commit_id !== "string" || typeof b.path !== "string")
        return { status: 422, body: { message: "Validation Failed" } };
      if (b.line === undefined && b.subject_type !== "file") return { status: 422, body: { message: "Validation Failed: line or subject_type" } };
      const path = b.path;
      if (o.files && !o.files.some((f) => f.filename === path)) return { status: 422, body: { message: "Validation Failed: path is not part of the diff" } };
      const c = open(o.repo, o.pr, o.user, b.body, { path, line: typeof b.line === "number" ? b.line : null }).comments[0]!;
      return { status: 201, body: { id: c.id, node_id: `PRRC_fake_${c.id}`, html_url: `${o.url}/${o.repo}/pull/${o.pr}#discussion_r${c.id}`, body: c.body, user: c.user } };
    },
    /** A review's inline comments each open a thread, as on GitHub. */
    fromReview(repo: string, pr: number, user: FakeThreadUser, body: unknown): void {
      const r = (body ?? {}) as { comments?: { path?: unknown; line?: unknown; body?: unknown }[] };
      for (const k of r.comments ?? [])
        if (typeof k.body === "string" && typeof k.path === "string")
          open(repo, pr, user, k.body, { path: k.path, line: typeof k.line === "number" ? k.line : null });
    },
  };
}
