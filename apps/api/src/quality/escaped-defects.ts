import type { PrEscapedDefectInput } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { githubFullName } from "@polvo/shared";

import { isGithubError } from "../plugins/registry.js";
import type { GitHubWorkService } from "../plugins/registry.js";
import { fullSha, maxPrNumber, mergedPull, type Merge } from "./provenance.js";

type Pull = Awaited<ReturnType<GitHubWorkService["pullDetail"]>>;
type Blame = (space: SpaceRef, merge: Merge, changedFiles: number | undefined) => Promise<(string | null)[] | null>;
const windowMs = 60 * 24 * 60 * 60 * 1000;
const fixTitle = /^fix(?:\([^)]*\))?:/i;
const causal = /(?:^|\b)(?:regression\s+(?:from|in)|introduced\s+(?:by|in)|caused\s+by|broken\s+by|after\s+auto-fix\s+in|follow-up\s+fix\s+(?:to|for)|introduced-by\s*:)\s+(?:([\w.-]+\/[\w.-]+))?#([1-9]\d{0,9})(?![\w-])/gi;

const unrelated = /\b(?:not|never|no|unrelated|independent|separate|unconnected|unassociated|irrelevant|neither|nor|false|nothing|different|denied|disputed|misattributed)\b|n['’]t\b|\bruled\s+out\b/i;

function explicitCauses(text: string) {
  return text.slice(0, 32_768).split(/(?:[.!?](?=\s|$)|[\r\n])/)
    .filter((sentence) => !unrelated.test(sentence))
    .flatMap((sentence) => [...sentence.matchAll(causal)]).slice(0, 10);
}

function earlier(source: Merge, fix: Merge): boolean {
  return source.mergedAt < fix.mergedAt &&
    (source.fullName !== fix.fullName || source.prNumber !== fix.prNumber);
}

function link(source: Merge, fix: Merge, kind: "revert" | "fix_pr", tier: 1 | 2, evidence: string, issue?: { repo: string; number: number }): PrEscapedDefectInput {
  return {
    introducedRepo: source.fullName,
    introducedPrNumber: source.prNumber,
    defectKind: issue ? "bug_issue" : kind,
    defectRef: issue ? `${issue.repo}#${issue.number}` : `${fix.fullName}#${fix.prNumber}`,
    defectUrl: issue ? `https://github.com/${issue.repo}/issues/${issue.number}` : `https://github.com/${fix.fullName}/pull/${fix.prNumber}`,
    tier,
    confidence: tier === 1 ? "high" : "medium",
    evidence,
  };
}

async function sourceOf(api: GitHubWorkService, space: SpaceRef, fix: Merge, sha: string) {
  const { items, truncated } = await api.commitPulls(space, fix.fullName, sha);
  if (truncated || items.length > 10) throw new Error("Incomplete commit provenance");
  const sources = new Map<number, Merge>();
  for (const item of items) {
    if (item.state !== "closed" || !item.merged_at) continue;
    if (!Number.isInteger(item.number) || item.number < 1 || item.number > maxPrNumber) throw new Error("Invalid commit provenance");
    const detail = await api.pullDetail(space, fix.fullName, item.number);
    const source = mergedPull(fix.fullName, item.number, detail);
    if (source && earlier(source, fix)) sources.set(source.prNumber, source);
    else if (!source && (detail.merged || detail.merged_at)) throw new Error("Invalid merged pull provenance");
  }
  return sources.size === 1 ? sources.values().next().value ?? null : null;
}

async function byBlame(api: GitHubWorkService, space: SpaceRef, fix: Merge, shas: (string | null)[]) {
  const distinct = new Set(shas.filter((sha) => sha !== null));
  if (!shas.length || shas.length > 2000 || distinct.size > 20) return [];
  const sources = new Map<string, Merge>();
  for (const sha of distinct) {
    if (!fullSha.test(sha)) return [];
    const source = await sourceOf(api, space, fix, sha);
    if (source && fix.mergedAt.getTime() - source.mergedAt.getTime() < windowMs) sources.set(sha, source);
  }
  const counts = new Map<number, { source: Merge; lines: number }>();
  for (const sha of shas) {
    const source = sha ? sources.get(sha) : undefined;
    if (!source) continue;
    const count = counts.get(source.prNumber) ?? { source, lines: 0 };
    count.lines++;
    counts.set(source.prNumber, count);
  }
  const [first, second] = [...counts.values()].sort((a, b) => b.lines - a.lines || a.source.prNumber - b.source.prNumber);
  if (!first || counts.size > 3) return [];
  const both = second && (first.lines - second.lines) / shas.length <= 0.1 ? second : null;
  const matched = first.lines + (second?.lines ?? 0);
  if (matched < Math.min(2, shas.length) || matched / shas.length < 0.7) return [];
  return (both ? [first, both] : [first]).map(({ source, lines }) =>
    link(source, fix, "fix_pr", 2, `${lines} of ${shas.length} changed lines traced to this PR.`));
}

export async function escapedDefects(api: GitHubWorkService, space: SpaceRef, fix: Merge, pull: Pull, blame?: Blame) {
  try {
    const body = (pull.body ?? "").slice(0, 32_768);
    const revert = body.split(/\r?\n/).filter((line) => !unrelated.test(line))
      .map((line) => /^This reverts commit ([a-f0-9]{7,40})(?![\w-])/i.exec(line)?.[1]).find(Boolean);
    if (revert) {
      const source = await sourceOf(api, space, fix, revert.toLowerCase());
      return source ? [link(source, fix, "revert", 1, "The fix explicitly reverts a commit from this PR.")] : [];
    }
    const targets = new Map<string, PrEscapedDefectInput>();
    const candidates = new Map<string, Merge | null>();
    async function causalLinks(text: string, defaultRepo: string, issue?: { repo: string; number: number; opened: Date }) {
      for (const match of explicitCauses(text)) {
        const repo = (match[1] ?? defaultRepo).toLowerCase();
        const number = Number(match[2]);
        if (!githubFullName.safeParse(repo).success || number > maxPrNumber) continue;
        const key = `${repo}#${number}`;
        if (!candidates.has(key)) {
          if (candidates.size === 20) return;
          const detail = await api.pullDetail(space, repo, number).catch((err: unknown) => {
            if (isGithubError(err) && err.status === 404) return null;
            throw err;
          });
          candidates.set(key, detail ? mergedPull(repo, number, detail) : null);
        }
        const source = candidates.get(key);
        if (!source || !earlier(source, fix) || (issue && source.mergedAt >= issue.opened)) continue;
        const defect = link(source, fix, "fix_pr", 1, "The fix explicitly attributes the regression to this PR.", issue);
        targets.set(`${repo}#${number}:${defect.defectKind}:${defect.defectRef}`, defect);
      }
    }

    if (fixTitle.test(pull.title)) await causalLinks(body, fix.fullName);
    // An explicit fix PR link remains valid if the separate GitHub GraphQL read is unavailable.
    const issues = await api.linkedIssues(space, fix.fullName, fix.prNumber).catch(() => {
      // ignore: Missing issue provenance does not support an issue attribution.
      return null;
    });
    for (const item of issues ?? []) {
      const repo = item.repository.nameWithOwner.toLowerCase();
      const opened = new Date(item.createdAt);
      if (!githubFullName.safeParse(repo).success || !Number.isFinite(opened.getTime()) || opened > fix.mergedAt)
        continue;
      await causalLinks(item.body, repo, { repo, number: item.number, opened });
    }
    if (targets.size) return [...targets.values()];
    if (/^(?:chore|docs|refactor|release)\b/i.test(pull.title) || (!fixTitle.test(pull.title) && !issues?.length)) return [];
    if (!fix.baseSha) return [];
    const shas = await blame?.(space, fix, pull.changed_files);
    return shas ? await byBlame(api, space, fix, shas) : [];
  } catch (err) {
    if (isGithubError(err)) throw err;
    // ignore: A failed or incomplete provenance read cannot support an attribution.
    return [];
  }
}
