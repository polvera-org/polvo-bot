// The work watcher (agent's computer design 8.4, 8.5, 10): keeps `session_work` as GitHub has a
// chat folder's work. The checkout's config only hints at the branch's name; what is recorded is
// what GitHub answers to the host's GitHub connection (the GitHub plugin's bot token, never the
// run's broker): the branch's head, the pull request from it, the checks on its head.
//
// When: `observe` right after a computer run ends (the runner calls it), and about once a minute
// for every row with pushed work and no ended pull request (or an ended one while the row still
// counts commits not pushed, so a stale count heals, #222), of a folder its chat still has
// (`listDueSessionWork`, least recently tried first, at most `batch` per space per round). A read
// that writes nothing (nothing to read, an error) still stamps the row's `triedAt`, so a row that
// keeps failing goes to the back and never fills the batch; `seenAt` stays its last good read,
// which the Waiting on you count uses: a row not read for a day does not count as an open pull
// request. A space backs off after GitHub's rate limit. The same rounds remove `run_egress` rows
// older than 30 days, once an hour per space.
//
// A pull request is the chat's only when its head commit is in the chat's adopted history and its
// author is the bot's account (design 8.4, step 3). Then `sessions.pr_url` /
// `session_workspaces.pr_url` are written too, so `isSessionPr` keeps holding.
import { serviceKey } from "@polvo/kernel";
import type { Logger, SpaceRef } from "@polvo/kernel";
import {
  deleteRunEgressBefore,
  getSession,
  getSessionWork,
  getWorkspace,
  listDueSessionWork,
  listSessionWorkspaces,
  markSessionWorkTried,
  updateSession,
  updateSessionWorkspace,
  upsertSessionWork,
} from "@polvo/db";
import type { SessionWorkPatch, WorkChecksState, WorkPrState, Workspace } from "@polvo/db";
import { parseGithubRemote } from "@polvo/workspaces";
import type { CheckoutRef, Workspaces } from "@polvo/workspaces";

import type { SpaceRuntime } from "../core/context.js";
import type { SecretRedactor } from "../redact/index.js";
import { effectiveBase } from "../sessions/folders-of.js";
import { RateLimited, createBackoff, rateLimitedUntil } from "./rate-limit.js";

/** How often a round runs, and the least time between two reads of one row. */
export const WORK_INTERVAL_MS = 60_000;
/** Rows read per space per round. */
export const WORK_BATCH = 20;
/** Days of `run_egress` kept (design 10). */
export const EGRESS_KEEP_DAYS = 30;
/** How often a space's old `run_egress` rows are removed. */
export const EGRESS_SWEEP_MS = 60 * 60_000;

/** A pull request as the watcher reads it (the GitHub plugin's `WorkPull`). */
export interface WorkPull {
  number: number;
  url: string;
  state: WorkPrState;
  draft: boolean;
  title: string;
  base: string;
  headSha: string;
  authorId: number | null;
}

/**
 * GitHub, as the watcher asks it: the GitHub plugin's `GitHubWork` service (same shape), wired by
 * the API's composition. Errors are the plugin's; one with `kind: "rate_limited"` (and maybe a
 * `resetAt` date) backs the space off.
 */
export interface WorkGithub {
  botId(space: SpaceRef): Promise<number | null>;
  branchHead(space: SpaceRef, fullName: string, branch: string): Promise<string | null>;
  pullsByHead(space: SpaceRef, fullName: string, branch: string): Promise<WorkPull[]>;
  checks(
    space: SpaceRef,
    fullName: string,
    sha: string,
  ): Promise<{ state: WorkChecksState; url: string | null }>;
}

export interface WorkWatcherDeps {
  /** The space's GitHub reads, or null when the GitHub plugin is not there. */
  github: () => WorkGithub | null;
  workspaces: Pick<Workspaces, "upstreamOf" | "remoteBranchOf" | "aheadOf" | "inHistory">;
  spaces: {
    all(): SpaceRuntime[];
    get(spaceId: string): SpaceRuntime | undefined;
    paths(rt: SpaceRuntime): { mirror(workspaceId: string): string };
  };
  redactor: Pick<SecretRedactor, "redactError">;
  log: Logger;
  /**
   * Told after a read of a chat's default folder recorded a pull request whose number or state
   * changed (`was`: the state before, null when none was recorded). Orchestration moves the child
   * this chat is (issue 193); the watcher knows nothing of children. Its errors are logged only.
   */
  onPull?: (
    space: SpaceRef,
    sessionId: string,
    change: { was: WorkPrState | null },
  ) => Promise<void>;
  intervalMs?: number;
  batch?: number;
  now?: () => number;
}

