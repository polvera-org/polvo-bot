// Which refs a computer run may update. The broker applies this on the host, from the grant
// issued for the run and the space's production switch read at the moment of the push. The run's
// own environment is not an input: unsetting a variable there cannot open a branch.

/** Built in. Extra names and each folder's base branch are added. Nothing here can be removed. */
export const BUILTIN_PROTECTED = ["main", "master", "dev", "develop", "development"] as const;

export interface RefUpdate {
  oldSha: string;
  newSha: string;
  ref: string;
}

/** A child started for one pull request. Null on any other run: no extra limit. */
export interface ChildGrant {
  prNumber: number;
  /** The pull request's head, when it is open to this child. */
  prBranch: string | null;
  ownBranches: readonly string[];
  /** Why the pull request's branch is closed. Own branches stay open. */
  refused: string | null;
}

export interface PushPolicyInput {
  /** The owner's switch, read for this operation. */
  protectProduction: boolean;
  /** Host config (`POLVO_PROTECTED_BRANCHES`). Added to the builtin names. */
  protectedBranches: readonly string[];
  /** Each folder's base branch, from the workspace row, not from the run. */
  baseBranches: readonly string[];
  child: ChildGrant | null;
}

const ZERO = /^0+$/;

export function protectedNames(p: PushPolicyInput): Set<string> {
  const names = new Set<string>();
  for (const n of [...BUILTIN_PROTECTED, ...p.baseBranches, ...p.protectedBranches]) {
    const t = n.trim().toLowerCase();
    if (t) names.add(t);
  }
  return names;
}

export function decideRefUpdate(
  p: PushPolicyInput,
  u: RefUpdate,
): { ok: true } | { ok: false; reason: string } {
  if (u.ref.startsWith("refs/tags/")) {
    return { ok: false, reason: "agents do not push tags. Ask the owner." };
  }
  if (!u.ref.startsWith("refs/heads/")) {
    if (p.protectProduction || p.child) {
      return {
        ok: false,
        reason: p.child
          ? `you were started for pull request #${p.child.prNumber}, so you may push only branches, not ${u.ref}.`
          : `polvo could not classify ${u.ref}, so it was not sent while production protection is on.`,
      };
    }
    return { ok: true };
  }
  const branch = u.ref.slice("refs/heads/".length);
  const deleting = ZERO.test(u.newSha);
  if (p.child) {
    const own = new Set(p.child.ownBranches);
    const pr = p.child.prBranch;
    const onPr = pr !== null && branch === pr;
    if (!onPr && !own.has(branch)) {
      const ownList = p.child.ownBranches.length > 0 ? ` and your own (${p.child.ownBranches.join(", ")})` : "";
      return {
        ok: false,
        reason: `you were started for pull request #${p.child.prNumber}, so you may push only to its branch${pr ? ` (${pr})` : ""}${ownList}, not to '${branch}'.`,
      };
    }
    if (onPr && p.child.refused) return { ok: false, reason: p.child.refused };
    if (deleting) return { ok: false, reason: `you may not delete '${branch}'.` };
    return { ok: true };
  }
  if (p.protectProduction && protectedNames(p).has(branch.toLowerCase())) {
    return {
      ok: false,
      reason:
        `you tried to update '${branch}'. Agents do not push to it while production protection is on. ` +
        "Push your own branch and open a pull request. The owner merges, or turns protection off in Settings, Security.",
    };
  }
  if (deleting && !branch.startsWith("polvo/") && !branch.startsWith("agent/")) {
    return { ok: false, reason: `'${branch}' is not a branch polvo made, so it is not deleted.` };
  }
  return { ok: true };
}

export function decideUpdates(
  p: PushPolicyInput,
  updates: readonly RefUpdate[],
): { ok: true } | { ok: false; reason: string } {
  const reasons: string[] = [];
  for (const u of updates) {
    const d = decideRefUpdate(p, u);
    if (!d.ok) reasons.push(d.reason);
  }
  return reasons.length === 0 ? { ok: true } : { ok: false, reason: reasons.join(" ") };
}
