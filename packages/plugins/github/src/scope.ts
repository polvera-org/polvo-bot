// What every node, tool and route call needs for one (space, plugin) while it is enabled: the
// space context (secrets, config, events, log), the store, the clock and where GitHub is. The token
// is only ever touched inside `withApi`.
import { getGhIdentity, getGhRepo, saveGhIdentity, type GhRun } from "@polvo/db/github";
import { Redact, type ScopedServices, type SpaceContext, type SpaceRef } from "@polvo/kernel";

import { createGithubApi, isGithubError, type GithubApi, type RateLimit } from "./api.js";
import { learnFromForbidden, mergeScopes, storedScopes, tokenKindOf, TOKEN_SLOT } from "./connection.js";
import type { GithubEnv } from "./env.js";
import type { Store } from "./store.js";

declare module "@polvo/kernel" {
  interface KernelEvents {
    /** A row of the GitHub ledger changed (contract §1.4). Written first, then emitted. */
    "github.run.changed": { spaceId: string; runId: string; repo: string; prNumber: number; state: string };
  }
}

export interface PluginDeps {
  store: Store;
  now: () => Date;
  env: () => GithubEnv;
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

export const hasToken = (s: Scope) => s.ctx.secrets.has(TOKEN_SLOT).catch(() => false);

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
    if (isGithubError(err) && err.kind === "forbidden" && err.acceptedPermissions)
      await learn(s, err.acceptedPermissions).catch(() => undefined);
    throw err;
  }
}

async function learn(s: Scope, header: string): Promise<void> {
  const learned = learnFromForbidden(header);
  if (!learned.length) return;
  await s.deps.store.run(s.space, async (db) => {
    const row = await getGhIdentity(db);
    if (!row) return;
    await saveGhIdentity(db, { ...row, scopes: mergeScopes(storedScopes(row.scopes), learned) });
  });
}

/** The bot account's numeric id, from the last check; asked of GitHub once when never checked. */
export async function botUserId(s: Scope): Promise<number | null> {
  const row = await s.deps.store.run(s.space, (db) => getGhIdentity(db));
  if (row?.userId) return row.userId;
  // Never checked (a token saved through the generic settings field): ask, and let the screen's
  // next check record the rest.
  const me = await withApi(s, (api) => api.user());
  return me.user.id;
}

/** The global pause (plugin setting) or the repo's own. */
export async function pauseOf(s: Scope, repo: string): Promise<"global" | "repo" | null> {
  if (s.ctx.config.paused === true) return "global";
  const row = await s.deps.store.run(s.space, (db) => getGhRepo(db, repo));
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
    s.ctx.log.debug({ err: err instanceof Error ? err.message : String(err) }, "github: emit failed");
  }
}
