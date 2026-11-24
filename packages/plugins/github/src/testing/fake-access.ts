// What each fake GitHub route needs of a fine-grained token: the permission and its level. The
// first match wins, so a write rule comes before the read rule of the same path.
export const NEEDS: { re: RegExp; method?: string; perm: "contents" | "pull_requests" | "issues" | "metadata" | "actions"; access: "read" | "write" }[] = [
  { re: /\/actions\/runs\/\d+\/rerun-failed-jobs$/, method: "POST", perm: "actions", access: "write" },
  { re: /\/actions\//, perm: "actions", access: "read" },
  { re: /\/pulls\/\d+\/reviews$/, method: "POST", perm: "pull_requests", access: "write" },
  { re: /\/pulls\/\d+\/comments$/, method: "POST", perm: "pull_requests", access: "write" },
  { re: /^\/graphql$/, perm: "pull_requests", access: "read" },
  { re: /\/pulls$/, method: "POST", perm: "pull_requests", access: "write" },
  { re: /\/pulls\/\d+$/, method: "PATCH", perm: "pull_requests", access: "write" },
  { re: /\/pulls\/\d+\/update-branch$/, method: "PUT", perm: "contents", access: "write" },
  { re: /\/issues\/\d+\/(comments|labels)/, method: "POST", perm: "issues", access: "write" },
  { re: /\/issues\/\d+\/labels\//, method: "DELETE", perm: "issues", access: "write" },
  { re: /\/pulls/, perm: "pull_requests", access: "read" },
  { re: /\/commits\//, perm: "contents", access: "read" },
  { re: /\/contents\//, perm: "contents", access: "read" },
  { re: /\/issues\/\d+\/comments$/, perm: "issues", access: "read" },
];
export const RANK = { none: 0, read: 1, write: 2 } as const;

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
