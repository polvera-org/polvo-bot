// `GitHubControl` (contract §1): the process-wide service `apps/api`'s GitHub routes use for what
// only the plugin knows — the token's account, the repos GitHub shows it, the poll state, the
// ledger and the counters. Installing and switching the managed automations is the route's job
// (through `deps.automations`). Every method takes the space and throws `GitHubOff` when the
// plugin is not enabled there.
import {
  clearGhIdentity,
  countGhRunsByState,
  dismissGhRun,
  getGhIdentity,
  getGhRun,
  listGhDaily,
  listGhRepos,
  listGhRuns,
  listOpenGhPrsAll,
  saveGhIdentity,
  upsertGhRepo,
  type GhRepo,
} from "@polvo/db/github";
import { markGhPrRerun } from "@polvo/db";
import { serviceKey, type SpaceRef } from "@polvo/kernel";
import type {
  GithubConnectionDto,
  GithubPoll,
  GithubPullRequestPayload,
  GithubRunDto,
  GithubScope,
} from "@polvo/shared";

import { createGithubApi, type GhRepoInfo } from "./api.js";
import {
  checkToken,
  connectionDto,
  factsOf,
  identityOf,
  missingConnection,
  probeCi,
  RECHECK_MS,
  storedScopes,
  withProbed,
  type ConnectionFacts,
} from "./connection.js";
import { answerInApp, repostInAppAnswer, type InAppAnswer } from "./questions.js";
import { githubQueue, type GithubQueueItem } from "./queue.js";
import { forgetListEtag, seenOf } from "./review.js";
import { hasToken, withApi, type PluginDeps, type Scope } from "./scope.js";
import { dayOf, decodeCursor, encodeCursor, nextMidnight, runDto } from "./store.js";
import { payloadOf } from "./trigger.js";

export class GitHubOff extends Error {
  readonly code = "plugin_off";
  constructor() {
    super("Switch on the GitHub plugin first.");
    this.name = "GitHubOff";
  }
}

/** A repo as GitHub shows it to the token. */
export interface GithubSeenRepo {
  fullName: string;
  private: boolean;
  defaultBranch: string;
  canPush: boolean;
  archived: boolean;
}

/** What the plugin keeps about a repo. */
export interface GithubRepoState {
  paused: boolean;
  workspaceId: string | null;
  lastPoll: GithubPoll | null;
  nextPollAt: string | null;
}

export interface GithubUsage {
  day: string;
  resetsAt: string;
  daily: { repo: string; reviews: number; fixes: number }[];
  running: number;
  queued: number;
  rateLimit: { limit: number; remaining: number; resetsAt: string } | null;
}

/** A token checked against GitHub but not saved. Pass it to `remember` after saving the secret. */
export type CheckedToken = ConnectionFacts;

