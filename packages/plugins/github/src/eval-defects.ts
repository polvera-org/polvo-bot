// Escaped defects of a merged GitHub pull request (evals seam, #602). The logic lives here now
// (it was `apps/api/src/quality/escaped-defects.ts` before the seam moved); it emits core's
// `EvalDefectLinkInput` (fix_pr -> fix, bug_issue -> issue).
import type { EvalSubject } from "@polvo/base";
import type { EvalBlame, EvalDefectLinkInput, SpaceRef } from "@polvo/kernel";
import { githubFullName } from "@polvo/shared";

import { isGithubError, type GhPull } from "./api.js";
import { fullSha, githubSubjectRef, maxPrNumber, mergedPull, splitGithubRef } from "./eval-provenance.js";
import type { GitHubWorkService } from "./work.js";

type Api = Pick<GitHubWorkService, "pullDetail" | "commitPulls" | "linkedIssues">;
const windowMs = 60 * 24 * 60 * 60 * 1000;
const fixTitle = /^fix(?:\([^)]*\))?:/i;
const causal = /(?:^|\b)(?:regression\s+(?:from|in)|introduced\s+(?:by|in)|caused\s+by|broken\s+by|after\s+auto-fix\s+in|follow-up\s+fix\s+(?:to|for)|introduced-by\s*:)\s+(?:([\w.-]+\/[\w.-]+))?#([1-9]\d{0,9})(?![\w-])/gi;

