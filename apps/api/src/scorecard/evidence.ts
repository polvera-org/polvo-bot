import { listScorecardObservationsForPrs } from "@polvo/db";
import type { ScorecardObservation } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { gitSha, isoDate } from "@polvo/shared";

import type { GitHubWorkService } from "../plugins/registry.js";
import { claimsOf, type Claim } from "./attribution.js";

export type EvidenceProvider = NonNullable<GitHubWorkService["scorecardEvidence"]>;
export type Candidate = Parameters<EvidenceProvider>[1][number];
type Response = Awaited<ReturnType<EvidenceProvider>>;
export type Merged = Extract<Response["results"][number], { status: "merged" }>;
export type Attributed = { claim: Claim; merge: Merged };

interface EvidenceDeps {
  observations(space: SpaceRef): Promise<{ rows: ScorecardObservation[]; truncated: boolean }>;
  evidence?: EvidenceProvider;
  /** A trusted existing Project selection, when available. */
  projectId?(space: SpaceRef): string | null;
  now?: () => number;
}

interface Snapshot {
  items: Attributed[];
  partial: boolean;
}

const MAX_READS = 100;
const REMOTE_MS = 5_000;
// Give the adapter time to return verified merges after its deadline aborts pending reads.
const CORE_TIMEOUT_MS = REMOTE_MS + 250;
const TTL_MS = 30_000;
const MAX_SPACES = 32;
const unavailable: Snapshot = { items: [], partial: true };

function matches(key: Candidate, result: Merged): boolean {
  return (
    result.repo === key.repo &&
    result.number === key.number &&
    result.headRepo === key.headRepo &&
    result.headRef === key.headRef &&
    gitSha.safeParse(result.mergeSha).success &&
    isoDate.safeParse(result.createdAt).success &&
    isoDate.safeParse(result.mergedAt).success &&
    Date.parse(result.createdAt) <= Date.parse(result.mergedAt)
  );
}

async function remote(
  deps: EvidenceDeps,
  space: SpaceRef,
  keys: Candidate[],
): Promise<Response | null> {
  if (!deps.evidence) return null;
  const controller = new AbortController();
  const deadlineAt = Date.now() + REMOTE_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      resolve(null);
      controller.abort();
    }, CORE_TIMEOUT_MS);
    timer.unref();
  });
  try {
    return await Promise.race([
      deps.evidence(space, keys, {
        deadlineAt,
        signal: controller.signal,
        maxReads: MAX_READS,
        projectId: deps.projectId?.(space) ?? null,
      }),
      expiry,
    ]);
  } catch {
    // ignore: a provider failure becomes explicit partial coverage without remote claims.
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function snapshot(deps: EvidenceDeps, space: SpaceRef): Promise<Snapshot> {
  const local = await deps.observations(space);
  const { claims, partial } = claimsOf(local.rows);
  let incomplete = local.truncated || partial || claims.length > MAX_READS;
  let selected = claims.slice(0, MAX_READS);
  if (local.truncated && selected.length) {
    const complete = await listScorecardObservationsForPrs(
      space,
      selected.map((claim) => claim.candidate),
    );
    selected = claimsOf(complete).claims;
  }
  if (!selected.length) return { items: [], partial: incomplete };
  const response = await remote(
    deps,
    space,
    selected.map((claim) => claim.candidate),
  );
  if (!response || response.results.length !== selected.length || response.reads > MAX_READS)
    return unavailable;
  const items: Attributed[] = [];
  for (const [i, result] of response.results.entries()) {
    const claim = selected[i]!;
    if (result.status === "not_merged") continue;
    if (result.status !== "merged" || !matches(claim.candidate, result)) {
      incomplete = true;
      continue;
    }
    if (result.firstCommit.status === "incomplete" || result.size.status === "incomplete")
      incomplete = true;
    items.push({ claim, merge: result });
  }
  return { items, partial: incomplete };
}

export function createEvidenceCache(deps: EvidenceDeps) {
  const now = deps.now ?? Date.now;
  const entries = new Map<string, { promise: Promise<Snapshot>; expires: number | null }>();
  return (space: SpaceRef): Promise<Snapshot> => {
    const key = space.id;
    const found = entries.get(key);
    if (found && (found.expires === null || found.expires > now())) return found.promise;
    entries.delete(key);
    if (entries.size >= MAX_SPACES) {
      const ready = [...entries].find(([, entry]) => entry.expires !== null);
      if (!ready) return Promise.resolve(unavailable);
      entries.delete(ready[0]);
    }
    const entry = { promise: Promise.resolve(unavailable), expires: null as number | null };
    entry.promise = snapshot(deps, space).then(
      (value) => {
        entry.expires = now() + TTL_MS;
        return value;
      },
      () => {
        // ignore: report partial coverage and retry this uncached failure on the next read.
        entries.delete(key);
        return unavailable;
      },
    );
    entries.set(key, entry);
    return entry.promise;
  };
}