export interface GitHubControlService {
  /** The connection as the screen shows it; re-checked when older than 10 min or `force`. */
  connection(space: SpaceRef, o: { needs: GithubScope[]; force?: boolean }): Promise<GithubConnectionDto>;
  /** Checks a pasted token against GitHub without saving it. Network trouble throws. */
  checkCandidate(
    space: SpaceRef,
    token: string,
  ): Promise<{ checked: CheckedToken; dto: (needs: GithubScope[]) => GithubConnectionDto }>;
  /** Keeps who the just-saved token belongs to. */
  remember(space: SpaceRef, checked: CheckedToken): Promise<void>;
  /** Forgets the account (the route clears the secret). */
  forget(space: SpaceRef): Promise<void>;
  /** The repos the token sees (at most 500). */
  repos(space: SpaceRef): Promise<{ items: GithubSeenRepo[]; truncated: boolean }>;
  /** One repo, or null when the token cannot see it. */
  repo(space: SpaceRef, fullName: string): Promise<GithubSeenRepo | null>;
  repoStates(space: SpaceRef): Promise<Map<string, GithubRepoState>>;
  setRepoPaused(space: SpaceRef, fullName: string, paused: boolean): Promise<GithubRepoState>;
  runs(
    space: SpaceRef,
    q: { repo?: string; pr?: number; limit: number; cursor?: string },
  ): Promise<{ items: GithubRunDto[]; nextCursor: string | null }>;
  run(space: SpaceRef, id: string): Promise<GithubRunDto | null>;
  usage(space: SpaceRef): Promise<GithubUsage>;
  /**
   * A manual run of a PR's current head: marks the head as asked-for (so the review node does not
   * call it a duplicate) and answers the trigger payload to fire. Null when the PR is not open.
   */
  prepareRerun(space: SpaceRef, fullName: string, prNumber: number): Promise<GithubPullRequestPayload | null>;
  /**
   * What the open PRs leave for the owner (github-autofix design §2.6), for the review queue: open
   * questions, answers not started, ready to merge, fixes to merge or that failed their checks,
   * rounds used. Read from the plugin's tables only; GitHub is not called.
   */
  queue(space: SpaceRef): Promise<GithubQueueItem[]>;
  /**
   * The owner answers a bot's question on the Review page (github-loop design §5): recorded once
   * (a second answer is a conflict), then posted in its thread on GitHub, best effort.
   */
  answerQuestion(space: SpaceRef, id: string, input: { choice?: string | undefined; note?: string | undefined }): Promise<InAppAnswer>;
  /** Posts an answer given in Polvo on GitHub again, after its first post failed. */
  repostAnswer(space: SpaceRef, id: string): Promise<InAppAnswer>;
  /**
   * The owner takes a queue entry off the Review page (#153): marks its ledger row dismissed, once.
   * The row keeps its history; a new run on the PR shows again. False when there is no such run.
   */
  dismissRun(space: SpaceRef, id: string): Promise<boolean>;
  /** `POLVO_ISOLATION=none`. */
  devMode(): boolean;
  /** The hosts the token may go to: the saved credential's allowed hosts. */
  hosts(): string[];
}

export const GitHubControl = serviceKey<GitHubControlService>("github-control");

const seen = (r: GhRepoInfo): GithubSeenRepo => ({
  fullName: r.full_name,
  private: r.private,
  defaultBranch: r.default_branch,
  canPush: r.permissions?.push === true,
  archived: r.archived,
});

function stateOf(row: GhRepo | null): GithubRepoState {
  if (!row) return { paused: false, workspaceId: null, lastPoll: null, nextPollAt: null };
  const outcome = row.lastPollOutcome as GithubPoll["outcome"] | null;
  return {
    paused: row.paused,
    workspaceId: row.workspaceId,
    lastPoll:
      row.lastPollAt && outcome
        ? { at: row.lastPollAt.toISOString(), outcome, openPrs: row.lastPollOpenPrs ?? 0, message: row.lastPollMessage }
        : null,
    nextPollAt: row.nextPollAt ? row.nextPollAt.toISOString() : null,
  };
}

