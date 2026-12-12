import type { ScorecardObservation } from "@polvo/db";
import { GITHUB_FIX_BRANCH_RE, githubFullName } from "@polvo/shared";
import { parseGithubRemote } from "@polvo/workspaces";

import type { Candidate } from "./evidence.js";

const PR_URL = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([1-9][0-9]{0,9})$/;

export interface Claim {
  candidate: Candidate;
  agentId: string;
  sessionIds: string[];
  spawnedAt: Date | null;
}

function prOf(row: ScorecardObservation) {
  const match = PR_URL.exec(row.prUrl);
  if (!match || Number(match[2]) !== row.prNumber || row.prNumber > 2_147_483_647) return null;
  const repo = githubFullName.safeParse(match[1]);
  return repo.success ? { repo: repo.data.toLowerCase(), number: row.prNumber } : null;
}

function candidateOf(
  pr: Pick<Candidate, "repo" | "number">,
  row: ScorecardObservation,
): Candidate | null {
  const remote = row.remoteUrl && parseGithubRemote(row.remoteUrl);
  const repo = remote && githubFullName.safeParse(`${remote.owner}/${remote.repo}`);
  if (!repo || !repo.success || !row.remoteBranch) return null;
  return { ...pr, headRepo: repo.data.toLowerCase(), headRef: row.remoteBranch };
}

function resolve(
  pr: Pick<Candidate, "repo" | "number">,
  rows: ScorecardObservation[],
): Claim | null {
  const first = rows[0];
  if (!first?.agentId) return null;
  const candidate = candidateOf(pr, first);
  if (!candidate) return null;
  const origin = first.threadId ?? first.sessionId;
  const spawned = first.childCreatedAt?.getTime();
  const sameOrigin = rows.every((row) => {
    const head = candidateOf(pr, row);
    return (
      row.agentId === first.agentId &&
      (row.threadId ?? row.sessionId) === origin &&
      row.childId === first.childId &&
      row.childCreatedAt?.getTime() === spawned &&
      head?.headRepo === candidate.headRepo &&
      head.headRef === candidate.headRef
    );
  });
  return sameOrigin
    ? {
        candidate,
        agentId: first.agentId,
        sessionIds: [...new Set(rows.map((row) => row.sessionId))],
        spawnedAt: first.childCreatedAt,
      }
    : null;
}

/** Competing or uncertain observations are decided before applying any agent filter. */
export function claimsOf(rows: ScorecardObservation[]): { claims: Claim[]; partial: boolean } {
  const groups = new Map<
    string,
    { pr: Pick<Candidate, "repo" | "number">; rows: ScorecardObservation[] }
  >();
  const uncertain = new Set<number>();
  for (const row of rows) {
    // A fix child or a loop branch supplies no ownership claim for the original PR.
    if (row.childPrNumber !== null || GITHUB_FIX_BRANCH_RE.test(row.remoteBranch ?? "")) continue;
    const pr = prOf(row);
    if (!pr) {
      uncertain.add(row.prNumber);
      continue;
    }
    const key = `${pr.repo}#${pr.number}`;
    const group = groups.get(key) ?? { pr, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  const claims: Claim[] = [];
  let partial = uncertain.size > 0;
  for (const { pr, rows: observations } of groups.values()) {
    const claim = uncertain.has(pr.number) ? null : resolve(pr, observations);
    if (claim) claims.push(claim);
    else partial = true;
  }
  return { claims, partial };
}
