// What every node, tool and route call needs for one (space, plugin) while it is enabled: the
// space context (secrets, config, events, log), the clock and where GitHub is. The token
// is only ever touched inside `withApi`.
import { getGhIdentity, getGhRepo, listGhRuns, listOpenGhPrs, saveGhIdentity, type GhRun } from "@polvo/db/github";
import { Redact, type ScopedServices, type SpaceContext, type SpaceRef } from "@polvo/kernel";

import { createGithubApi, isGithubError, type GithubApi, type RateLimit } from "./api.js";
import { learnFromForbidden, mergeScopes, storedScopes, tokenKindOf, TOKEN_SLOT } from "./connection.js";
import type { GithubEnv } from "./env.js";
import { isOwnCommit, runMark, type MarkInput, type MarkKey } from "./mark.js";

declare module "@polvo/kernel" {
  interface KernelEvents {
    /** A row of the GitHub ledger changed (contract §1.4). Written first, then emitted. */
    "github.run.changed": { spaceId: string; runId: string; repo: string; prNumber: number; state: string };
  }
}

export interface PluginDeps {
  now: () => Date;
  env: () => GithubEnv;
  /** The space's loop-guard mark key (`mark.ts`). Absent: no commit counts as polvo's own by mark. */
  markKey?: MarkKey;
  fetch?: typeof fetch;
}

export interface Scope {
  space: SpaceRef;
  ctx: SpaceContext;
  deps: PluginDeps;
  /** GitHub's core rate limit, from the last answer in this space. */
  rate: { current: RateLimit | null };
}

export class NoToken extends Error {
  constructor() {
    super("No GitHub token yet. Connect the bot account in Settings › GitHub.");
    this.name = "NoToken";
  }
}

/** Whether a token is saved. A secret store that cannot answer counts as none (logged). */
export const hasToken = (s: Scope) =>
  s.ctx.secrets.has(TOKEN_SLOT).catch((err: unknown) => {
    s.ctx.log.warn({ err }, "github: could not read whether a token is saved; treated as none");
    return false;
  });

/** Runs `fn` with a client holding the token. Records what a 403 says the token lacks. */
export async function withApi<T>(
  s: Scope,
  fn: (api: GithubApi, tokenKind: ReturnType<typeof tokenKindOf>) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!(await hasToken(s))) throw new NoToken();
  try {
    return await s.ctx.secrets.use(TOKEN_SLOT, (secret) => {
      const token =
        secret.type === "basic" ? secret.password : secret.type === "ssh_key" ? "" : secret.value;
      const api = createGithubApi({
        env: s.deps.env(),
        token,
        ...(signal ? { signal } : {}),
        ...(s.deps.fetch ? { fetch: s.deps.fetch } : {}),
        onRate: (r) => {
          s.rate.current = r;
        },
      });
      return fn(api, tokenKindOf(token));
    });
  } catch (err) {
    if (isGithubError(err) && err.kind === "forbidden" && err.acceptedPermissions) await learnOrLog(s, err.acceptedPermissions);
    throw err;
  }
}

/** `learn`, logged rather than thrown: the 403 is handled by the caller, what it teaches is extra. */
export async function learnOrLog(s: Scope, header: string): Promise<void> {
  await learn(s, header).catch((err: unknown) => {
    s.ctx.log.warn({ err, permissions: header }, "github: could not record what the token lacks");
  });
}

/** Saves what a 403's `x-accepted-github-permissions` says the token lacks. */
export async function learn(s: Scope, header: string): Promise<void> {
  const learned = learnFromForbidden(header);
  if (!learned.length) return;
  const row = await getGhIdentity(s.space);
  if (!row) return;
  await saveGhIdentity(s.space, { ...row, scopes: mergeScopes(storedScopes(row.scopes), learned) });
}

/** The bot account's numeric id, from the last check; asked of GitHub once when never checked. */
export async function botUserId(s: Scope): Promise<number | null> {
  const row = await getGhIdentity(s.space);
  if (row?.userId) return row.userId;
  // Never checked (a token saved through the generic settings field): ask, and let the screen's
  // next check record the rest.
  const me = await withApi(s, (api) => api.user());
  return me.user.id;
}

/** `botUserId`, or null when it cannot be read (logged): then nothing counts as the bot's own. */
export const botIdOrNull = (s: Scope): Promise<number | null> =>
  botUserId(s).catch((err: unknown) => {
    s.ctx.log.warn({ err }, "github: could not read the bot account's id; nothing counts as its own");
    return null;
  });

/** This space's loop-guard mark key, or null. */
export const markKeyFor = (s: Scope): Buffer | null => s.deps.markKey?.(s.space.id) ?? null;

/** The mark for a fix commit's trailer, or null when the install has no mark key. */
export const markOf = (s: Scope, o: MarkInput): string | null => {
  const key = markKeyFor(s);
  return key ? runMark(key, o) : null;
};

/**
 * Is this head commit polvo's own (R-05)? Only when the bot's account wrote it AND it carries this
 * install's mark. The fix-branch name is checked by the callers first.
 */
export async function ownCommit(s: Scope, repo: string, sha: string, bot: number | null): Promise<boolean> {
  if (bot === null) return false;
  const commit = await withApi(s, (api) => api.commit(repo, sha));
  return isOwnCommit({ key: markKeyFor(s), bot, repo, commit });
}

/** The global pause (plugin setting) or the repo's own. */
export async function pauseOf(s: Scope, repo: string): Promise<"global" | "repo" | null> {
  if (s.ctx.config.paused === true) return "global";
  const row = await getGhRepo(s.space, repo);
  return row?.paused ? "repo" : null;
}

export const redactorOf = (services: ScopedServices) => {
  const r = services.maybe(Redact);
  return (text: string) => (r ? r.redact(text) : text);
};

/** Writes are done; tell listeners (Slack, the audit). Never throws. */
export function emitRun(s: Scope, row: GhRun): void {
  try {
    s.ctx.events.emit("github.run.changed", {
      spaceId: s.space.id,
      runId: row.id,
      repo: row.fullName,
      prNumber: row.prNumber,
      state: row.state,
    });
  } catch (err) {
    s.ctx.log.debug({ err, ledgerId: row.id }, "github: emit failed");
  }
}

/**
 * The other open pull requests of the repo a checkout of `prNumber` may be stacked on (#335): same
 * base branch, not from a fork (their commits are not in the mirror), and reviewed at the head the
 * ledger has: a settled review of that head, or a ready mark on it. Only reviewed work is scoped
 * out of this pull request's diff; an unreviewed lower pull request stays in it, as before.
 * Unreadable: none.
 */
export async function stackedOnOf(
  s: Scope,
  fullName: string,
  o: { prNumber: number; baseRef: string | null | undefined },
): Promise<{ stackedOn?: { pr: number; sha: string }[] }> {
  if (!o.baseRef) return {};
  try {
    const found: { pr: number; sha: string }[] = [];
    for (const p of await listOpenGhPrs(s.space, fullName)) {
      if (p.number === o.prNumber || p.fromFork || p.baseRef !== o.baseRef) continue;
      const reviewed =
        p.readySha === p.headSha ||
        (await listGhRuns(s.space, { fullName, prNumber: p.number, limit: 50 })).some(
          (r) => r.kind === "review" && r.state === "posted" && r.headSha === p.headSha,
        );
      if (reviewed) found.push({ pr: p.number, sha: p.headSha });
    }
    return found.length ? { stackedOn: found } : {};
  } catch (err) {
    s.ctx.log.warn({ err, repo: fullName, pr: o.prNumber }, "github: the other open pull requests could not be read for the diff");
    return {};
  }
}
