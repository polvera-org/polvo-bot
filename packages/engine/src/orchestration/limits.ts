// The limits of a merge without the owner (design 2.7, 12.1). Pure: a merge whose reasons are
// empty may happen without the owner; anything else goes to the review queue. The order of the
// result is fixed and equals `REVIEW_REASONS` in `packages/shared/src/review.ts`.
import { ciConfigPaths, isSensitivePath, isStrippedConfigPath } from "@polvo/workspaces";
import type { MergeStat } from "@polvo/workspaces";

import { fixRefusal } from "../publish.js";

export const MERGE_REASONS = [
  "lines",
  "files",
  "ci",
  "publish_guard",
  "package_scripts",
  "sensitive_file",
  "migration",
  "agent_config",
  "lead_choice",
  "owner",
  "pull_request",
] as const;
export type MergeReason = (typeof MERGE_REASONS)[number];

export interface MergeLimits {
  maxLines: number;
  maxFiles: number;
}

/** File names (any folder) that change how git or the shell behave in the lead's copy (review m5). */
const SENSITIVE_NAMES = new Set([".gitmodules", ".gitattributes", ".envrc"]);

const MIGRATION_RES = [
  /(^|\/)migrations?\//i,
  /(^|\/)drizzle\//i,
  /(^|\/)db\/migrate\//i,
  /(^|\/)alembic\/versions\//i,
  /(^|\/)prisma\/schema\.prisma$/i,
  /(^|\/)schema\.sql$/i,
];

const baseName = (p: string): string => p.slice(p.lastIndexOf("/") + 1);

/** Empty: the merge may happen without the owner. In the order of `MERGE_REASONS`. */
export function mergeReasons(stat: MergeStat, limits: MergeLimits): MergeReason[] {
  const out: MergeReason[] = [];
  const paths = stat.paths;
  if (stat.additions + stat.deletions > limits.maxLines) out.push("lines");
  if (stat.files > limits.maxFiles) out.push("files");
  if (ciConfigPaths(paths).length > 0) out.push("ci");
  // The publish guard's own paths (CI, hooks, package-manager config). Its sensitive-file rule is
  // `sensitive_file` below, its scripts rule is `package_scripts` and its agent-config rule is
  // `agent_config`: each reason is counted once.
  if (paths.length > 0 && fixRefusal(paths, [], () => false)?.reason === "ci_or_hooks") out.push("publish_guard");
  if (stat.packageScriptsChanged) out.push("package_scripts");
  // A new symbolic link (review m2): a `.github` or `.husky` that points at another folder hides
  // the files under it from the path rules above.
  if (
    stat.symlinks.length > 0 ||
    paths.some((p) => isSensitivePath(p) || SENSITIVE_NAMES.has(baseName(p)))
  )
    out.push("sensitive_file");
  if (paths.some((p) => MIGRATION_RES.some((re) => re.test(p)))) out.push("migration");
  if (paths.some((p) => isStrippedConfigPath(p))) out.push("agent_config");
  return out;
}

/** A reason in words, for the lead and for a notification. */
export const REASON_WORDS: Record<MergeReason, string> = {
  lines: "too many changed lines",
  files: "too many changed files",
  ci: "it changes CI configuration",
  publish_guard: "it changes CI, hook or package-manager configuration",
  package_scripts: "it changes package.json scripts",
  sensitive_file: "it changes a sensitive file",
  migration: "it changes a database migration",
  agent_config: "it changes agent configuration",
  lead_choice: "the lead asked for a review",
  owner: "the owner pressed merge",
  pull_request: "a pull request to tick off",
};

export const reasonsInWords = (reasons: readonly string[]): string =>
  reasons.map((r) => REASON_WORDS[r as MergeReason] ?? r).join(", ");
