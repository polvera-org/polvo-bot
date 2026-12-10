// What a fix may change, told from the pull request's own diff (polvo-bot#335). The pin of an edit
// checkout keeps where the PR's own diff starts (`pinned-scope.ts`) under `<pin ref>-from`; the
// host's fix commit is compared with it, and a file the fix changed that the PR's own diff does not
// touch is named in the commit message. Naming only: nothing is held.

import path from "node:path";

import type { ExecResult, GitCall } from "./proc.js";

type HostGit = (gitDir: string, args: string[], c?: Omit<GitCall, "gitDir">) => Promise<ExecResult>;

/** The words of the line a fix commit gets for files outside the pull request's own diff. */
export const OUTSIDE_LINE = "also changed outside this PR:";
/** At most this many files are named in a commit message; the rest are counted. */
export const OUTSIDE_NAMED = 20;

/** The pin's name: its checkout folder's, as `createPinnedCheckout` names the pin ref. */
export const pinNameOf = (checkoutPath: string) =>
  path.basename(checkoutPath).replace(/[^A-Za-z0-9_-]/g, "-");

/** The ref holding where the pull request's own diff starts (a commit or a tree), edit pins only. */
export const ownFromRef = (pinName: string) => `refs/polvo/pin-from/${pinName}`;

/** Keeps `from` under the pin's `-from` ref, for an edit pin (`wanted`) only. */
export async function keepOwnFrom(
  hostGit: HostGit,
  mirror: string,
  o: { pinName: string; from: string; wanted: boolean },
): Promise<void> {
  if (o.wanted) await hostGit(mirror, ["update-ref", ownFromRef(o.pinName), o.from]);
}

const paths = (out: string) => out.split("\0").filter(Boolean);

/**
 * The files `tree` modifies or deletes against the pinned commit `baseSha` (so they exist there;
 * files it adds, a new test for one, are not named) that the pull request's own diff (from the
 * pin's `pin-from` object to `baseSha`) does not touch, sorted. Empty when the pin has no
 * such object (not a pin of a fix, or no merge base), or when git cannot say.
 */
export async function outsideOwn(
  hostGit: HostGit,
  mirror: string,
  o: { checkoutPath: string; baseSha: string; tree: string },
): Promise<string[]> {
  const from = ownFromRef(pinNameOf(o.checkoutPath));
  const known = await hostGit(mirror, ["rev-parse", "--verify", "-q", from], { ok: [0, 1] });
  if (known.code !== 0) return [];
  const names = (a: string, b: string, filter = "ACDMRTUXB") =>
    hostGit(mirror, [
      "diff",
      "--name-only",
      "-z",
      "--no-renames",
      "--no-ext-diff",
      `--diff-filter=${filter}`,
      a,
      b,
    ]);
  try {
    const own = new Set(paths((await names(known.stdout.trim(), o.baseSha)).stdout));
    return paths((await names(o.baseSha, o.tree, "MDT")).stdout)
      .filter((f) => !own.has(f))
      .sort();
  } catch {
    // ignore: the files are named for the owner's benefit; a git failure must not stop the commit
    return [];
  }
}

/** The line itself, no more than `OUTSIDE_NAMED` files; control characters in a name are dropped. */
export function outsideLineOf(files: readonly string[]): string {
  const named = files.slice(0, OUTSIDE_NAMED).map((f) => f.replace(/\p{Cc}/gu, ""));
  const more = files.length - named.length;
  return `${OUTSIDE_LINE} ${named.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** `message` with the line after its first paragraph, so a trailer paragraph stays the last one. */
export function withOutsideLine(message: string, files: readonly string[]): string {
  if (!files.length) return message;
  const line = outsideLineOf(files);
  const i = message.indexOf("\n\n");
  return i < 0 ? `${message}\n\n${line}` : `${message.slice(0, i)}\n\n${line}${message.slice(i)}`;
}
