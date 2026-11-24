// The queue's `github` entries (github-autofix design 2.6): what the GitHub plugin's review loop
// leaves for the owner on GitHub. Each links out (`url`), since Polvo never merges; a question can
// also be answered here (`answer`, github-loop design §5), the rest is read-only. Each closes by
// itself once the plugin's poll sees GitHub change.
// The plugin reads them from its own tables (`GitHubControl.queue`); this file only puts them in
// words. The engine does not depend on the plugin: `GithubQueueItem` here is the plugin's shape.
import type { SpaceRef } from "@polvo/kernel";
import { getAutomation } from "@polvo/db";

import { inSpace } from "../core/context.js";
import type { QueueEntry, QueueSource } from "./types.js";

/** The plugin's kinds: question, answered not started, ready, fix to merge, fix failed, rounds used. */
export const GITHUB_QUEUE_KINDS = ["question", "answered", "ready", "fix", "fix_failed", "rounds"] as const;
export type GithubQueueKind = (typeof GITHUB_QUEUE_KINDS)[number];

/** One thing GitHub leaves for the owner, as `packages/plugins/github/src/queue.ts` gives it. */
export interface GithubQueueItem {
  kind: GithubQueueKind;
  /** A uuid: the question, the review, or the fix's ledger row. */
  id: string;
  repo: string;
  prNumber: number;
  /** Untrusted, as GitHub had it. */
  prTitle: string;
  prUrl: string;
  /** Where it opens on GitHub. */
  url: string;
  automationId: string | null;
  automationRunId: string | null;
  since: Date;
  question?: { text: string; options: string[]; recommended: string | null };
  count?: number;
  reason?: string | null;
  message?: string | null;
  fixed?: number;
  decisions?: number;
  checks?: { command: string; install: boolean; passed: boolean }[] | null;
  draft?: boolean;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** The refusals of a fix of answers that pass by themselves (the plugin's `DEFERRED_REFUSALS`). */
const PASSING = new Set(["daily_cap", "budget", "paused", "stale_head"]);

function checksWords(checks: GithubQueueItem["checks"]): string {
  const ran = (checks ?? []).filter((c) => !c.install);
  if (!ran.length) return "None ran on this pull request";
  return ran.map((c) => `${c.command} ${c.passed ? "passed" : "failed"}`).join(", ");
}

const detail = (label: string, value: string | null | undefined) => (value ? [{ label, value }] : []);

/** What each kind is called, says and shows. */
function words(i: GithubQueueItem): Pick<QueueEntry, "title" | "asks" | "details" | "problem"> {
  const pr = [{ label: "Pull request", value: i.prUrl }];
  const repo = { label: "Repository", value: `${i.repo}#${i.prNumber}` };
  switch (i.kind) {
    case "question": {
      const q = i.question;
      const options = q?.options.map((o) => (o === q.recommended ? `${o} (polvo would pick this)` : o)).join("; ");
      return {
        title: `Question for you: ${i.prTitle}`,
        asks: "Answer here, or in its thread on GitHub and resolve the thread. The fix starts from your answer.",
        details: [...detail("Question", q?.text), ...detail("Options", options), repo, ...pr],
        problem: null,
      };
    }
    case "answered": {
      const passes = !!i.reason && PASSING.has(i.reason);
      return {
        title: `Answered, not started: ${i.prTitle}`,
        asks: passes
          ? "Your answers wait for a fix that could not start yet. Polvo starts it again by itself once that passes."
          : "Your answers wait for a fix that will not start: the fix rounds of this pull request are used.",
        details: [{ label: "Answers", value: String(i.count ?? 0) }, ...detail("Why", i.message), repo, ...pr],
        problem: `Answered, not started: ${i.message ?? "the fix was refused"}`,
      };
    }
    case "ready":
      return {
        title: `Ready to merge: ${i.prTitle}`,
        asks: "Reviewed, nothing left to fix and no question open. Merge it on GitHub: Polvo never merges.",
        details: [
          { label: "Fixed", value: `${plural(i.fixed ?? 0, "finding")}, ${plural(i.decisions ?? 0, "decision")}` },
          { label: "Checks", value: checksWords(i.checks) },
          repo,
          ...pr,
        ],
        problem: null,
      };
    case "fix":
      return {
        title: `Fix to merge: ${i.prTitle}`,
        asks: "Polvo opened a pull request with fixes into this one. Merge it on GitHub to take them.",
        details: [{ label: "Fix pull request", value: i.url }, { label: "Checks", value: checksWords(i.checks) }, repo, ...pr],
        problem: null,
      };
    case "fix_failed":
      return {
        title: `Fix did not pass its checks: ${i.prTitle}`,
        asks: i.draft
          ? "Polvo opened its fix as a draft that names the failing check. Look at it on GitHub, or at the run."
          : "Nothing was pushed. The run shows which check failed.",
        details: [
          ...detail("Why", i.message),
          { label: "Checks", value: checksWords(i.checks) },
          ...(i.draft ? [{ label: "Fix pull request", value: i.url }] : []),
          repo,
          ...pr,
        ],
        problem: "Its checks failed.",
      };
    case "rounds":
      return {
        title: `Fix rounds used: ${i.prTitle}`,
        asks: "Polvo stopped fixing this pull request with findings left. Its comment on GitHub lists them.",
        details: [...detail("Why", i.message), repo, ...pr],
        problem: null,
      };
  }
}

export function githubEntry(i: GithubQueueItem, automationName: string | null): QueueEntry {
  return {
    id: `github:${i.id}`,
    kind: "github",
    sourceId: i.id,
    ...words(i),
    from: { kind: "automation", threadId: null, agentId: null, label: automationName ?? i.repo },
    actions: i.kind === "question" ? ["answer", "open"] : ["open"],
    ...(i.kind === "question" && i.question ? { question: i.question } : {}),
    link: i.automationId && i.automationRunId ? `/automations/${i.automationId}/runs/${i.automationRunId}` : "/settings/github",
    url: i.url,
    blocking: false,
    since: i.since,
    expiresAt: null,
    state: "waiting",
  };
}

/**
 * GitHub's entries. `load` is `GitHubControl.queue`; a space where the plugin is off, or that it
 * cannot read, gives none (the rest of the queue still shows).
 */
export function githubSource(load: (space: SpaceRef) => Promise<GithubQueueItem[]>): QueueSource {
  return {
    name: "github",
    async entries(space) {
      // Whether it refuses or throws (a plugin that is off in this space may do either).
      const items = await Promise.resolve()
        .then(() => load(space))
        .catch(() => []);
      if (items.length === 0) return [];
      return inSpace(space, async (db) => {
        const names = new Map<string, string | null>();
        for (const id of new Set(items.map((i) => i.automationId).filter((x): x is string => !!x)))
          names.set(id, (await getAutomation(db, id))?.name ?? null);
        return items.map((i) => githubEntry(i, i.automationId ? (names.get(i.automationId) ?? null) : null));
      });
    },
  };
}
