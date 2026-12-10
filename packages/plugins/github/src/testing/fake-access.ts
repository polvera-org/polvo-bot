// What each fake GitHub route needs of a fine-grained token: the permission and its level. The
// first match wins, so a write rule comes before the read rule of the same path.
import type { FakeRepo } from "./fake-github-types.js";

export const NEEDS: { re: RegExp; method?: string; perm: "contents" | "pull_requests" | "issues" | "metadata" | "actions"; access: "read" | "write" }[] = [
  { re: /\/actions\/runs\/\d+\/rerun-failed-jobs$/, method: "POST", perm: "actions", access: "write" },
  { re: /\/actions\//, perm: "actions", access: "read" },
  { re: /\/pulls\/\d+\/reviews$/, method: "POST", perm: "pull_requests", access: "write" },
  { re: /\/pulls\/\d+\/comments$/, method: "POST", perm: "pull_requests", access: "write" },
  { re: /^\/graphql$/, perm: "pull_requests", access: "read" },
  { re: /\/pulls$/, method: "POST", perm: "pull_requests", access: "write" },
  { re: /\/pulls\/\d+$/, method: "PATCH", perm: "pull_requests", access: "write" },
  { re: /\/pulls\/\d+\/update-branch$/, method: "PUT", perm: "contents", access: "write" },
  { re: /\/git\/refs(\/|$)/, perm: "contents", access: "write" },
  { re: /\/issues\/\d+\/(comments|labels)/, method: "POST", perm: "issues", access: "write" },
  { re: /\/issues\/comments\/\d+$/, method: "PATCH", perm: "issues", access: "write" },
  { re: /\/issues\/\d+\/labels\//, method: "DELETE", perm: "issues", access: "write" },
  { re: /\/pulls/, perm: "pull_requests", access: "read" },
  { re: /\/commits\//, perm: "contents", access: "read" },
  { re: /\/contents\//, perm: "contents", access: "read" },
  { re: /\/issues\/\d+\/comments$/, perm: "issues", access: "read" },
];
export const RANK = { none: 0, read: 1, write: 2 } as const;

/** Whether `before` is `after` or one of its ancestors, by the parents the repo's commits list. */
function reaches(repo: FakeRepo, after: string, before: string): boolean {
  const seen = new Set<string>();
  const queue = [after];
  while (queue.length) {
    const sha = queue.shift()!;
    if (sha === before) return true;
    if (seen.has(sha)) continue;
    seen.add(sha);
    queue.push(...(repo.commits.find((c) => c.sha === sha)?.parents ?? []));
  }
  return false;
}

/**
 * `POST /git/refs` (a new branch at a commit: 422 when it exists) and `PATCH /git/refs/heads/:b`
 * (moves it: 422 when missing, or with `force` false when the move is no fast-forward, by the
 * parents in `repo.commits`). Branches live in `repo.branches`; an open PR from a moved branch gets
 * the new head, as on GitHub. Null: not a ref route.
 */
export function refAnswer(repo: FakeRepo, method: string, rest: string, body: unknown, tip: (branch: string) => { sha: string } | null): { status: number; body: unknown } | null {
  const b = (body ?? {}) as { ref?: unknown; sha?: unknown; force?: unknown };
  const sha = typeof b.sha === "string" ? b.sha : "";
  if (rest === "/git/refs" && method === "POST") {
    const name = typeof b.ref === "string" && b.ref.startsWith("refs/heads/") ? b.ref.slice("refs/heads/".length) : "";
    if (!name || !sha) return { status: 422, body: { message: "Invalid request." } };
    if (tip(name)) return { status: 422, body: { message: "Reference already exists" } };
    return { status: 201, body: setBranch(repo, name, sha) };
  }
  const pm = /^\/git\/refs\/heads\/(.+)$/.exec(rest);
  if (!pm || method !== "PATCH") return null;
  const name = decodeURIComponent(pm[1]!);
  const before = tip(name);
  if (!before) return { status: 422, body: { message: "Reference does not exist" } };
  if (b.force !== true && !reaches(repo, sha, before.sha)) return { status: 422, body: { message: "Update is not a fast forward" } };
  for (const p of repo.pulls) if (p.head.ref === name && (p.state ?? "open") === "open") p.head = { ...p.head, sha };
  return { status: 200, body: setBranch(repo, name, sha) };
}

/** Points `name` at `sha` in `repo.branches`; GitHub's answer for the ref. */
function setBranch(repo: FakeRepo, name: string, sha: string) {
  repo.branches = { ...repo.branches, [name]: { sha, message: repo.commits.find((c) => c.sha === sha)?.message ?? "" } };
  return { ref: `refs/heads/${name}`, object: { sha, type: "commit" } };
}

/**
 * `PUT /pulls/:n/update-branch`: 202 when `expected_head_sha` (if given) is the head, else 422.
 * Like GitHub, the answer comes before the merge; the fake makes none.
 */
export function updateBranchAnswer(p: { head: { sha: string } } | undefined, body: unknown): { status: number; body: unknown } {
  if (!p) return { status: 404, body: { message: "Not Found" } };
  const want = (body as { expected_head_sha?: unknown } | null)?.expected_head_sha;
  if (want !== undefined && want !== p.head.sha) return { status: 422, body: { message: "expected head sha didn't match current head ref." } };
  return { status: 202, body: { message: "Updating pull request branch." } };
}

/**
 * `PATCH /issues/comments/:id`: rewrites the body of a comment the token's account wrote (403 for
 * someone else's, 404 when there is none), wherever it is. Null: not this route.
 */
export function editCommentAnswer(repo: FakeRepo, method: string, rest: string, body: unknown, userId: number): { status: number; body: unknown } | null {
  const m = /^\/issues\/comments\/(\d+)$/.exec(rest);
  if (!m || method !== "PATCH") return null;
  const c = Object.values(repo.comments).flat().find((x) => x.id === Number(m[1]));
  if (!c) return { status: 404, body: { message: "Not Found" } };
  if (c.user.id !== userId) return { status: 403, body: { message: "Must have admin rights to Repository." } };
  const text = (body as { body?: unknown } | null)?.body;
  if (typeof text !== "string") return { status: 422, body: { message: "Invalid request." } };
  c.body = text;
  return { status: 200, body: c };
}
