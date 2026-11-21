// The pull request watcher (pr-proposals design 2.3, 2.5, 5): about once a minute, for every open
// space, the `open` proposals' pull requests are read on GitHub. Merged → `merged`, and the
// proposals stacked on it move onto the next base down (the open ones' pull requests retargeted
// with `PATCH /pulls/:n`, audited, the lead chat told; after a squash or rebase merge they are
// marked "needs sync", never rewritten). Closed unmerged → `closed`, which blocks the ones on it.
// Open with a head Polvo did not push (a fix landed on its branch) → the chat is told to sync.
//
// Limits: a row is read at most once a minute (`checked_at`, oldest first), at most `batch` rows
// per space per round, rounds never overlap, a space backs off after a rate limit (until GitHub's
// reset) or a round that read nothing, and a token GitHub refuses puts that row off for an hour
// with the reason on the row. A folder with no token credential is skipped quietly. The token is
// read per folder per round inside `withGitAuth` and never leaves it.
import type { Logger, SpaceRef } from "@polvo/kernel";
import { getProposal, getWorkspace, listProposals } from "@polvo/db";
import type { Proposal, Workspace } from "@polvo/db";
import type { GithubFailure, PrState, Workspaces } from "@polvo/workspaces";

import { inSpace } from "../core/context.js";
import type { SecretRedactor } from "../redact/index.js";
import type { CredentialStore } from "../secrets/index.js";
import type { Proposals } from "./service.js";

/** How often a round runs, and the least time between two reads of one pull request. */
export const WATCH_INTERVAL_MS = 60_000;
/** Pull requests read per space per round. */
export const WATCH_BATCH = 20;
/** The longest a space waits after rounds that read nothing. */
export const WATCH_MAX_BACKOFF_MS = 30 * 60_000;
/** How long a pull request GitHub refused to show (401, 403, 404) waits before the next read. */
export const WATCH_REFUSED_RETRY_MS = 60 * 60_000;

/** Shown on a row whose pull request GitHub refused to show. Cleared by the next good read. */
export const WATCH_AUTH_ERROR =
  "GitHub refused to show this pull request. Check the folder's push credential; Polvo tries again within the hour.";
export const WATCH_GONE_ERROR =
  "GitHub does not find this pull request any more. Polvo tries again within the hour.";
const READ_ERRORS = new Set([WATCH_AUTH_ERROR, WATCH_GONE_ERROR]);

export interface ProposalWatcherDeps {
  proposals: Pick<Proposals, "settle" | "retarget" | "checked" | "prBaseMoved" | "remoteMoved">;
  workspaces: Pick<Workspaces, "getPr" | "updatePr">;
  credentials: Pick<CredentialStore, "withGitAuth">;
  redactor: Pick<SecretRedactor, "redactError">;
  log: Logger;
  /** The open spaces, read at the start of every round. */
  spaces: () => readonly SpaceRef[];
  intervalMs?: number;
  batch?: number;
  now?: () => number;
}

/** What one space's round did. */
export interface WatchReport {
  read: number;
  merged: number;
  closed: number;
  retargeted: number;
  /** Open rows not read: no pull request number, no remote, or no token credential. */
  skipped: number;
  failed: number;
  /** Set when GitHub's rate limit stopped the round: when the space is read again. */
  limitedUntil: number | null;
}

export interface ProposalWatcher {
  /** Starts the rounds. Idempotent. */
  start(): void;
  /** Stops the rounds, aborts GitHub calls in flight and waits for the round to end. */
  stop(): Promise<void>;
  /**
   * One space's round now (tests, and the timer). Joins a round of that space already running.
   * `all`: reads every open row, not only those not read in the last interval.
   */
  tick(space: SpaceRef, o?: { all?: boolean }): Promise<WatchReport>;
}

/** Stops the rows loop of a round: a rate limit. */
class Limited extends Error {
  constructor(readonly until: number) {
    super("rate limited");
  }
}

