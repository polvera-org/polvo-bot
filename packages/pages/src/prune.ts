/**
 * Pruning rules, as data only. v1 keeps every deploy (architecture 13.1: "pruning is manual in
 * v1"); nothing here deletes anything. The rules and the pure function that applies them exist
 * so a later janitor, or a manual "clean up old versions" action, has one agreed definition.
 */

export interface PruneRules {
  /** Newest deploys of a page that are always kept. */
  keepLatest: number;
  /** Deploys younger than this are kept whatever their rank. */
  keepNewerThanDays: number;
  /** The live deploy is never pruned. */
  keepLive: true;
  /** A deploy with a preview link that has not expired is kept. */
  keepActivePreview: boolean;
}

export const DEFAULT_PRUNE_RULES: PruneRules = {
  keepLatest: 10,
  keepNewerThanDays: 30,
  keepLive: true,
  keepActivePreview: true,
};

export interface PruneCandidate {
  id: string;
  version: number;
  createdAt: Date;
  previewExpiresAt: Date | null;
}

/** Ids the rules would remove, oldest first. Pure: reads nothing, deletes nothing. */
export function prunable(
  deployments: readonly PruneCandidate[],
  liveDeploymentId: string | null,
  rules: PruneRules = DEFAULT_PRUNE_RULES,
  now: Date = new Date(),
): string[] {
  const newestFirst = [...deployments].sort((a, b) => b.version - a.version);
  const cutoff = now.getTime() - rules.keepNewerThanDays * 24 * 60 * 60 * 1000;
  return newestFirst
    .filter((d, rank) => {
      if (rank < rules.keepLatest) return false;
      if (d.id === liveDeploymentId) return false;
      if (d.createdAt.getTime() > cutoff) return false;
      if (rules.keepActivePreview && d.previewExpiresAt && d.previewExpiresAt.getTime() > now.getTime()) return false;
      return true;
    })
    .reverse()
    .map((d) => d.id);
}