const unrelated = /\b(?:not|never|no|unrelated|independent|separate|unconnected|unassociated|irrelevant|neither|nor|false|nothing|different|denied|disputed|misattributed)\b|n['’]t\b|\bruled\s+out\b/i;

function explicitCauses(text: string) {
  return text.slice(0, 32_768).split(/(?:[.!?](?=\s|$)|[\r\n])/)
    .filter((sentence) => !unrelated.test(sentence))
    .flatMap((sentence) => [...sentence.matchAll(causal)]).slice(0, 10);
}

function earlier(source: EvalSubject, fix: EvalSubject): boolean {
  return source.at < fix.at && source.ref !== fix.ref;
}

function link(source: EvalSubject, fix: EvalSubject, kind: "revert" | "fix", tier: 1 | 2, why: { evidence: string; issue?: { repo: string; number: number } }): EvalDefectLinkInput {
  const { evidence, issue } = why;
  const fixRef = splitGithubRef(fix.ref);
  return {
    source: "github",
    subjectRef: source.ref,
    defectKind: issue ? "issue" : kind,
    defectRef: issue ? `${issue.repo}#${issue.number}` : `${fixRef.repo}#${fixRef.number}`,
    defectUrl: issue ? `https://github.com/${issue.repo}/issues/${issue.number}` : `https://github.com/${fixRef.repo}/pull/${fixRef.number}`,
    tier,
    confidence: tier === 1 ? "high" : "medium",
    evidence,
  };
}

async function sourceOf(api: Api, space: SpaceRef, fix: EvalSubject, sha: string) {
  const { repo } = splitGithubRef(fix.ref);
  const { items, truncated } = await api.commitPulls(space, repo, sha);
  if (truncated || items.length > 10) throw new Error("Incomplete commit provenance");
  const sources = new Map<string, EvalSubject>();
  for (const item of items) {
    if (item.state !== "closed" || !item.merged_at) continue;
    if (!Number.isInteger(item.number) || item.number < 1 || item.number > maxPrNumber) throw new Error("Invalid commit provenance");
    const detail = await api.pullDetail(space, repo, item.number);
    const source = mergedPull(repo, item.number, detail);
    if (source && earlier(source, fix)) sources.set(source.ref, source);
    else if (!source && (detail.merged || detail.merged_at)) throw new Error("Invalid merged pull provenance");
  }
  return sources.size === 1 ? sources.values().next().value ?? null : null;
}

async function byBlame(api: Api, space: SpaceRef, fix: EvalSubject, shas: (string | null)[]) {
  const distinct = new Set(shas.filter((sha) => sha !== null));
  if (!shas.length || shas.length > 2000 || distinct.size > 20) return [];
  const sources = new Map<string, EvalSubject>();
  for (const sha of distinct) {
    if (!fullSha.test(sha)) return [];
    const source = await sourceOf(api, space, fix, sha);
    if (source && fix.at.getTime() - source.at.getTime() < windowMs) sources.set(sha, source);
  }
  const counts = new Map<string, { source: EvalSubject; lines: number }>();
  for (const sha of shas) {
    const source = sha ? sources.get(sha) : undefined;
    if (!source) continue;
    const count = counts.get(source.ref) ?? { source, lines: 0 };
    count.lines++;
    counts.set(source.ref, count);
  }
  const number = (s: EvalSubject) => splitGithubRef(s.ref).number;
  const [first, second] = [...counts.values()].sort((a, b) => b.lines - a.lines || number(a.source) - number(b.source));
  if (!first || counts.size > 3) return [];
  const both = second && (first.lines - second.lines) / shas.length <= 0.1 ? second : null;
  const matched = first.lines + (second?.lines ?? 0);
  if (matched < Math.min(2, shas.length) || matched / shas.length < 0.7) return [];
  return (both ? [first, both] : [first]).map(({ source, lines }) =>
    link(source, fix, "fix", 2, { evidence: `${lines} of ${shas.length} changed lines traced to this PR.` }));
}

/** The earlier merged pull requests that `fix` (a confirmed merge, with its `pull`) attributes a defect to. */
export async function escapedDefects(api: Api, space: SpaceRef, fix: EvalSubject, pull: GhPull, blame?: EvalBlame): Promise<EvalDefectLinkInput[]> {
  const fixRef = splitGithubRef(fix.ref);
  try {
    const body = (pull.body ?? "").slice(0, 32_768);
    const revert = body.split(/\r?\n/).filter((line) => !unrelated.test(line))
      .map((line) => /^This reverts commit ([a-f0-9]{7,40})(?![\w-])/i.exec(line)?.[1]).find(Boolean);
    if (revert) {
      const source = await sourceOf(api, space, fix, revert.toLowerCase());
      return source ? [link(source, fix, "revert", 1, { evidence: "The fix explicitly reverts a commit from this PR." })] : [];
    }
    const targets = new Map<string, EvalDefectLinkInput>();
    const candidates = new Map<string, EvalSubject | null>();
    async function causalLinks(text: string, defaultRepo: string, issue?: { repo: string; number: number; opened: Date }) {
      for (const match of explicitCauses(text)) {
        const repo = (match[1] ?? defaultRepo).toLowerCase();
        const number = Number(match[2]);
        if (!githubFullName.safeParse(repo).success || number > maxPrNumber) continue;
        const key = githubSubjectRef(repo, number);
        if (!candidates.has(key)) {
          if (candidates.size === 20) return;
          const detail = await api.pullDetail(space, repo, number).catch((err: unknown) => {
            if (isGithubError(err) && err.status === 404) return null;
            throw err;
          });
          candidates.set(key, detail ? mergedPull(repo, number, detail) : null);
        }
        const source = candidates.get(key);
        if (!source || !earlier(source, fix) || (issue && source.at >= issue.opened)) continue;
        const defect = link(source, fix, "fix", 1, { evidence: "The fix explicitly attributes the regression to this PR.", ...(issue ? { issue } : {}) });
        targets.set(`${key}:${defect.defectKind}:${defect.defectRef}`, defect);
      }
    }

    if (fixTitle.test(pull.title)) await causalLinks(body, fixRef.repo);
    // An explicit fix PR link remains valid if the separate GitHub GraphQL read is unavailable.
    const issues = await api.linkedIssues(space, fixRef.repo, fixRef.number).catch(() => {
      // ignore: Missing issue provenance does not support an issue attribution.
      return null;
    });
    for (const item of issues ?? []) {
      const repo = item.repository.nameWithOwner.toLowerCase();
      const opened = new Date(item.createdAt);
      if (!githubFullName.safeParse(repo).success || !Number.isFinite(opened.getTime()) || opened > fix.at)
        continue;
      await causalLinks(item.body, repo, { repo, number: item.number, opened });
    }
    if (targets.size) return [...targets.values()];
    if (/^(?:chore|docs|refactor|release)\b/i.test(pull.title) || (!fixTitle.test(pull.title) && !issues?.length)) return [];
    if (!fix.baseVersion) return [];
    const shas = await blame?.(pull.changed_files);
    return shas ? await byBlame(api, space, fix, shas) : [];
  } catch (err) {
    if (isGithubError(err)) throw err;
    // ignore: A failed or incomplete provenance read cannot support an attribution.
    return [];
  }
}