export function createProposalWatcher(d: ProposalWatcherDeps): ProposalWatcher {
  const interval = d.intervalMs ?? WATCH_INTERVAL_MS;
  const batch = d.batch ?? WATCH_BATCH;
  const now = d.now ?? Date.now;
  const { log } = d;
  const abort = new AbortController();
  /** space id → when it may be read again, and its rounds in a row that read nothing. */
  const backoff = new Map<string, { until: number; failures: number }>();
  const ticking = new Map<string, Promise<WatchReport>>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let round: Promise<void> | null = null;
  let started = false;
  let stopped = false;

  const empty = (): WatchReport => ({
    read: 0,
    merged: 0,
    closed: 0,
    retargeted: 0,
    skipped: 0,
    failed: 0,
    limitedUntil: null,
  });

  function schedule(): void {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = null;
      round = runRound().finally(() => {
        round = null;
        schedule();
      });
    }, interval);
    timer.unref?.();
  }

  async function runRound(): Promise<void> {
    for (const space of d.spaces()) {
      if (stopped) return;
      const off = backoff.get(space.id);
      if (off && off.until > now()) continue;
      await tick(space).catch((err: unknown) =>
        log.error({ spaceId: space.id, err: d.redactor.redactError(err) }, "pull requests could not be read"),
      );
    }
  }

  function tick(space: SpaceRef, o: { all?: boolean } = {}): Promise<WatchReport> {
    if (stopped) return Promise.resolve(empty());
    const running = ticking.get(space.id);
    if (running) return running;
    const p = tickSpace(space, o).finally(() => ticking.delete(space.id));
    ticking.set(space.id, p);
    return p;
  }

  /**
   * Merged lower proposals with waiting rows still on them: an earlier round settled the lower one
   * but stopped (or failed) before it moved those rows. They are moved this round.
   */
  async function strandedLowers(space: SpaceRef): Promise<Proposal[]> {
    return inSpace(space, async (t) => {
      const ups = await listProposals(t, { states: ["proposed", "approved", "failed"] });
      const lowers = new Map<string, Proposal>();
      for (const up of ups) {
        if (up.baseKind !== "stack" || !up.parentId || lowers.has(up.parentId)) continue;
        const lower = await getProposal(t, up.parentId);
        if (lower?.state === "merged" && lower.prNumber) lowers.set(lower.id, lower);
      }
      return [...lowers.values()];
    });
  }

  async function tickSpace(space: SpaceRef, o: { all?: boolean }): Promise<WatchReport> {
    const report = empty();
    const at = now();
    const rows = await inSpace(space, (t) => listProposals(t, { states: ["open"] }));
    const stranded = await strandedLowers(space);
    if (rows.length === 0 && stranded.length === 0) {
      backoff.delete(space.id);
      return report;
    }
    const folders = new Map<string, Workspace | null>();
    for (const r of [...rows, ...stranded])
      if (!folders.has(r.workspaceId))
        folders.set(r.workspaceId, await inSpace(space, (t) => getWorkspace(t, r.workspaceId)));
    const readable = rows.filter((r) => {
      const w = folders.get(r.workspaceId);
      return r.prNumber !== null && !!w?.remoteUrl && !!w.pushCredentialId;
    });
    report.skipped = rows.length - readable.length;
    const due = readable
      .filter((r) => o.all || !r.checkedAt || r.checkedAt.getTime() <= at - interval)
      .sort((a, b) => (a.checkedAt?.getTime() ?? 0) - (b.checkedAt?.getTime() ?? 0))
      .slice(0, batch);
    const byFolder = new Map<string, Proposal[]>();
    for (const r of due) byFolder.set(r.workspaceId, [...(byFolder.get(r.workspaceId) ?? []), r]);
    const strandedIn = new Map<string, Proposal[]>();
    for (const l of stranded) {
      const w = folders.get(l.workspaceId);
      if (!w?.remoteUrl || !w.pushCredentialId) continue;
      strandedIn.set(l.workspaceId, [...(strandedIn.get(l.workspaceId) ?? []), l]);
      if (!byFolder.has(l.workspaceId)) byFolder.set(l.workspaceId, []);
    }

    try {
      for (const [workspaceId, list] of byFolder) {
        if (stopped) break;
        const w = folders.get(workspaceId)!;
        try {
          await d.credentials.withGitAuth(space, w.pushCredentialId!, async (auth) => {
            if (auth.kind !== "token") {
              report.skipped += list.length;
              return;
            }
            const gh = { remoteUrl: w.remoteUrl!, token: auth.token };
            for (const row of list) {
              if (stopped) return;
              await readOne(space, gh, row, at, report);
            }
            // Rows left on a merged lower one by an interrupted round: read how it merged, move them.
            for (const lower of strandedIn.get(workspaceId) ?? []) {
              if (stopped) return;
              const res = await d.workspaces.getPr(
                { remoteUrl: gh.remoteUrl, number: lower.prNumber!, token: gh.token },
                { signal: abort.signal },
              );
              if (!res.ok) {
                await failed(space, lower, res, at, report);
                continue;
              }
              await retargetAbove(space, gh, lower, res.value, { at, report });
            }
          });
        } catch (err) {
          if (err instanceof Limited) throw err;
          report.failed += list.length;
          log.warn({ spaceId: space.id, err: d.redactor.redactError(err) }, "a folder's pull requests could not be read");
        }
      }
    } catch (err) {
      if (!(err instanceof Limited)) throw err;
      report.limitedUntil = err.until;
    }

    if (report.limitedUntil !== null) {
      const off = backoff.get(space.id);
      backoff.set(space.id, { until: report.limitedUntil, failures: off?.failures ?? 0 });
      log.warn({ spaceId: space.id, until: new Date(report.limitedUntil).toISOString() }, "GitHub's rate limit: pull requests are read again later");
    } else if (report.failed > 0 && report.read === 0) {
      const failures = (backoff.get(space.id)?.failures ?? 0) + 1;
      const wait = Math.min(interval * 2 ** failures, WATCH_MAX_BACKOFF_MS);
      backoff.set(space.id, { until: at + wait, failures });
    } else backoff.delete(space.id);
    return report;
  }

  type Gh = { remoteUrl: string; token: string };

  /** A failed GitHub call: a rate limit stops the round; a refusal puts the row off; else counted. */
  async function failed(space: SpaceRef, row: Proposal, f: GithubFailure, at: number, report: WatchReport) {
    if (f.reason === "rate_limited") throw new Limited(Math.max(f.retryAt ?? 0, at + interval));
    if (f.reason === "auth" || f.reason === "not_found") {
      const error = f.reason === "auth" ? WATCH_AUTH_ERROR : WATCH_GONE_ERROR;
      await d.proposals.checked(space, row.id, {
        at: new Date(at + WATCH_REFUSED_RETRY_MS - interval),
        ...(row.error !== error ? { error } : {}),
      });
      log.warn({ proposalId: row.id, status: f.status }, "GitHub refused to show a pull request");
    } else if (f.reason !== "no_token" && f.reason !== "not_github") {
      await d.proposals.checked(space, row.id, { at: new Date(at) });
      log.warn({ proposalId: row.id, status: f.status }, "a pull request could not be read");
    } else {
      report.skipped++;
      return;
    }
    report.failed++;
  }

  async function readOne(space: SpaceRef, gh: Gh, row: Proposal, at: number, report: WatchReport) {
    const res = await d.workspaces.getPr(
      { remoteUrl: gh.remoteUrl, number: row.prNumber!, token: gh.token },
      { signal: abort.signal },
    );
    if (!res.ok) return failed(space, row, res, at, report);
    report.read++;
    const pr = res.value;
    await d.proposals.checked(space, row.id, {
      at: new Date(at),
      ...(row.error && READ_ERRORS.has(row.error) ? { error: null } : {}),
    });
    if (pr.merged) {
      const settled = await d.proposals.settle(space, row.id, { merged: true });
      if (!settled) return;
      report.merged++;
      const lower = await inSpace(space, (t) => getProposal(t, row.id));
      if (lower) await retargetAbove(space, gh, lower, pr, { at, report });
      return;
    }
    if (pr.state === "closed") {
      if (await d.proposals.settle(space, row.id, { merged: false })) report.closed++;
      return;
    }
    // Still open, its head not what Polvo pushed: a commit landed on its branch on GitHub (a fix
    // merged into it). The chat is told to sync before its next update (github-autofix 2.2).
    if (row.pushedSha && pr.headSha !== row.pushedSha)
      await d.proposals.remoteMoved(space, row.id, { headSha: pr.headSha }).catch((err: unknown) =>
        log.warn({ proposalId: row.id, err: d.redactor.redactError(err) }, "could not check the pull request's branch"),
      );
    // Its lower one merged in an earlier round and its retarget did not finish: again.
    if (row.baseKind === "stack" && row.parentId) {
      const lower = await inSpace(space, (t) => getProposal(t, row.parentId!));
      if (lower?.state !== "merged" || !lower.prNumber) return;
      const lowerPr = await d.workspaces.getPr(
        { remoteUrl: gh.remoteUrl, number: lower.prNumber, token: gh.token },
        { signal: abort.signal },
      );
      if (!lowerPr.ok) return failed(space, row, lowerPr, at, report);
      await retargetAbove(space, gh, lower, lowerPr.value, { at, report });
    }
  }

  /**
   * `lower` merged: every live proposal on it moves onto its base. An open one's pull request is
   * retargeted on GitHub first; one that could not be is left on `lower` for the next round.
   */
  async function retargetAbove(
    space: SpaceRef,
    gh: Gh,
    lower: Proposal,
    lowerPr: PrState,
    { at, report }: { at: number; report: WatchReport },
  ): Promise<void> {
    const uppers = await inSpace(space, (t) =>
      listProposals(t, { parentId: lower.id, states: ["open", "proposed", "approved", "failed"] }),
    );
    // A merge commit has the lower head as a parent; a squash or a rebase does not (unknown: sync).
    const needsSync = !(lowerPr.mergeParents?.includes(lowerPr.headSha) ?? false);
    for (const up of uppers) {
      if (stopped) return;
      let prMoved = false;
      if (up.state === "open" && up.prNumber) {
        let moved: Awaited<ReturnType<typeof d.workspaces.updatePr>>;
        try {
          moved = await d.workspaces.updatePr(
            { remoteUrl: gh.remoteUrl, number: up.prNumber, token: gh.token, base: lower.baseBranch },
            { signal: abort.signal },
          );
        } catch (err) {
          // Stopped or timed out mid-call: GitHub may have moved the base. On record as unknown
          // (no message: it could carry the request), then the round goes on as before.
          await d.proposals
            .prBaseMoved(space, up.id, {
              lowerId: lower.id,
              from: up.baseBranch,
              to: lower.baseBranch,
              ok: false,
              reason: err instanceof Error && err.name === "AbortError" ? "aborted" : "unknown",
              status: null,
            })
            .catch(() => undefined);
          throw err;
        }
        // Every base change asked of GitHub is on record, whatever it answered (review m3).
        await d.proposals.prBaseMoved(space, up.id, {
          lowerId: lower.id,
          from: up.baseBranch,
          to: lower.baseBranch,
          ok: moved.ok,
          ...(moved.ok ? {} : { reason: moved.reason, status: moved.status }),
        });
        if (!moved.ok) {
          await failed(space, up, moved, at, report);
          continue;
        }
        prMoved = true;
      }
      if (await d.proposals.retarget(space, up.id, { lower, needsSync, prMoved })) report.retargeted++;
    }
  }

  return {
    start() {
      if (started || stopped) return;
      started = true;
      schedule();
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      abort.abort();
      await Promise.allSettled([round, ...ticking.values()]);
    },
    tick,
  };
}