/** What one round or one `observe` did. */
export interface WorkReport {
  /** Folders whose row was written. */
  read: number;
  /** Folders not read: not on GitHub, no GitHub connection, nothing pushed or to push. */
  skipped: number;
  failed: number;
  /** Set when GitHub's rate limit stopped it: when the space is read again. */
  limitedUntil: number | null;
  /** `run_egress` rows removed by this round's sweep. */
  swept: number;
}

export interface WorkWatcher {
  /** Starts the rounds. Idempotent. */
  start(): void;
  /** Stops the rounds and waits for the one running. */
  stop(): Promise<void>;
  /**
   * Reads every folder of this chat now: call it when a computer run of the chat ended (after
   * its commits were adopted). Joins a read of the same chat already running. Never throws.
   */
  observe(space: SpaceRef, sessionId: string): Promise<WorkReport>;
  /** One space's round now (tests, and the timer). `all`: every due row, not only the stale ones. */
  tick(space: SpaceRef, o?: { all?: boolean }): Promise<WorkReport>;
}

/** How the API and the runner find it: `kernel.services.maybe(WorkWatcherService)`. */
export const WorkWatcherService = serviceKey<WorkWatcher>("work-watcher");

/** A remote branch Polvo pushes under its own names; any other prefix is "pushed outside polvo/". */
export const isPolvoBranch = (name: string): boolean => /^(polvo|agent)\//.test(name);

/** The plugin's "off" and "no token yet" errors: nothing to read, quietly. */
const notConnected = (err: unknown): boolean =>
  err instanceof Error && (err.name === "GitHubOff" || err.name === "NoToken");

/** The folder's base branch (the chat's pick, else the folder's), or null when it has none. */
function baseOf(w: Pick<Workspace, "baseBranch"> | null, f: Folder): string | null {
  if (!w) return null;
  try {
    return effectiveBase(w, f.baseBranch);
  } catch {
    // ignore: a pick that is not a usable branch name leaves the base sha only
    return null;
  }
}

/** One chat folder: the default one (on `sessions`) or an extra one (`session_workspaces`). */
interface Folder {
  workspaceId: string;
  extra: boolean;
  branch: string;
  /** The chat's own base pick; null for the folder's. */
  baseBranch: string | null;
  baseSha: string | null;
  tipSha: string | null;
  checkoutPath: string | null;
  prUrl: string | null;
}

