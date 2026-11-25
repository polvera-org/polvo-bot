// GitHub CI as the Fixer's input (github-loop design §4.1). Every fix of "Review and fix issues"
// (`resolves`) gets the failed CI jobs of the head it fixes, when CI there finished red, on every
// try: the log excerpts only as `ciFailuresPrompt`'s marked, redacted, capped data, never posted
// to GitHub. The `ci` scope has no finding: what CI says failed is all it fixes, so its gate wants
// CI red on the head.
import { ciFailures, ciFailuresPrompt, type CiFailure } from "./ci.js";
import { resolves, type FixScope } from "./deliver.js";
import { redactorOf } from "./scope.js";

/** The failed CI jobs of the fix's head with their log excerpts; empty when CI is not red there or cannot be read. */
export async function headCiFailures(f: Pick<FixScope, "s" | "ctx" | "review">): Promise<CiFailure[]> {
  try {
    return await ciFailures(f.s, f.review.fullName, f.review.headSha, { redact: redactorOf(f.ctx.services), pr: f.review.prNumber });
  } catch (err) {
    f.ctx.log.warn(
      { err, repo: f.review.fullName, pr: f.review.prNumber, sha: f.review.headSha },
      "github: could not read CI on the head; the fix goes on without it",
    );
    return [];
  }
}

/** The fix prompt's CI block for this fix, or "" (not a `resolves` scope, or CI not red). */
export async function ciBlockFor(f: Pick<FixScope, "s" | "ctx" | "review">): Promise<string> {
  if (!resolves(f.ctx.config)) return "";
  return ciFailuresPrompt(await headCiFailures(f));
}

/** Why there is nothing to fix, or null: a finding in scope, or for `ci`, CI red on the head. */
export async function nothingToFix(f: Pick<FixScope, "s" | "ctx" | "review" | "findings">): Promise<string | null> {
  if (f.ctx.config.findings === "ci")
    return (await headCiFailures(f)).length ? null : "GitHub CI on this head is not red, so there is nothing to fix.";
  return f.findings.length ? null : "Nothing to fix.";
}
