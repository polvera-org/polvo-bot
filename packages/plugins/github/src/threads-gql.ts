// The GraphQL side of the GitHub client: review threads (github-autofix design §2.4), read a page
// at a time with the pull request's author, and the reply and resolve mutations (github-loop
// design §5). The shapes GitHub answers with and the flattened `GhThread`; `api.ts` sends them.
// Everything GitHub sends is untrusted text.
import { z } from "zod";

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
export const threadsPage = z.object({
  data: z
    .object({
      repository: z
        .object({
          pullRequest: z
            .object({
              author: actor.optional(),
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
export const threadReply = z.object({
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
export const threadResolve = z.object({
  data: z
    .object({ resolveReviewThread: z.object({ thread: z.object({ id: z.string(), isResolved: z.boolean() }).nullable() }).nullable() })
    .nullable()
    .optional(),
  errors: z.array(z.object({ message: z.string() })).optional(),
});

/** A GitHub account as a thread names it: numeric id (null for an actor with none) and login. */
export type GhActor = { id: number | null; login: string };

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
export const THREAD_PAGES = 5;

export const THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      author { login ... on User { databaseId } ... on Bot { databaseId } }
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

export type ThreadsPage = z.infer<typeof threadsPage>;
export type ThreadList = NonNullable<NonNullable<NonNullable<ThreadsPage["data"]>["repository"]>["pullRequest"]>["reviewThreads"];

export const actorOf = (a: z.infer<typeof actor> | undefined) => (a ? { id: a.databaseId ?? null, login: a.login } : null);

export const REPLY_MUTATION = `mutation($thread: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) {
    comment { databaseId url }
  }
}`;

export const RESOLVE_MUTATION = `mutation($thread: ID!) {
  resolveReviewThread(input: { threadId: $thread }) { thread { id isResolved } }
}`;
