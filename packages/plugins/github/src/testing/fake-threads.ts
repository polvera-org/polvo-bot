// The fake GitHub's review threads (github-autofix design §2.4). A review comment, alone or inside a
// review, opens a thread; a test replies in it and resolves it as a given user. The one GraphQL
// query the plugin sends (`reviewThreads`) is answered from them, a page at a time, in the shape
// GitHub's GraphQL API uses. Ids are GraphQL node ids for threads and numbers for comments.

export interface FakeThreadUser {
  login: string;
  id: number;
}

export interface FakeThreadComment {
  id: number;
  body: string;
  user: FakeThreadUser;
}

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

/** A GraphQL answer for the `reviewThreads` query, or an error answer for anything else. */
export function threadsAnswer(
  threads: FakeThread[],
  body: unknown,
  repoExists: (fullName: string) => boolean,
): { status: number; body: unknown } {
  const b = (body ?? {}) as { query?: unknown; variables?: Record<string, unknown> };
  const query = typeof b.query === "string" ? b.query : "";
  if (!/reviewThreads/.test(query)) return { status: 200, body: { errors: [{ message: "The fake answers reviewThreads only." }] } };
  const v = b.variables ?? {};
  const fullName = `${String(v.owner)}/${String(v.name)}`;
  if (!repoExists(fullName))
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
            reviewThreads: {
              pageInfo: { hasNextPage: next < all.length, endCursor: page.length ? String(next) : null },
              nodes: page.map((t) => ({
                id: t.id,
                isResolved: t.isResolved,
                resolvedBy: t.isResolved ? actor(t.resolvedBy) : null,
                comments: {
                  nodes: t.comments.slice(0, commentsFirst).map((c) => ({ databaseId: c.id, body: c.body, author: actor(c.user) })),
                },
              })),
            },
          },
        },
      },
    },
  };
}