export function createControl(scopes: Map<string, Scope>, deps: Pick<PluginDeps, "env" | "now" | "fetch">): GitHubControlService {
  const scope = (space: SpaceRef): Scope => {
    const s = scopes.get(space.id);
    if (!s) throw new GitHubOff();
    return s;
  };
  const devMode = () => deps.env().isolation === "none";

  async function recheck(s: Scope): Promise<ConnectionFacts> {
    const row = await getGhIdentity(s.space);
    const learned = row ? storedScopes(row.scopes) : [];
    // CI readability is probed on one connected repo: an open PR's head, else any repo.
    const target = await (async () => {
      const pr = (await listOpenGhPrsAll(s.space))[0];
      if (pr) return { fullName: pr.fullName, sha: pr.headSha };
      const repo = (await listGhRepos(s.space))[0];
      return repo ? { fullName: repo.fullName, sha: null } : null;
    })();
    const facts = await withApi(s, async (api, kind) => {
      const f = await checkToken(api, kind === "fine_grained" ? "github_pat_" : kind === "classic" ? "ghp_" : "", {
        now: s.deps.now(),
        learned,
      });
      if (f.status !== "ok" || !target) return f;
      return { ...f, scopes: withProbed(f.scopes, await probeCi(api, target)) };
    });
    await saveGhIdentity(s.space, identityOf(facts));
    return facts;
  }

  return {
    devMode,
    hosts: () => [...deps.env().allowedHosts],
    async connection(space, o) {
      const s = scope(space);
      if (!(await hasToken(s))) return missingConnection();
      const row = await getGhIdentity(s.space);
      const fresh = row?.checkedAt && s.deps.now().getTime() - row.checkedAt.getTime() < RECHECK_MS;
      let facts: ConnectionFacts;
      if (row && fresh && !o.force) facts = factsOf(row);
      else {
        try {
          facts = await recheck(s);
        } catch (err) {
          if (!row) throw err;
          facts = factsOf(row); // GitHub unreachable: show what was last known
        }
      }
      return connectionDto(facts, { now: s.deps.now(), needs: o.needs, devMode: devMode() });
    },
    async checkCandidate(space, token) {
      const s = scope(space);
      const api = createGithubApi({ env: deps.env(), token, ...(deps.fetch ? { fetch: deps.fetch } : {}) });
      const checked = await checkToken(api, token, { now: s.deps.now(), learned: [] });
      return {
        checked,
        dto: (needs) => connectionDto(checked, { now: s.deps.now(), needs, devMode: devMode() }),
      };
    },
    async remember(space, checked) {
      const s = scope(space);
      await saveGhIdentity(s.space, identityOf(checked));
    },
    async forget(space) {
      const s = scope(space);
      await clearGhIdentity(s.space);
    },
    async repos(space) {
      const s = scope(space);
      const r = await withApi(s, (api) => api.repos());
      return { items: r.items.map(seen), truncated: r.truncated };
    },
    async repo(space, fullName) {
      const s = scope(space);
      try {
        return seen(await withApi(s, (api) => api.repo(fullName)));
      } catch (err) {
        if ((err as { kind?: string }).kind === "not_found") return null;
        throw err;
      }
    },
    async repoStates(space) {
      const s = scope(space);
      const rows = await listGhRepos(s.space);
      return new Map(rows.map((r) => [r.fullName, stateOf(r)]));
    },
    async setRepoPaused(space, fullName, paused) {
      const s = scope(space);
      return stateOf(await upsertGhRepo(s.space, fullName, { paused }));
    },
    async runs(space, q) {
      const s = scope(space);
      const cursor = decodeCursor(q.cursor);
      const rows = await listGhRuns(s.space, {
          ...(q.repo ? { fullName: q.repo } : {}),
          ...(q.pr ? { prNumber: q.pr } : {}),
          limit: q.limit + 1,
          ...(cursor ? { cursor } : {}),
        });
      const page = rows.slice(0, q.limit);
      return {
        items: page.map(runDto),
        nextCursor: rows.length > q.limit && page.length ? encodeCursor(page[page.length - 1]!) : null,
      };
    },
    async run(space, id) {
      const s = scope(space);
      const row = await getGhRun(s.space, id);
      return row ? runDto(row) : null;
    },
    async usage(space) {
      const s = scope(space);
      const now = s.deps.now();
      const day = dayOf(now, s.space.timezone);
      const { daily, counts } = {
        daily: await listGhDaily(s.space, day),
        counts: await countGhRunsByState(s.space, ["queued", "running"]),
      };
      return {
        day,
        resetsAt: nextMidnight(now, s.space.timezone).toISOString(),
        daily: daily.map((d) => ({ repo: d.fullName, reviews: d.reviews, fixes: d.fixes })),
        running: counts.running ?? 0,
        queued: counts.queued ?? 0,
        rateLimit: s.rate.current,
      };
    },
    queue(space) {
      return githubQueue(scope(space));
    },
    answerQuestion(space, id, input) {
      return answerInApp(scope(space), id, input);
    },
    repostAnswer(space, id) {
      return repostInAppAnswer(scope(space), id);
    },
    async dismissRun(space, id) {
      const s = scope(space);
      return (await dismissGhRun(s.space, id, s.deps.now())) !== null;
    },
    async prepareRerun(space, fullName, prNumber) {
      const s = scope(space);
      const pull = await withApi(s, (api) => api.pull(fullName, prNumber));
      if (pull.state !== "open") return null;
      const now = s.deps.now();
      const pr = await markGhPrRerun(s.space, seenOf(fullName, pull), now);
      await forgetListEtag(s, fullName, pr);
      return { ...payloadOf(pr, now), event: "new_commit" };
    },
  };
}