export function createWorkWatcher(d: WorkWatcherDeps): WorkWatcher {
  const interval = d.intervalMs ?? WORK_INTERVAL_MS;
  const batch = d.batch ?? WORK_BATCH;
  const now = d.now ?? Date.now;
  const { log } = d;
  /** Per space: when GitHub may be asked again. */
  const backoff = createBackoff({ now });
  /** space id → the last egress sweep. */
  const swept = new Map<string, number>();
  const ticking = new Map<string, Promise<WorkReport>>();
  const observing = new Map<string, Promise<WorkReport>>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let round: Promise<void> | null = null;
  let started = false;
  let stopped = false;

  const empty = (): WorkReport => ({
    read: 0,
    skipped: 0,
    failed: 0,
    limitedUntil: null,
    swept: 0,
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
    for (const rt of d.spaces.all()) {
      if (stopped) return;
      await tick(rt.space).catch((err: unknown) =>
        log.error({ spaceId: rt.space.id, err }, "chats' work could not be read"),
      );
    }
  }

  function tick(space: SpaceRef, o: { all?: boolean } = {}): Promise<WorkReport> {
    if (stopped) return Promise.resolve(empty());
    const running = ticking.get(space.id);
    if (running) return running;
    const p = tickSpace(space, o).finally(() => ticking.delete(space.id));
    ticking.set(space.id, p);
    return p;
  }

  async function sweep(space: SpaceRef, report: WorkReport): Promise<void> {
    const at = now();
    if ((swept.get(space.id) ?? 0) > at - EGRESS_SWEEP_MS) return;
    swept.set(space.id, at);
    report.swept = await deleteRunEgressBefore(
      space,
      new Date(at - EGRESS_KEEP_DAYS * 24 * 60 * 60_000),
    );
  }

  async function tickSpace(space: SpaceRef, o: { all?: boolean }): Promise<WorkReport> {
    const report = empty();
    await sweep(space, report).catch((err: unknown) =>
      log.warn({ spaceId: space.id, err }, "old network log rows could not be removed"),
    );
    const at = now();
    if (backoff.until(space.id) > at) return report;
    const rows = await listDueSessionWork(space, {
      triedBefore: new Date(o.all ? at : at - interval),
      limit: batch,
    });
    const sessions = [...new Set(rows.map((r) => r.sessionId))];
    try {
      for (const sessionId of sessions) {
        if (stopped) break;
        const only = new Set(
          rows.filter((r) => r.sessionId === sessionId).map((r) => r.workspaceId),
        );
        await readSession(space, sessionId, report, only);
      }
    } catch (err) {
      if (!(err instanceof RateLimited)) throw err;
      limited(space, err.until, report);
    }
    return report;
  }

  function limited(space: SpaceRef, until: number, report: WorkReport): void {
    report.limitedUntil = until;
    backoff.hold(space.id, until);
    log.warn(
      { spaceId: space.id, until: new Date(until).toISOString() },
      "GitHub's rate limit: chats' work is read again later",
    );
  }

  function observe(space: SpaceRef, sessionId: string): Promise<WorkReport> {
    if (stopped) return Promise.resolve(empty());
    const key = `${space.id}:${sessionId}`;
    const running = observing.get(key);
    if (running) return running;
    const p = (async () => {
      const report = empty();
      if (backoff.blocked(space.id)) {
        report.skipped++;
        return report;
      }
      try {
        await readSession(space, sessionId, report, null);
      } catch (err) {
        if (err instanceof RateLimited) limited(space, err.until, report);
        else {
          report.failed++;
          log.warn({ sessionId, err }, "a chat's work could not be read");
        }
      }
      return report;
    })().finally(() => observing.delete(key));
    observing.set(key, p);
    return p;
  }

  /** The chat's folders: the default one, then its extra ones. */
  async function foldersOf(space: SpaceRef, sessionId: string): Promise<Folder[]> {
    const s = await getSession(space, sessionId);
    if (!s) return [];
    const out: Folder[] = [];
    if (s.workspaceId && s.branch)
      out.push({
        workspaceId: s.workspaceId,
        extra: false,
        branch: s.branch,
        baseBranch: s.baseBranch,
        baseSha: s.baseSha,
        tipSha: s.tipSha,
        checkoutPath: s.checkoutPath,
        prUrl: s.prUrl,
      });
    for (const r of await listSessionWorkspaces(space, s.id))
      out.push({
        workspaceId: r.workspaceId,
        extra: true,
        branch: r.branch,
        baseBranch: r.baseBranch,
        baseSha: r.baseSha,
        tipSha: r.tipSha,
        checkoutPath: r.checkoutPath,
        prUrl: r.prUrl,
      });
    return out;
  }

  async function readSession(
    space: SpaceRef,
    sessionId: string,
    report: WorkReport,
    only: Set<string> | null,
  ): Promise<void> {
    const github = d.github();
    const rt = d.spaces.get(space.id);
    const folders = (await foldersOf(space, sessionId)).filter(
      (f) => !only || only.has(f.workspaceId),
    );
    if (!github || !rt) {
      report.skipped += folders.length;
      for (const f of folders) await tried(space, sessionId, f.workspaceId);
      return;
    }
    for (const f of folders) {
      if (stopped) return;
      try {
        if (await readFolder(space, rt, github, sessionId, f)) report.read++;
        else {
          report.skipped++;
          await tried(space, sessionId, f.workspaceId);
        }
      } catch (err) {
        const until = rateLimitedUntil(err, now() + interval);
        if (until !== null) throw new RateLimited(until);
        await tried(space, sessionId, f.workspaceId);
        if (notConnected(err)) {
          report.skipped++;
          continue;
        }
        report.failed++;
        log.warn(
          { sessionId, workspaceId: f.workspaceId, err },
          "a chat folder's work could not be read from GitHub",
        );
      }
    }
  }

  /**
   * Notes a read of a row that did not write it (nothing to read, or an error), so the row goes to
   * the back of the rounds; its `seenAt` stays the last read that worked. A failure here is only
   * logged: the read's own outcome is what the report says.
   */
  async function tried(space: SpaceRef, sessionId: string, workspaceId: string): Promise<void> {
    await markSessionWorkTried(space, sessionId, workspaceId, new Date(now())).catch(
      (err: unknown) =>
        log.warn({ sessionId, workspaceId, err }, "a chat folder's read try could not be noted"),
    );
  }

  /** Reads one folder from GitHub and writes its row. False when there was nothing to read. */
  async function readFolder(
    space: SpaceRef,
    rt: SpaceRuntime,
    github: WorkGithub,
    sessionId: string,
    f: Folder,
  ): Promise<boolean> {
    const [w, existing] = [
      await getWorkspace(space, f.workspaceId),
      await getSessionWork(space, sessionId, f.workspaceId),
    ] as const;
    const gh = w?.remoteUrl ? parseGithubRemote(w.remoteUrl) : null;
    if (!gh) return false;
    const fullName = `${gh.owner}/${gh.repo}`;
    const mirrorPath = d.spaces.paths(rt).mirror(f.workspaceId);
    const ref: CheckoutRef | null =
      f.checkoutPath && f.baseSha
        ? {
            mirrorPath,
            checkoutPath: f.checkoutPath,
            branch: f.branch,
            baseSha: f.baseSha,
            runAs: rt.runAs,
          }
        : null;

    // 1. The hint: the checkout's upstream, else the name the host pushed to, else the default.
    const unread = (err: unknown) => {
      log.debug(
        { err, sessionId, workspaceId: f.workspaceId },
        "could not read a folder's remote branch name",
      );
      return null;
    };
    const hint = ref ? await d.workspaces.upstreamOf(ref).catch(unread) : null;
    const recorded = ref ? await d.workspaces.remoteBranchOf(ref).catch(unread) : null;
    const branch = hint ?? recorded ?? `polvo/${f.branch.slice("agent/".length)}`;

    // 2. The truth: what GitHub has on that branch. Not pushed: commits neither that branch nor
    // the base has, so a stale upstream (an old pull request's head) never counts the base (#222).
    const remoteSha = await github.branchHead(space, fullName, branch);
    const tip = f.tipSha;
    const base = { baseSha: f.baseSha, baseBranch: baseOf(w, f) };
    const unpushed = !tip
      ? 0
      : remoteSha
        ? ((await d.workspaces.aheadOf({ mirrorPath, tip, remoteSha, ...base })) ??
          existing?.unpushed ??
          0)
        : f.baseSha
          ? ((await d.workspaces.aheadOf({ mirrorPath, tip, remoteSha: f.baseSha, ...base })) ?? 0)
          : 0;
    if (!remoteSha && unpushed === 0 && !existing) return false;

    // 3. The pull request: from that branch, the bot's, its head in the chat's adopted history.
    // A tracked one is read even with the branch gone: GitHub may delete it on merge (#427).
    let pr: WorkPull | null = null;
    if ((remoteSha || existing?.prNumber) && tip) {
      const bot = await github.botId(space);
      const pulls = bot === null ? [] : await github.pullsByHead(space, fullName, branch);
      const ours: WorkPull[] = [];
      for (const p of pulls)
        if (
          p.authorId === bot &&
          (await d.workspaces.inHistory({ mirrorPath, sha: p.headSha, tip }))
        )
          ours.push(p);
      pr = ours.find((p) => p.state === "open") ?? ours[0] ?? null;
    }

    // 4. The checks on the open pull request's head, else on the branch's head.
    const checksSha = pr?.state === "open" ? pr.headSha : remoteSha;
    const checks = checksSha
      ? await github.checks(space, fullName, checksSha)
      : { state: "none" as const, url: null };

    const readAt = new Date(now());
    const patch: SessionWorkPatch = {
      remoteBranch: remoteSha ? branch : null,
      remoteSha,
      tipSha: tip,
      unpushed,
      prNumber: pr?.number ?? null,
      prUrl: pr?.url ?? null,
      prState: pr?.state ?? null,
      prDraft: pr?.draft ?? false,
      prTitle: pr?.title ?? null,
      prBase: pr?.base ?? null,
      checksState: checks.state,
      checksUrl: checks.url ?? (pr ? `${pr.url}/checks` : null),
      seenAt: readAt,
      triedAt: readAt,
    };
    await upsertSessionWork(space, sessionId, f.workspaceId, patch);
    if (pr && f.prUrl !== pr.url) {
      if (f.extra) await updateSessionWorkspace(space, sessionId, f.workspaceId, { prUrl: pr.url });
      else await updateSession(space, sessionId, { prUrl: pr.url });
    }
    const was = (existing?.prState ?? null) as WorkPrState | null;
    if (pr && !f.extra && d.onPull && (existing?.prNumber !== pr.number || was !== pr.state)) {
      try {
        await d.onPull(space, sessionId, { was });
      } catch (err) {
        log.warn({ sessionId, err }, "a chat's pull request could not be passed on");
      }
    }
    return true;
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
      await Promise.allSettled([round, ...ticking.values(), ...observing.values()]);
    },
    observe,
    tick,
  };
}
