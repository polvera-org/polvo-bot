// The only producer of PR judge input (evals seam, #602): the plugin's `content()` and the
// calibration script both use it, so calibration measures exactly the production prompt.
import type { EvalDiffStat, EvalSection } from "@polvo/base";

export interface PrSectionsInput {
  repo: string;
  number: number;
  changedFiles: number;
  additions: number;
  deletions: number;
  title: string;
  body: string;
  /** Unified git diff with `diff --git` headers. */
  diff: string;
  diffStats?: EvalDiffStat[];
  issues?: { title: string; body: string; insider: boolean }[];
  /** Author login/id/name/email, head branch, committer names/emails. */
  identities?: (string | number | null | undefined)[];
}

export function prEvalSections(input: PrSectionsInput): { sections: EvalSection[]; redact: string[] } {
  const summary = {
    repo: input.repo,
    pr_number: input.number,
    changed_files: input.changedFiles,
    additions: input.additions,
    deletions: input.deletions,
  };
  const issues = (input.issues ?? [])
    .filter((issue) => issue.insider)
    .slice(0, 2)
    .map((issue) => ({ title: issue.title.slice(0, 300), body: issue.body.slice(0, 8000) }));
  const description = { title: input.title.slice(0, 300), body: input.body.slice(0, 4000) };
  const diff: EvalSection = { label: "merged_diff", text: input.diff, trusted: false };
  if (input.diffStats) diff.diffStats = input.diffStats;
  const redact = (input.identities ?? [])
    .map((identity) => String(identity ?? "").trim())
    .filter((identity) => identity !== "");
  return {
    sections: [
      { label: "pr_summary", text: JSON.stringify(summary), trusted: true },
      { label: "linked_issues", text: JSON.stringify(issues), trusted: false },
      { label: "pr_description", text: JSON.stringify(description), trusted: false },
      diff,
    ],
    redact,
  };
}
